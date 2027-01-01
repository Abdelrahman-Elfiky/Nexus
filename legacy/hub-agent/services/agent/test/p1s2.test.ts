/**
 * P1S round 2: expiry at the moment of execution, approvals bound to one command, grants from a paired
 * device, approved configuration, and state-file integrity. Every control has an attack and a success case.
 */
import { newMessageId } from "@nexus/protocol";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ProfileManager } from "../src/claude/profiles.js";
import { TaskManager } from "../src/claude/tasks.js";
import type { Connector, ConnectorFactory } from "../src/connectors/types.js";
import { LocalApi } from "../src/local-api.js";
import { MemorySecretStore } from "../src/secrets.js";
import { ApprovalManager, type BoundCommand } from "../src/security/approvals.js";
import { StateCipher } from "../src/security/at-rest.js";
import { readSealedConfig, sealConfig } from "../src/security/config-seal.js";
import { ProjectGuard } from "../src/security/paths.js";
import { openState, StateStore } from "../src/state.js";
import {
  baseConfig, makeWorkspace, pair, sleep, startAgent, startHub, TestApp, waitFor,
  type HubFixture, type TestAgent, type Workspace,
} from "./helpers.js";

let ws: Workspace;
let hub: HubFixture;
let dir: string;
const cleanup: (() => unknown)[] = [];
beforeAll(async () => {
  ws = makeWorkspace();
  hub = await startHub();
  dir = mkdtempSync(join(tmpdir(), "nexus-p1s2-"));
}, 60_000);
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});
afterAll(async () => {
  await hub.stop();
  ws.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const PASS = "correct horse battery staple";
const clock = () => {
  const c = { offset: 0, now: () => Date.now() + c.offset * 1000 };
  return c;
};
const sec = (c: { now(): number }) => Math.floor(c.now() / 1000);
const FAR = Number.MAX_SAFE_INTEGER;

/** A connector whose action can be made slow, as if it waited in a queue before its side effect. */
const effects: string[] = [];
let beforeEffect: () => unknown = () => undefined;
const probe: ConnectorFactory = {
  type: "probe",
  create: (spec): Connector => ({
    id: spec.id, type: "probe", title: "Probe", readRole: "viewer",
    actions: [{
      name: "slow", title: "Slow", minRole: "operator",
      run: async (_p, ctx) => {
        await beforeEffect();
        ctx.assertLive();
        effects.push("done");
        return { ok: true };
      },
    }],
    dashboards: () => [],
    read: async () => ({ value: 1 }),
  }),
};

async function rig(role: "viewer" | "operator" | "admin" = "operator", nowMs?: () => number, adjust?: (c: ReturnType<typeof baseConfig>) => void) {
  const config = baseConfig(hub.url, ws, "p1s2-agent");
  config.connectors = [{ id: "probe1", type: "probe" }];
  adjust?.(config);
  const a = await startAgent(config, { connectorFactories: [probe], ...(nowMs ? { nowMs } : {}) });
  cleanup.push(() => a.stop());
  const app = await device(a, role);
  return { a, app };
}

async function device(a: TestAgent, role: "viewer" | "operator" | "admin") {
  const app = await new TestApp(hub.url, `p1s2 ${role}`).connect();
  cleanup.push(() => app.close());
  await pair(a.agent, app, role);
  await app.handshake();
  return app;
}

/** Waits for approval, then returns a function that presents the same command again. */
async function propose(app: TestApp, method: string, params: Record<string, unknown>, iat?: number) {
  const life = { id: newMessageId(), ...(iat === undefined ? {} : { iat }) };
  const full = { iat: Math.floor(Date.now() / 1000), ...life };
  const first = await app.send(method, params, full);
  expect(first.e?.code, JSON.stringify(first)).toBe("approval_required");
  const id = (first.e!.data!.approval as { id: string }).id;
  return { life: full, id, confirm: () => app.send(method, { ...params, confirm: id }, full) };
}

describe("expiry at the moment of execution", () => {
  const oneAtATime = (c: ReturnType<typeof baseConfig>) => {
    c.limits.maxConcurrentTasks = 1;
    c.profiles[0]!.mock = { steps: 400, stepMs: 25 };
  };
  const start = (prompt: string) => ({ profile: "mock", project: "proj-a", prompt });

  it("a task whose command expired while it waited in the queue never starts", async () => {
    const c = clock();
    const { a, app } = await rig("operator", c.now, oneAtATime);
    const first = (await app.send("task.start", start("first"), { iat: sec(c) })).r as { id: string };
    const queued = (await app.send("task.start", start("second"), { iat: sec(c) })).r as { id: string; status: string };
    expect(queued.status).toBe("queued");
    c.offset = 61;
    a.agent.tasks.cancel(first.id); // frees the slot
    await waitFor(() => a.agent.tasks.get(queued.id).status === "failed", 3000, "queued task expired");
    expect(a.agent.tasks.get(queued.id)).toMatchObject({ error: expect.stringContaining("expired") });
    expect(a.agent.tasks.get(queued.id).startedAt).toBeUndefined();
  });

  it("a queued task still inside its minute does start", async () => {
    const { a, app } = await rig("operator", undefined, oneAtATime);
    const first = (await app.call("task.start", start("first"))).r as { id: string };
    const queued = (await app.call("task.start", start("second"))).r as { id: string };
    a.agent.tasks.cancel(first.id);
    await waitFor(() => a.agent.tasks.get(queued.id).status === "running", 3000, "queued task started");
    a.agent.tasks.cancel(queued.id);
  });

  it("expiry while the credential is being read stops the task before the model is called", async () => {
    let now = 1_000_000_000_000;
    let called = 0;
    const secrets = new MemorySecretStore();
    await secrets.set("k", "sk-ant-api03-mock-0000000000");
    const slow = new Proxy(secrets, { get: (t, k) => k === "get" ? async (ref: string) => { now += 61_000; return t.get(ref); } : Reflect.get(t, k).bind(t) });
    const profiles = new ProfileManager([{ id: "p", label: "p", provider: "anthropic", credentialRef: "k", projects: ["proj-a"] }], slow, async () => async function* () {
      called++;
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "ok", total_cost_usd: 0 };
    });
    const config = baseConfig(hub.url, ws);
    const tm = new TaskManager(profiles, new ProjectGuard(config.projects), new StateStore(null), () => undefined, { maxConcurrentTasks: 1, maxQueuedTasks: 2 }, () => now);
    tm.restore(new StateCipher(randomBytes(32)));
    const t = tm.start({ profile: "p", project: "proj-a", prompt: "x" }, "d", now / 1000 + 60);
    await waitFor(() => tm.get(t.id).status === "failed", 3000, "failed");
    expect(tm.get(t.id).error).toMatch(/expired/);
    expect(called).toBe(0);
    await tm.shutdown();
  });

  it("an action that waited past the expiry performs no side effect; one that did not wait runs", async () => {
    const c = clock();
    const { app } = await rig("operator", c.now);
    effects.length = 0;
    beforeEffect = () => undefined;
    expect((await app.send("connector.action", { id: "probe1", action: "slow" }, { iat: sec(c) })).r).toEqual({ ok: true });
    beforeEffect = () => { c.offset += 61; };
    const late = await app.send("connector.action", { id: "probe1", action: "slow" }, { iat: sec(c) });
    expect(late.e?.code).toBe("expired");
    expect(effects).toEqual(["done"]);
    beforeEffect = () => undefined;
  });
});

describe("an approval belongs to exactly one command", () => {
  const cmd: BoundCommand = { commandId: "c1", principal: "dev1", method: "command.run", params: { id: "clean" }, exp: 2_000_000_060 };
  const fresh = () => {
    const m = new ApprovalManager(() => 2_000_000_000_000);
    const a = m.request(cmd, "s", "paired");
    m.decide(a.id, true);
    return { m, a };
  };

  it.each<[string, Partial<BoundCommand>]>([
    ["another command id", { commandId: "c2" }],
    ["another device", { principal: "dev2" }],
    ["another method", { method: "agent.shutdown" }],
    ["other parameters", { params: { id: "other" } }],
    ["an extra parameter", { params: { id: "clean", args: ["x"] } }],
    ["a later expiry", { exp: cmd.exp + 1 }],
  ])("is refused for %s, and stays usable for its own command", (_n, change) => {
    const { m, a } = fresh();
    expect(m.consume({ ...cmd, ...change }, a.id)).toMatchObject({ ok: false, code: "approval_invalid" });
    expect(m.consume(cmd, a.id).ok).toBe(true);
    expect(m.consume(cmd, a.id)).toMatchObject({ ok: false, code: "approval_invalid" });
  });

  it("never outlives its command", () => {
    let now = 2_000_000_000_000;
    const m = new ApprovalManager(() => now);
    const a = m.request(cmd, "s", "local");
    expect(a.expiresAt).toBe(cmd.exp * 1000);
    now = cmd.exp * 1000;
    expect(() => m.decide(a.id, true)).toThrow(/expired/);
  });

  it("cannot be moved to an identical second command, or to a substituted one under the same id", async () => {
    const { a, app } = await rig("operator");
    const one = await propose(app, "command.run", { id: "clean" });
    const two = await propose(app, "command.run", { id: "clean" });
    // same method and parameters, different command
    expect((await app.send("command.run", { id: "clean", confirm: one.id }, two.life)).e?.code).not.toBeUndefined();
    // same command id with a later expiry, or another method
    expect((await app.send("command.run", { id: "clean", confirm: one.id }, { ...one.life, ttl: 59 })).e?.code).toBe("replayed");
    expect((await app.send("command.run", { id: "hello", confirm: one.id }, one.life)).e?.code).toBe("replayed"); // other parameters
    expect((await app.send("command.list", { confirm: one.id }, one.life)).e?.code).toBe("replayed"); // non-destructive method
    expect(a.agent.audit.memory.some((e) => e.action === "command.run" && e.outcome === "ok")).toBe(false);
    a.agent.approvals.decide(one.id, true);
    const done = await one.confirm();
    expect(done.r).toMatchObject({ command: "clean", exitCode: 0 });
    expect(await one.confirm()).toEqual(done); // the recorded result, not a second run
  });
});

describe("permission grants come only from a paired admin device or the passphrase", () => {
  async function setup() {
    const { a, app: admin } = await rig("admin");
    const local = new LocalApi({ agent: a.agent, port: 0, controlToken: "control-token-for-tests", hookToken: "hook-token-for-tests" });
    const port = await local.start();
    cleanup.push(() => local.stop());
    await a.agent.admin.set(PASS);
    const { token, record } = a.agent.mcpTokens.create({ name: "claude", role: "editor", values: true });
    const http = async (path: string, bearer: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, body: (await r.json()) as Record<string, any> };
    };
    const query = () => http("/mcp/call", token, { tool: "data_query", input: { sourceId: "probe1", query: { dataset: "d", select: ["a"] } } });
    /** The owner approves (never the requester), then the requester sends the same command again. */
    const approved = (g: { id: string; confirm(): ReturnType<TestApp["send"]> }) => { a.agent.approvals.decide(g.id, true); return g.confirm(); };
    return { a, admin, token, record, http, query, approved };
  }
  const rows = (principal: string) => ({ principal, source: "probe1", level: "rows", expiresInSec: 600 });

  it("MCP cannot grant itself anything or approve its own request", async () => {
    const x = await setup();
    expect((await x.query()).status).toBe(403);
    for (const [path, body] of [["/grants", rows(x.record.id)], ["/approvals/decide", { id: "apv_x", approve: true }], ["/auth/check", {}]] as const) {
      expect((await x.http(path, x.token, { ...body, passphrase: PASS })).status, path).toBe(401);
    }
    for (const tool of ["grant_set", "grant.set", "approval_decide", "approval.decide"]) {
      expect((await x.http("/mcp/call", x.token, { tool, input: rows(x.record.id) })).status, tool).toBe(404);
    }
    const asked = await x.http("/mcp/call", x.token, { tool: "action_request", input: { sourceId: "probe1", actionId: "slow" } });
    expect(asked.status).toBe(202);
    expect(x.a.agent.approvals.list()).toContainEqual(expect.objectContaining({ id: asked.body.approvalId, state: "pending", mode: "paired" }));
    expect(x.a.agent.grants.list()).toEqual([]);
    expect((await x.query()).status).toBe(403);
    // and it cannot flood the approval list
    const more = [];
    for (let i = 0; i < 4; i++) more.push((await x.http("/mcp/call", x.token, { tool: "action_request", input: { sourceId: "probe1", actionId: "slow" } })).status);
    expect(more).toContain(429);
  });

  it("an admin device grants in two steps; the grant applies to that client and source, then lapses", async () => {
    const x = await setup();
    const g = await propose(x.admin, "grant.set", rows(x.record.id));
    expect(x.a.agent.grants.list()).toEqual([]); // nothing happens before the confirmation
    expect((await g.confirm()).e?.code).toBe("approval_pending"); // the requester's confirmation is not enough
    const second = await device(x.a, "admin");
    await second.call("approval.decide", { id: g.id, approve: true });
    expect((await g.confirm()).r).toMatchObject({ principal: x.record.id, level: "rows" });
    expect((await x.query()).status).toBe(501); // permitted; execution arrives in P3
    expect(x.a.agent.grants.level("someone-else", "probe1")).toBe("schema");
    expect((await x.admin.call("grant.list")).r).toMatchObject({ grants: [{ source: "probe1", level: "rows" }] });
    const hide = await propose(x.admin, "grant.set", { principal: x.record.id, source: "probe1", level: "hidden" });
    expect((await x.approved(hide)).e).toBeUndefined();
    expect((await x.query()).status).toBe(404);
  });

  it("a non-admin device cannot grant, list grants or decide approvals", async () => {
    const x = await setup();
    const operator = await device(x.a, "operator");
    for (const [m, p] of [["grant.set", rows(x.record.id)], ["grant.list", {}], ["approval.decide", { id: "apv_x", approve: true }]] as const) {
      expect((await operator.call(m, p)).e?.code, m).toBe("forbidden");
    }
    expect(x.a.agent.grants.list()).toEqual([]);
  });

  it("refuses unknown clients and sources, and long-lived access to values", async () => {
    const x = await setup();
    for (const [bad, code] of [[rows("mcp_nobody"), "not_found"], [{ ...rows(x.record.id), source: "nope" }, "not_found"], [{ ...rows(x.record.id), expiresInSec: 90_000 }, "invalid"]] as const) {
      const g = await propose(x.admin, "grant.set", bad);
      expect((await x.approved(g)).e?.code).toBe(code);
    }
    expect(x.a.agent.grants.list()).toEqual([]);
  });

  it("revoking the token removes its grants and pending requests", async () => {
    const x = await setup();
    const g = await propose(x.admin, "grant.set", rows(x.record.id));
    await x.approved(g);
    await x.http("/mcp/call", x.token, { tool: "action_request", input: { sourceId: "probe1", actionId: "slow" } });
    x.a.agent.revokeMcpToken(x.record.id);
    expect(x.a.agent.grants.list()).toEqual([]);
    expect(x.a.agent.approvals.list().filter((v) => v.device === `mcp:${x.record.id}`)).toEqual([]);
  });

  it("a paired admin decides an MCP request, but never a this-machine-only approval", async () => {
    const x = await setup();
    const asked = (await x.http("/mcp/call", x.token, { tool: "action_request", input: { sourceId: "probe1", actionId: "slow" } })).body;
    // Deciding is itself the signed decision: one command from the paired device.
    expect((await x.admin.call("approval.decide", { id: asked.approvalId, approve: true })).r).toMatchObject({ state: "approved", mode: "paired" });
    const shutdown = await propose(x.admin, "agent.shutdown", {}); // mode "local"
    expect((await x.admin.call("approval.decide", { id: shutdown.id, approve: true })).e?.code).toBe("forbidden");
    expect((await shutdown.confirm()).e?.code).toBe("approval_pending");
  });
});

