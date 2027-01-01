import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HookMonitor, installHooks, projectSettingsPath, uninstallHooks } from "../src/claude/hooks.js";
import { ProfileManager } from "../src/claude/profiles.js";
import { SdkTaskRunner, type QueryFn, type SdkMessage, type SdkOptions } from "../src/claude/sdk-runner.js";
import { TaskManager, summarizeInput } from "../src/claude/tasks.js";
import type { ProfileSpec } from "../src/config.js";
import { ConnectorRegistry } from "../src/connectors/registry.js";
import type { ConnectorContext } from "../src/connectors/types.js";
import { ProjectGuard } from "../src/security/paths.js";
import { MemorySecretStore } from "../src/secrets.js";
import { StateStore } from "../src/state.js";
import { makeWorkspace, MOCK_API_KEY, waitFor, type Workspace } from "./helpers.js";

/** A start deadline that never passes: these tests are not about expiry. */
const FAR = Number.MAX_SAFE_INTEGER;

let ws: Workspace;
let guard: ProjectGuard;
beforeAll(() => {
  ws = makeWorkspace();
  guard = new ProjectGuard([{ id: "proj-a", label: "Project A", path: ws.projectA, excerpts: true }, { id: "proj-b", label: "Project B", path: ws.projectB }]);
});
afterAll(() => ws.cleanup());

/**
 * FAKE Agent SDK `query()` — replaces the SDK at its documented boundary (Options in, SDKMessage
 * stream out). No network, no model. Records the options it was called with.
 */
function fakeSdk(script: (opts: SdkOptions) => AsyncGenerator<SdkMessage>) {
  const calls: SdkOptions[] = [];
  const q: QueryFn = ({ options }) => {
    calls.push(options);
    return script(options);
  };
  return { calls, load: async () => q };
}

async function* happy(opts: SdkOptions): AsyncGenerator<SdkMessage> {
  yield { type: "system", subtype: "init", session_id: "sess-1", model: "claude-opus-5-5" };
  yield { type: "assistant", session_id: "sess-1", message: { content: [{ type: "tool_use", name: "Edit" }] } };
  const d = await opts.canUseTool("Edit", { file_path: join(opts.cwd, "src", "app.ts") }, { signal: opts.abortController.signal });
  if (d.behavior !== "allow") throw new Error("expected allow");
  yield { type: "assistant", session_id: "sess-1", message: { content: [{ type: "text" }] } };
  yield { type: "result", subtype: "success", session_id: "sess-1", is_error: false, num_turns: 2, result: `Done. Used key ${MOCK_API_KEY} (should be redacted)`, total_cost_usd: 0.0123, usage: { input_tokens: 1200, output_tokens: 300 } };
}

function ctxFor(profile: ProfileSpec, env: Record<string, string>, extra: Partial<Parameters<SdkTaskRunner["run"]>[0]> = {}) {
  const progress: unknown[] = [];
  const perms: [string, Record<string, unknown>][] = [];
  return {
    progress,
    perms,
    ctx: {
      taskId: "t1", prompt: "do it", cwd: ws.projectA, profile, env, assertLive: () => undefined, signal: new AbortController().signal,
      requestPermission: async (tool: string, input: Record<string, unknown>) => { perms.push([tool, input]); return { allow: true }; },
      progress: (p: unknown) => progress.push(p),
      ...extra,
    },
  };
}

const anthropic: ProfileSpec = { id: "work", label: "Work", provider: "anthropic", credentialRef: "profile.work.apikey", projects: ["proj-a"], model: "claude-opus-5-5" };

