/** Phase 3 follow-up: prompts at rest, audit-log integrity; Phase 4: tool policy, usage, dashboard. */
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLog, verifyAuditLog } from "../src/audit.js";
import { ProfileManager } from "../src/claude/profiles.js";
import { SdkTaskRunner, type QueryFn, type SdkOptions } from "../src/claude/sdk-runner.js";
import { TaskManager } from "../src/claude/tasks.js";
import type { ProfileSpec } from "../src/config.js";
import { loadOrCreateKey, StateCipher } from "../src/security/at-rest.js";
import { ProjectGuard } from "../src/security/paths.js";
import { MemorySecretStore } from "../src/secrets.js";
import { StateStore } from "../src/state.js";
import { sleep, baseConfig, makeWorkspace, pair, startAgent, startHub, TestApp, waitFor, type Workspace } from "./helpers.js";

/** A start deadline that never passes: these tests are not about expiry. */
const FAR = Number.MAX_SAFE_INTEGER;

let ws: Workspace;
let guard: ProjectGuard;
let dir: string;
beforeAll(() => {
  ws = makeWorkspace();
  guard = new ProjectGuard([{ id: "proj-a", label: "Project A", path: ws.projectA }, { id: "proj-b", label: "Project B", path: ws.projectB }]);
  dir = mkdtempSync(join(tmpdir(), "nexus-rest-"));
});
afterAll(() => {
  ws.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const PROMPT = "ZEBRA-PROMPT refactor the billing module for ACME";
const slow: ProfileSpec = { id: "mock", label: "m", provider: "mock", projects: ["proj-a", "proj-b"], mock: { steps: 200, stepMs: 50 } };
const limits = { maxConcurrentTasks: 1, maxQueuedTasks: 10 };
const STATE_MAC_KEY = randomBytes(32);
const store = (path: string) => new StateStore(path).open(STATE_MAC_KEY, true);
/** The raw records in a state file (the file also carries its number and MAC). */
const tasksIn = (text: string) => JSON.parse(text).data.tasks as Record<string, unknown>[];
/** Someone who also holds the MAC key edits the file: the task-level checks must still hold. */
function resign(path: string, edit: (tasks: Record<string, unknown>[]) => void) {
  const s = store(path);
  edit(s.data.tasks as unknown as Record<string, unknown>[]);
  s.save();
}
const manager = (path: string, profiles: ProfileSpec[] = [slow]) =>
  new TaskManager(new ProfileManager(profiles, new MemorySecretStore()), guard, store(path), () => undefined, limits);

/** Every way the text could plausibly be sitting in a file. */
function expectAbsent(file: string, ...needles: string[]) {
  const raw = readFileSync(file);
  const forms = [raw.toString("utf8"), raw.toString("utf16le")];
  for (const m of raw.toString("utf8").match(/[A-Za-z0-9+/_-]{16,}={0,2}/g) ?? []) forms.push(Buffer.from(m, "base64").toString("utf8"), Buffer.from(m, "hex").toString("utf8"));
  for (const n of needles) for (const f of forms) expect(f.includes(n), n).toBe(false);
}

async function withQueued(path: string, key: Buffer) {
  const tm = manager(path);
  tm.restore(new StateCipher(key));
  const running = tm.start({ profile: "mock", project: "proj-a", prompt: "first " + PROMPT, title: "ZEBRA-TITLE-1" }, "d", FAR);
  const queued = tm.start({ profile: "mock", project: "proj-a", prompt: PROMPT, title: "ZEBRA-TITLE-2" }, "d", FAR);
  const snapshot = readFileSync(path, "utf8"); // what a crash would leave behind
  const anchor = readFileSync(`${path}.anchor`, "utf8");
  await tm.shutdown();
  writeFileSync(path, snapshot);
  writeFileSync(`${path}.anchor`, anchor);
  return { running, queued, snapshot };
}

describe("queued prompts at rest", () => {
  it("state.json holds no prompt or title in any recoverable form without the key", async () => {
    const path = join(dir, "s1.json");
    const { queued } = await withQueued(path, randomBytes(32));
    expectAbsent(path, "ZEBRA-PROMPT", "billing module", "ZEBRA-TITLE");
    const stored = tasksIn(readFileSync(path, "utf8"));
    expect(stored.find((t) => t.id === queued.id)).toMatchObject({ status: "queued", sealed: expect.any(String) });
    for (const t of stored) expect(Object.keys(t)).not.toContain("prompt");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  // Changed in P1S: work queued before a restart is no longer run afterwards.
  it("with the right key a task queued before a restart is expired, not run, and its prompt is dropped", async () => {
    const path = join(dir, "s2.json");
    const key = randomBytes(32);
    const { queued } = await withQueued(path, key);
    let ran = false;
    const q: QueryFn = async function* () {
      ran = true;
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "ok", total_cost_usd: 0 };
    };
    const secrets = new MemorySecretStore();
    await secrets.set("k", "sk-ant-api03-mock-0000000000");
    const tm = new TaskManager(new ProfileManager([{ id: "mock", label: "m", provider: "anthropic", credentialRef: "k", projects: ["proj-a"] }], secrets, async () => q), guard, store(path), () => undefined, { maxConcurrentTasks: 1, maxQueuedTasks: 5 });
    tm.restore(new StateCipher(key));
    tm.resume();
    await sleep(200);
    expect(ran).toBe(false);
    expect(tm.get(queued.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/expired/) });
    const stored = (tasksIn(readFileSync(path, "utf8")) as { id: string; sealed: string }[]).find((t) => t.id === queued.id)!;
    const opened = new StateCipher(key).open<Record<string, unknown>>(stored.sealed, JSON.stringify([queued.id, "mock", "proj-a", "history"]));
    expect(Object.keys(opened)).not.toContain("prompt"); // gone even for someone who has the key
  });

  it("a wrong key, a redirected record or a planted plaintext prompt is never executed", async () => {
    const key = randomBytes(32);
    const cases: [string, Buffer, (t: Record<string, unknown>) => void, RegExp][] = [
      ["wrong key", randomBytes(32), () => undefined, /could not be decrypted/],
      ["moved to another project", key, (t) => (t.project = "proj-b"), /could not be decrypted/],
      ["moved to another profile", key, (t) => (t.profile = "other"), /could not be decrypted/],
      ["plaintext planted", key, (t) => { delete t.sealed; t.prompt = "do something evil"; }, /unencrypted format/],
    ];
    for (const [name, restoreKey, tamper, error] of cases) {
      const path = join(dir, `t-${name.replace(/ /g, "-")}.json`);
      const { queued } = await withQueued(path, key);
      resign(path, (tasks) => tamper(tasks.find((t) => t.id === queued.id)!));
      const tm = manager(path);
      tm.restore(new StateCipher(restoreKey));
      tm.resume();
      expect(tm.get(queued.id), name).toMatchObject({ status: "failed", error: expect.stringMatching(error) });
      expect(tm.stats().running, name).toBe(0);
      expect(readFileSync(path, "utf8"), name).not.toContain("do something evil");
    }
  });

  it("nothing is overwritten before the key is installed, and a damaged key is not silently replaced", async () => {
    const path = join(dir, "s3.json");
    const { snapshot } = await withQueued(path, randomBytes(32));
    const tm = manager(path);
    await tm.shutdown();
    expect(readFileSync(path, "utf8")).toBe(snapshot);
    const secrets = new MemorySecretStore();
    await secrets.set("state-key", "AAAA");
    await expect(loadOrCreateKey(secrets, "state-key")).rejects.toThrow(/damaged/);
    expect(await secrets.get("state-key")).toBe("AAAA");
  });

  it("the mock runner does not echo the prompt into the stored or shown summary", async () => {
    const path = join(dir, "s4.json");
    const tm = manager(path, [{ ...slow, mock: { steps: 1, stepMs: 1 } }]);
    tm.restore(new StateCipher(randomBytes(32)));
    const t = tm.start({ profile: "mock", project: "proj-a", prompt: PROMPT }, "d", FAR);
    await waitFor(() => tm.get(t.id).status === "completed", 3000, "done");
    expect(JSON.stringify(tm.get(t.id))).not.toContain("ZEBRA");
  });
});

describe("audit log integrity", () => {
  const key = randomBytes(32);
  function make(name: string) {
    const p = join(dir, name);
    const log = new AuditLog(p);
    log.open(key);
    for (const action of ["a.one", "a.two", "a.three", "a.four"]) log.append({ device: "d", action, outcome: "ok" });
    return { p, log };
  }
  const lines = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean);
  const write = (p: string, l: string[]) => writeFileSync(p, l.map((x) => x + "\n").join(""));

  it("verifies, continues across restarts and redacts", () => {
    const { p } = make("ok.log");
    const again = new AuditLog(p);
    expect(again.open(key, true)).toEqual({});
    again.append({ action: "x", outcome: "error", detail: { message: "key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTU" } });
    expect(verifyAuditLog(p, key)).toMatchObject({ ok: true, lines: 5, incidents: 0, head: { seq: 5 } });
    expect(readFileSync(p, "utf8")).not.toContain("ABCDEFGHIJKLMNOPQRSTU");
  });

  it.each([
    ["tail truncated", (p: string) => write(p, lines(p).slice(0, 2)), "truncated"],
    ["emptied", (p: string) => write(p, []), "truncated"],
    ["edited", (p: string) => write(p, lines(p).map((l) => l.replace("a.two", "a.owt"))), "bad_line"],
    ["middle line removed", (p: string) => write(p, lines(p).filter((_l, i) => i !== 1)), "bad_line"],
    ["torn last line", (p: string) => writeFileSync(p, readFileSync(p, "utf8").slice(0, -20)), "bad_line"],
    ["anchor deleted", (p: string) => rmSync(`${p}.anchor`), "anchor_missing"],
    ["anchor forged to match a truncation", (p: string) => {
      write(p, lines(p).slice(0, 2));
      const last = JSON.parse(lines(p)[1]!);
      writeFileSync(`${p}.anchor`, JSON.stringify({ seq: last.seq, h: last.h, mac: "0".repeat(64) }));
    }, "anchor_invalid"],
    ["log and anchor both deleted", (p: string) => { rmSync(p); rmSync(`${p}.anchor`); }, "missing"],
  ])("detects: %s — preserves the evidence and records the failure", (name, tamper, reason) => {
    const { p } = make(`bad-${name.replace(/\W+/g, "-")}.log`);
    tamper(p);
    expect(verifyAuditLog(p, key)).toMatchObject({ ok: false, reason });
    const log = new AuditLog(p);
    expect(log.open(key, true)).toEqual({ incident: reason });
    expect(verifyAuditLog(p, key)).toMatchObject({ ok: true, incidents: 1 });
    if (reason !== "missing") expect(readdirSync(dir).some((f) => f.startsWith(`bad-${name.replace(/\W+/g, "-")}.log`) && f.includes(".broken-"))).toBe(true);
  });

  it("an attacker without the key cannot rewrite the chain", () => {
    const { p } = make("rewrite.log");
    rmSync(p);
    rmSync(`${p}.anchor`);
    const forger = new AuditLog(p);
    forger.open(randomBytes(32));
    forger.append({ action: "innocent", outcome: "ok" });
    expect(verifyAuditLog(p, key)).toMatchObject({ ok: false, reason: "bad_line" });
  });

  it("documented limit: restoring an older log + anchor passes, unless an expected head is given", () => {
    const { p, log } = make("rollback.log");
    copyFileSync(p, `${p}.old`);
    copyFileSync(`${p}.anchor`, `${p}.old-anchor`);
    log.append({ action: "a.five", outcome: "ok" });
    const noted = log.head;
    copyFileSync(`${p}.old`, p);
    copyFileSync(`${p}.old-anchor`, `${p}.anchor`);
    expect(verifyAuditLog(p, key).ok).toBe(true);
    expect(verifyAuditLog(p, key, noted)).toMatchObject({ ok: false, reason: "expected_head_missing" });
    expect(existsSync(p)).toBe(true);
  });

  it("entries appended before the key is loaded are not lost", () => {
    const p = join(dir, "early.log");
    const log = new AuditLog(p);
    log.append({ action: "early", outcome: "info" });
    log.open(key);
    expect(readFileSync(p, "utf8")).toContain("early");
    expect(verifyAuditLog(p, key).ok).toBe(true);
  });
});

describe("cancellation before the runner is listening", () => {
  it("never starts the model for a task cancelled during setup", async () => {
    let started = false;
    const ac = new AbortController();
    const r = await new SdkTaskRunner(async () => { ac.abort(); return async function* () { started = true; }; })
      .run({ taskId: "t", prompt: "p", cwd: ws.projectA, profile: slow, env: {}, assertLive: () => undefined, signal: ac.signal, progress: () => undefined, requestPermission: async () => ({ allow: false }) });
    expect(r.status).toBe("cancelled");
    expect(started).toBe(false);
  });
});

describe("tool policy for Agent SDK tasks (fake SDK: hook called for every tool, as documented)", () => {
  async function run(profile: Partial<ProfileSpec>, calls: [string, Record<string, unknown>][]) {
    const decisions: string[] = [];
    const asked: string[] = [];
    let options!: SdkOptions;
    const q: QueryFn = async function* (a) {
      options = a.options;
      for (const [i, [tool, input]] of calls.entries()) {
        const r = await a.options.hooks.PreToolUse[0]!.hooks[0]!({ tool_name: tool, tool_input: input }, `tu${i}`, { signal: a.options.abortController.signal });
        decisions.push(r.hookSpecificOutput.permissionDecision);
      }
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "", total_cost_usd: 0.25, usage: { input_tokens: 10, output_tokens: 5 } };
    };
    const secrets = new MemorySecretStore();
    await secrets.set("k", "sk-ant-api03-mock-0000000000");
    const spec: ProfileSpec = { id: "p", label: "p", provider: "anthropic", credentialRef: "k", projects: ["proj-a"], permissionTimeoutSec: 1, ...profile };
    const tm: TaskManager = new TaskManager(new ProfileManager([spec], secrets, async () => q), guard, new StateStore(null), (topic, d) => {
      if (topic !== "task.permission") return;
      const p = d as { id: string; tool: string };
      asked.push(p.tool);
      expect(tm.pendingPermissions().map((x) => x.id)).toContain(p.id);
      setTimeout(() => tm.respondPermission(p.id, false, "dev"), 0);
    }, limits);
    const t = tm.start({ profile: "p", project: "proj-a", prompt: "x" }, "d", FAR);
    await waitFor(() => tm.get(t.id).status === "completed", 4000, "done");
    return { decisions, asked, tm, options };
  }

  it("protected files, links out of the project and escaping patterns are denied even when the tool is auto-approved", async () => {
    const { decisions, asked } = await run({ autoApproveTools: ["Read", "Glob", "Write"] }, [
      ["Read", { file_path: join(ws.projectA, ".env") }],
      ["Read", { file_path: join(ws.projectA, ".git", "config") }],
      ["Read", { file_path: join(ws.projectA, "escape", "secret.txt") }],
      ["Write", { file_path: join(ws.projectA, "escape", "new.txt") }],
      ["Read", { file_path: join(ws.outside, "secret.txt") }],
      ["Glob", { pattern: "../**/*" }],
      ["Glob", { pattern: join(ws.outside, "*") }],
      ["Read", { file_path: join(ws.projectA, "src", "app.ts") }],
      ["Glob", { pattern: "src/**/*.ts" }],
    ]);
    expect(decisions).toEqual(["deny", "deny", "deny", "deny", "deny", "deny", "deny", "allow", "allow"]);
    expect(asked).toEqual([]);
  });

  it("Bash and Grep always go to a person, even if listed as auto-approved", async () => {
    const { decisions, asked } = await run({ autoApproveTools: ["Bash", "Grep"] }, [["Bash", { command: "cat .env" }], ["Grep", { pattern: "KEY" }]]);
    expect(asked).toEqual(["Bash", "Grep"]);
    expect(decisions).toEqual(["deny", "deny"]);
  });

  it("fails closed on a malformed hook call and asks only once when canUseTool follows the hook", async () => {
    let n = 0;
    const out: unknown[] = [];
    const q: QueryFn = async function* ({ options }) {
      const signal = options.abortController.signal;
      const hook = options.hooks.PreToolUse[0]!.hooks[0]!;
      out.push((await hook({}, "a", { signal })).hookSpecificOutput.permissionDecision);
      await hook({ tool_name: "Edit", tool_input: {} }, "b", { signal });
      out.push((await options.canUseTool("Edit", {}, { signal, toolUseID: "b" })).behavior);
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "", total_cost_usd: 0 };
    };
    await new SdkTaskRunner(async () => q).run({ taskId: "t", prompt: "p", cwd: ws.projectA, profile: slow, env: {}, assertLive: () => undefined, signal: new AbortController().signal, progress: () => undefined, requestPermission: async () => { n++; return { allow: true }; } });
    expect(out).toEqual(["deny", "allow"]);
    expect(n).toBe(1);
  });

  it("aggregates cost and tokens per profile", async () => {
    const { tm } = await run({}, []);
    expect(tm.usage(7)).toMatchObject({ total: { tasks: 1, costUsd: 0.25, inputTokens: 10, outputTokens: 5 }, byProfile: { p: { costUsd: 0.25 } } });
    expect(tm.stats().costUsdToday).toBe(0.25);
  });
});