describe("configuration must be the approved one", () => {
  const key = randomBytes(32);
  it("accepts a sealed file and refuses any change, a missing seal or another key", () => {
    const path = join(dir, "agent.json");
    writeFileSync(path, '{"commands":[]}');
    expect(() => readSealedConfig(path, key)).toThrow(/without approval/);
    sealConfig(path, key);
    expect(readSealedConfig(path, key)).toBe('{"commands":[]}');
    expect(() => readSealedConfig(path, randomBytes(32))).toThrow(/without approval/);
    writeFileSync(path, '{"commands":[{"argv":["evil"]}]}');
    expect(() => readSealedConfig(path, key)).toThrow(/without approval/);
    rmSync(`${path}.seal`);
    expect(() => readSealedConfig(path, key)).toThrow(/without approval/);
  });
});

describe("state file integrity", () => {
  const key = randomBytes(32);
  let n = 0;
  function written() {
    const path = join(dir, `state-${n++}.json`);
    const s = new StateStore(path).open(key, true);
    s.upsertDevice({ id: "d1", spk: "a", kpk: "b", name: "phone", platform: "android", role: "viewer", pairedAt: 1 });
    return { path, s };
  }
  const reopen = (path: string, k = key) => new StateStore(path).open(k);
  const edit = (path: string, from: string, to: string) => writeFileSync(path, readFileSync(path, "utf8").replace(from, to));

  it("round-trips an untouched file", () => {
    const { path } = written();
    expect(reopen(path).device("d1")).toMatchObject({ role: "viewer" });
  });

  it.each<[string, (p: string) => void, RegExp]>([
    ["a raised device role", (p) => edit(p, '"viewer"', '"admin"'), /integrity check/],
    ["a planted token", (p) => edit(p, '"devices"', '"mcpTokens": [], "devices"'), /integrity check/],
    ["a forged number", (p) => edit(p, '"seq": 1', '"seq": 99'), /integrity check/],
    ["truncation", (p) => writeFileSync(p, readFileSync(p, "utf8").slice(0, 40)), /damaged/],
    ["an unsigned file", (p) => writeFileSync(p, '{"v":1,"devices":[],"revoked":[]}'), /integrity check/],
    ["deletion", (p) => rmSync(p), /missing/],
    ["an edited anchor", (p) => edit(`${p}.anchor`, '"seq": 1', '"seq": 0'), /integrity check/],
  ])("refuses %s and leaves the files as found", (_n, tamper, error) => {
    const { path } = written();
    tamper(path);
    const read = () => { try { return readFileSync(path, "utf8"); } catch { return undefined; } };
    const before = read();
    expect(() => reopen(path)).toThrow(error);
    expect(read()).toBe(before);
  });

  it("refuses an older copy put back, and a file signed with another key", () => {
    const { path, s } = written();
    copyFileSync(path, `${path}.old`);
    s.revokeDevice("d1", 2);
    expect(() => reopen(path, randomBytes(32))).toThrow(/integrity check/);
    copyFileSync(`${path}.old`, path);
    expect(() => reopen(path)).toThrow(/rollback/);
  });

  it("DOCUMENTED LIMIT: putting back older copies of both files is not detected", () => {
    const { path, s } = written();
    copyFileSync(path, `${path}.old`);
    copyFileSync(`${path}.anchor`, `${path}.old-anchor`);
    s.revokeDevice("d1", 2);
    copyFileSync(`${path}.old`, path);
    copyFileSync(`${path}.old-anchor`, `${path}.anchor`);
    expect(reopen(path).isRevoked("d1")).toBe(false);
  });

  it("the agent refuses to start on tampered state", async () => {
    const path = join(dir, "agent-state.json");
    const secrets = new MemorySecretStore();
    (await openState(path, secrets, true)).save();
    edit(path, '"devices": []', '"devices": [{}]');
    await expect(startAgent(baseConfig(hub.url, ws), { statePath: path, secrets })).rejects.toThrow(/refusing to use the saved state/);
    await sleep(10);
  });
});