describe("Agent SDK runner (SDK replaced by a fake at its boundary)", () => {
  it("passes isolated options and maps the message stream to an outcome", async () => {
    const sdk = fakeSdk(happy);
    const { ctx, progress, perms } = ctxFor(anthropic, { PATH: "x", ANTHROPIC_API_KEY: MOCK_API_KEY });
    const out = await new SdkTaskRunner(sdk.load).run(ctx);
    expect(out).toMatchObject({ status: "completed", costUsd: 0.0123, turns: 2, usage: { inputTokens: 1200, outputTokens: 300 } });
    const o = sdk.calls[0]!;
    expect(o.cwd).toBe(ws.projectA);
    expect(o.settingSources).toEqual([]); // user/project settings (incl. their hooks) are not loaded
    expect(o.permissionMode).toBe("default");
    expect(o.model).toBe("claude-opus-5-5");
    expect(o.env).toEqual({ PATH: "x", ANTHROPIC_API_KEY: MOCK_API_KEY, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
    expect(o.persistSession).toBe(false);
    expect(o.strictMcpConfig).toBe(true);
    expect(o.hooks.PreToolUse[0]).toMatchObject({ onFailure: "block", timeout: 150 });
    expect(perms[0]![0]).toBe("Edit");
    expect(progress).toContainEqual({ tool: "Edit", turns: 1 });
  });

  it("maps SDK error results, abort and a missing SDK", async () => {
    const err = fakeSdk(async function* () {
      yield { type: "result", subtype: "error_max_turns", session_id: "s", is_error: true, num_turns: 5, errors: ["too many turns"], total_cost_usd: 0.5 };
    });
    expect(await new SdkTaskRunner(err.load).run(ctxFor(anthropic, {}).ctx)).toMatchObject({ status: "failed", error: "error_max_turns: too many turns", costUsd: 0.5 });

    const ac = new AbortController();
    const slow = fakeSdk(async function* (opts) {
      yield { type: "system", subtype: "init", session_id: "s" };
      await new Promise((_r, reject) => opts.abortController.signal.addEventListener("abort", () => reject(new Error("aborted by SDK"))));
    });
    const p = new SdkTaskRunner(slow.load).run(ctxFor(anthropic, {}, { assertLive: () => undefined, signal: ac.signal }).ctx);
    setTimeout(() => ac.abort(), 30);
    expect((await p).status).toBe("cancelled");

    const missing = await new SdkTaskRunner(async () => { throw new Error("Cannot find package"); }).run(ctxFor(anthropic, {}).ctx);
    expect(missing.status).toBe("failed");
    // Real loader against this machine: the SDK is intentionally NOT installed.
    const real = await new SdkTaskRunner().run(ctxFor(anthropic, {}).ctx);
    expect(real).toMatchObject({ status: "failed" });
    expect(real.error).toMatch(/Agent SDK is not installed/);
  });

  it("a denied permission is returned to the SDK as a deny result", async () => {
    let seen: unknown;
    const sdk = fakeSdk(async function* (opts) {
      seen = await opts.canUseTool("Bash", { command: "rm -rf /" }, { signal: opts.abortController.signal });
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "ok", total_cost_usd: 0 };
    });
    await new SdkTaskRunner(sdk.load).run(ctxFor(anthropic, {}, { requestPermission: async () => ({ allow: false, message: "nope" }) }).ctx);
    expect(seen).toEqual({ behavior: "deny", message: "nope" });
  });
});

describe("Claude profiles and credentials", () => {
  it("keeps each profile's credential separate and never exposes it", async () => {
    const secrets = new MemorySecretStore();
    await secrets.set("profile.work.apikey", MOCK_API_KEY);
    await secrets.set("profile.home.apikey", "sk-ant-api03-SECOND-MOCK-KEY-0000000000");
    const pm = new ProfileManager([
      anthropic,
      { id: "home", label: "Home", provider: "anthropic", credentialRef: "profile.home.apikey", projects: ["proj-b"] },
      { id: "nokey", label: "No key", provider: "anthropic", credentialRef: "profile.nokey.apikey", projects: ["proj-a"] },
      { id: "demo", label: "Demo", provider: "mock", projects: ["proj-a"] },
    ], secrets);
    const list = await pm.list();
    expect(list.map((p) => [p.id, p.credentialConfigured])).toEqual([["work", true], ["home", true], ["nokey", false], ["demo", true]]);
    const json = JSON.stringify(list);
    expect(json).not.toContain("MOCKKEY");
    expect(json).not.toContain("SECOND-MOCK");
    expect(json).not.toContain("credentialRef");
    const workEnv = await pm.envFor(pm.get("work")!);
    const homeEnv = await pm.envFor(pm.get("home")!);
    expect(workEnv.ANTHROPIC_API_KEY).toBe(MOCK_API_KEY);
    expect(homeEnv.ANTHROPIC_API_KEY).toBe("sk-ant-api03-SECOND-MOCK-KEY-0000000000");
    await expect(pm.envFor(pm.get("nokey")!)).rejects.toMatchObject({ code: "credential_missing" });
    expect((await pm.envFor(pm.get("demo")!)).ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("task env contains only allow-listed variables plus the profile's own key", async () => {
    process.env.AWS_SECRET_ACCESS_KEY = "agent-process-secret";
    process.env.ANTHROPIC_API_KEY = "sk-ant-api03-AGENT-PROCESS-KEY-SHOULD-NOT-PASS";
    try {
      const secrets = new MemorySecretStore();
      await secrets.set("profile.work.apikey", MOCK_API_KEY);
      const env = await new ProfileManager([anthropic], secrets).envFor(anthropic);
      expect(env.ANTHROPIC_API_KEY).toBe(MOCK_API_KEY);
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(Object.keys(env).every((k) => /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|LANG|LC_ALL|LC_CTYPE|TERM|USER|USERNAME|LOGNAME|SHELL|TZ|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|ANTHROPIC_API_KEY)$/i.test(k))).toBe(true);
    } finally {
      delete process.env.AWS_SECRET_ACCESS_KEY;
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
});

describe("task manager with the SDK runner (fake SDK)", () => {
  it("API task: status, cost and redacted summary; the key never appears in events", async () => {
    const secrets = new MemorySecretStore();
    await secrets.set("profile.work.apikey", MOCK_API_KEY);
    const sdk = fakeSdk(happy);
    const events: [string, unknown][] = [];
    const tm = new TaskManager(new ProfileManager([{ ...anthropic, autoApproveTools: ["Edit"] }], secrets, sdk.load), guard, new StateStore(null), (t, d) => events.push([t, d]), { maxConcurrentTasks: 2, maxQueuedTasks: 10 });
    const t = tm.start({ profile: "work", project: "proj-a", prompt: "fix the bug", title: "Bug fix" }, "dev1", FAR);
    const done = await waitFor(() => { try { const x = tm.get(t.id); return x.status === "completed" && x; } catch { return false; } }, 4000, "completed");
    expect(done).toMatchObject({ costUsd: 0.0123, turns: 2 });
    expect(done.summary).toContain("[REDACTED]");
    expect(JSON.stringify(events)).not.toContain("MOCKKEY");
    // The full prompt never leaves the agent; only a short redacted title does.
    expect(events.every(([, d]) => !("prompt" in (d as object)))).toBe(true);
    expect(done.title).toBe("Bug fix");
    expect(tm.start({ profile: "work", project: "proj-a", prompt: "secret plan" }, "d", FAR).title).toBe("Task in Project A");
    expect(sdk.calls[0]!.env.ANTHROPIC_API_KEY).toBe(MOCK_API_KEY);
  });

  it("refuses tool calls that touch paths outside the project before asking anyone", async () => {
    let decision: unknown;
    const sdk = fakeSdk(async function* (opts) {
      decision = await opts.canUseTool("Read", { file_path: join(ws.outside, "secret.txt") }, { signal: opts.abortController.signal });
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "", total_cost_usd: 0 };
    });
    const secrets = new MemorySecretStore();
    await secrets.set("profile.work.apikey", MOCK_API_KEY);
    const events: string[] = [];
    const tm = new TaskManager(new ProfileManager([{ ...anthropic, autoApproveTools: ["Read"] }], secrets, sdk.load), guard, new StateStore(null), (t) => events.push(t), { maxConcurrentTasks: 1, maxQueuedTasks: 10 });
    const t = tm.start({ profile: "work", project: "proj-a", prompt: "x" }, "d", FAR);
    await waitFor(() => tm.get(t.id).status === "completed", 4000, "done");
    expect(decision).toEqual({ behavior: "deny", message: "path outside the project or a protected file is not allowed" });
    expect(events).not.toContain("task.permission");
  });

  it("validates task requests", () => {
    const tm = new TaskManager(new ProfileManager([anthropic, { id: "demo", label: "d", provider: "mock", projects: ["proj-a"] }], new MemorySecretStore()), guard, new StateStore(null), () => undefined, { maxConcurrentTasks: 1, maxQueuedTasks: 1 });
    expect(() => tm.start({ profile: "nope", project: "proj-a", prompt: "x" }, "d", FAR)).toThrow(/unknown profile/);
    expect(() => tm.start({ profile: "work", project: "proj-b", prompt: "x" }, "d", FAR)).toThrow(/not allowed/);
    expect(() => tm.start({ profile: "work", project: "proj-a", prompt: "" }, "d", FAR)).toThrow(/prompt/);
    expect(() => tm.start({ profile: "work", project: "proj-a", prompt: 5 }, "d", FAR)).toThrow(/prompt/);
    expect(summarizeInput({ file_path: join(ws.projectA, "src", "app.ts") }, ws.projectA)).toBe("file_path: src/app.ts");
    expect(summarizeInput({ command: "export TOKEN=abcdefgh1234\nsecond line" }, ws.projectA)).toBe("export TOKEN=[REDACTED]");
  });
});

describe("Claude Code hook monitoring", () => {
  it("tracks sessions only in authorized projects and drops prompts / tool content", () => {
    const out: [string, unknown][] = [];
    const m = new HookMonitor(guard, (t, d) => out.push([t, d]));
    const base = { session_id: "abc-session", cwd: join(ws.projectA, "src") };
    expect(m.ingest({ ...base, hook_event_name: "SessionStart", source: "startup" }).accepted).toBe(true);
    expect(m.ingest({ ...base, hook_event_name: "UserPromptSubmit", prompt: "my private prompt" }).accepted).toBe(true);
    m.ingest({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat .env" } });
    m.ingest({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { stdout: "SECRET=1" } });
    m.ingest({ ...base, hook_event_name: "Notification", message: "Claude needs your permission to use Bash with token=abcd12345678" });
    expect(m.ingest({ ...base, hook_event_name: "Stop" }).accepted).toBe(true);
    expect(m.ingest({ session_id: "x", cwd: ws.outside, hook_event_name: "SessionStart" })).toEqual({ accepted: false, reason: "not an authorized project" });
    expect(m.ingest({ session_id: "x", cwd: join(ws.projectA, "escape"), hook_event_name: "SessionStart" }).accepted).toBe(false);
    expect(m.ingest({ hook_event_name: "Evil", session_id: "x", cwd: ws.projectA }).accepted).toBe(false);
    expect(m.ingest("nope").accepted).toBe(false);
    const [s] = m.list();
    expect(s).toMatchObject({ project: "proj-a", projectLabel: "Project A", status: "idle", toolCalls: 1, lastTool: "Bash" });
    expect(s!.key).not.toContain("abc-session");
    const json = JSON.stringify(out);
    for (const leak of ["my private prompt", "cat .env", "SECRET=1", "abcd12345678", ws.projectA.replace(/\\/g, "\\\\"), "abc-session"]) expect(json).not.toContain(leak);
    expect(out.filter(([t]) => t === "session.notification")).toHaveLength(1);
  });

  it("installs and removes hooks without touching other settings", () => {
    const settings = projectSettingsPath(ws.projectB);
    mkdirSync(join(ws.projectB, ".claude"), { recursive: true });
    writeFileSync(settings, JSON.stringify({ permissions: { allow: ["Read"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "my-own-hook" }] }] } }));
    const cmd = `"node" "C:/x/dist/hook-relay.js" --home "C:/h"`;
    installHooks(ws.projectB, cmd);
    installHooks(ws.projectB, cmd); // idempotent
    const s = JSON.parse(readFileSync(settings, "utf8"));
    expect(s.permissions).toEqual({ allow: ["Read"] });
    expect(s.hooks.Stop).toHaveLength(2);
    expect(s.hooks.PreToolUse).toEqual([{ matcher: "*", hooks: [{ type: "command", command: cmd, timeout: 5 }] }]);
    expect(s.hooks.SessionStart[0].matcher).toBeUndefined();
    expect(() => installHooks(ws.projectB, "evil-command")).toThrow();
    expect(uninstallHooks(ws.projectB).removed).toBe(8);
    const after = JSON.parse(readFileSync(settings, "utf8"));
    expect(after).toEqual({ permissions: { allow: ["Read"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "my-own-hook" }] }] } });
    expect(existsSync(settings)).toBe(true);
  });
});

describe("connector architecture", () => {
  let server: Server;
  let base: string;
  const seenHeaders: (string | undefined)[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      seenHeaders.push(req.headers["x-api-key"] as string | undefined);
      if (req.url === "/redirect") { res.writeHead(302, { location: "http://example.com/" }); return res.end(); }
      if (req.url === "/bad") { res.writeHead(200); return res.end("<html>"); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ deploy: { env: "prod", healthy: true, version: "1.4.2" }, internal: { dbPassword: "pw-should-be-hidden" }, auth: "Bearer abcdefghijklmnopqrstuvwxyz" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  function registry(secrets = new MemorySecretStore()) {
    const listeners: Record<string, (() => void)[]> = {};
    const ctx: ConnectorContext = {
      guard, secrets, nowMs: Date.now,
      views: { agent: () => ({ hub: "connected" }) },
      onCoreChange: (k, fn) => { (listeners[k] ??= []).push(fn); return () => undefined; },
    };
    return { reg: new ConnectorRegistry(ctx), listeners };
  }

  it("json-file: reads, transforms, redacts and re-checks the path", async () => {
    const { reg } = registry();
    reg.load([{ id: "build", type: "json-file", options: { project: "proj-a", path: "report.json", fields: { status: "build.status", failed: "build.tests.failed" } } }]);
    expect(await reg.read("build", {})).toEqual({ status: "green", failed: 1 });
    const raw = registry().reg;
    raw.load([{ id: "all", type: "json-file", options: { project: "proj-a", path: "report.json" } }]);
    expect(((await raw.read("all", {})) as Record<string, unknown>).token).toBe("[REDACTED]");
    expect(() => registry().reg.load([{ id: "x", type: "json-file", options: { project: "proj-a", path: "../outside/secret.txt" } }])).toThrow();
    expect(() => registry().reg.load([{ id: "x", type: "json-file", options: { project: "proj-a", path: ".env" } }])).toThrow();
  });

  it("http-json: agent-side fetch with a secret header that never comes back, no redirects", async () => {
    const secrets = new MemorySecretStore();
    await secrets.set("svc.key", "header-secret-value-123");
    const { reg } = registry(secrets);
    reg.load([
      { id: "svc", type: "http-json", options: { allowPrivate: true, url: `${base}/status`, headerName: "x-api-key", headerSecretRef: "svc.key" } },
      { id: "redir", type: "http-json", options: { allowPrivate: true, url: `${base}/redirect` } },
      { id: "bad", type: "http-json", options: { allowPrivate: true, url: `${base}/bad` } },
    ]);
    const d = (await reg.read("svc", {})) as Record<string, Record<string, unknown>>;
    expect(d.deploy).toEqual({ env: "prod", healthy: true, version: "1.4.2" });
    expect(d.internal!.dbPassword).toBe("[REDACTED]");
    expect(JSON.stringify(d)).not.toContain("abcdefghijklmnop");
    expect(seenHeaders).toContain("header-secret-value-123");
    expect(JSON.stringify(reg.metadata(reg.get("svc")))).not.toContain("header-secret");
    await expect(reg.read("redir", {})).rejects.toMatchObject({ code: "unavailable" });
    await expect(reg.read("bad", {})).rejects.toMatchObject({ code: "unavailable" });
    expect(() => registry().reg.load([{ id: "x", type: "http-json", options: { url: "http://u:p@127.0.0.1/" } }])).toThrow(/headerSecretRef/);
    expect(() => registry().reg.load([{ id: "x", type: "http-json", options: { url: "file:///etc/passwd" } }])).toThrow();
  });

  it("is extensible: custom connector types register through the same API", async () => {
    const { reg } = registry();
    reg.register({
      type: "weather",
      create: (spec) => ({
        id: spec.id, type: "weather", title: "Weather", readRole: "operator",
        dashboards: () => [{ nds: 1, id: "w", title: "W", widgets: [{ id: "t", type: "metric", bind: "$.temp" }] }],
        read: async () => ({ temp: 21, apiToken: "should-not-leave" }),
        actions: [{ name: "refresh", title: "Refresh", minRole: "operator", run: async () => ({ ok: true }) }],
      }),
    });
    reg.load([{ id: "w1", type: "weather" }]);
    expect(await reg.read("w1", {})).toEqual({ temp: 21, apiToken: "[REDACTED]" });
    expect(reg.metadata(reg.get("w1"))).toMatchObject({ readRole: "operator", actions: [{ name: "refresh", minRole: "operator", destructive: false }] });
    // the frozen Claude connector is not built in: only its own module can register it
    expect(() => reg.load([{ id: "claude", type: "claude-overview" }])).toThrow(/unknown connector type/);
    expect(() => reg.load([{ id: "z", type: "unknown-type" }])).toThrow(/unknown connector type/);
    await expect(reg.read("missing", {})).rejects.toMatchObject({ code: "not_found" });
  });

  it("caps connector data size", async () => {
    const { reg } = registry();
    reg.register({ type: "huge", create: (s) => ({ id: s.id, type: "huge", title: "h", readRole: "viewer", dashboards: () => [], actions: [], read: async () => ({ blob: "x".repeat(100_000) }) }) });
    reg.load([{ id: "h", type: "huge" }]);
    await expect(reg.read("h", {})).rejects.toMatchObject({ code: "too_large" });
  });
});