describe("Phase 4 over the real hub", () => {
  it("cancel releases a pending prompt; a reconnecting app can list prompts; the overview dashboard binds resolve", async () => {
    const hub = await startHub();
    const c = baseConfig(hub.url, ws);
    c.profiles = [{ id: "mock", label: "m", provider: "mock", projects: ["proj-a"], permissionTimeoutSec: 60, mock: { steps: 2, stepMs: 5, tool: { name: "Edit", input: {} } } }];
    const a = await startAgent(c);
    const app = await new TestApp(hub.url).connect();
    try {
      await pair(a.agent, app);
      await app.handshake();
      const t = (await app.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).r as { id: string };
      await waitFor(() => app.eventsOf("task.permission")[0], 3000, "prompt");
      expect((await app.call("task.permission.list")).r).toMatchObject([{ taskId: t.id, tool: "Edit" }]);
      await app.call("task.cancel", { id: t.id });
      await waitFor(() => a.agent.tasks.get(t.id).status !== "running", 2000, "released quickly");
      expect((await app.call("task.permission.list")).r).toEqual([]);
      expect((await app.call("usage.summary", { days: 30 })).r).toMatchObject({ total: { tasks: 1 } });

      const data = (await app.call("connector.read", { id: "claude" })).r;
      const meta = (await app.call("connector.list")).r as { id: string; dashboards: { widgets: { bind?: string; action?: string }[] }[]; actions: { name: string }[] }[];
      const overview = meta.find((m) => m.id === "claude")!;
      for (const w of overview.dashboards[0]!.widgets) {
        if (w.bind) expect(w.bind.slice(2).split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], data), w.bind).toBeDefined();
        if (w.action) expect(overview.actions.map((x) => x.name)).toContain(w.action);
      }
    } finally {
      app.close();
      await a.stop();
      await hub.stop();
    }
  });
});
