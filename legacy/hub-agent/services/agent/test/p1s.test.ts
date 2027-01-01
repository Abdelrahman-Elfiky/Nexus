/** Phase P1S: command lifetime and replay, admin passphrase, MCP tokens, parameter validation. */
import { generateIdentity, newMessageId } from "@nexus/protocol";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Connector, ConnectorFactory } from "../src/connectors/types.js";
import { LocalApi } from "../src/local-api.js";
import { MemorySecretStore } from "../src/secrets.js";
import { AdminAuth, SCRYPT_PARAMS } from "../src/security/admin.js";
import { MCP_ROLES, McpTokens, type McpTokenRecord } from "../src/security/mcp-tokens.js";
import {
  baseConfig, makeWorkspace, pair, sleep, startAgent, startHub, TEST_SCRYPT, TestApp, waitFor,
  type HubFixture, type TestAgent, type Workspace,
} from "./helpers.js";

let ws: Workspace;
let hub: HubFixture;
const cleanup: (() => unknown)[] = [];
beforeAll(async () => {
  ws = makeWorkspace();
  hub = await startHub();
}, 60_000);
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});
afterAll(async () => {
  await hub.stop();
  ws.cleanup();
});

const PASS = "correct horse battery staple";
/** A clock the test can move; the agent judges every command by it. */
const clock = () => {
  const c = { offset: 0, now: () => Date.now() + c.offset * 1000 };
  return c;
};

const runs: Record<string, unknown>[] = [];
const probe: ConnectorFactory = {
  type: "probe",
  create: (spec): Connector => ({
    id: spec.id, type: "probe", title: "Probe", readRole: "viewer",
    actions: [
      {
        name: "set", title: "Set", minRole: "operator",
        paramsSchema: { type: "object", additionalProperties: false, properties: { level: { type: "integer", minimum: 0, maximum: 3 } }, required: ["level"] },
        run: async (p) => (runs.push(p), { ok: true }),
      },
      { name: "ping", title: "Ping", minRole: "operator", run: async (p) => (runs.push(p), { ok: true }) },
    ],
    dashboards: () => [],
    read: async () => ({ value: 1 }),
  }),
};

async function rig(extra: Parameters<typeof startAgent>[1] = {}, role: "viewer" | "operator" | "admin" = "operator") {
  const config = baseConfig(hub.url, ws, "p1s-agent");
  config.connectors = [{ id: "probe1", type: "probe" }];
  const a = await startAgent(config, { connectorFactories: [probe], ...extra });
  cleanup.push(() => a.stop());
  const app = await new TestApp(hub.url, "p1s phone").connect();
  cleanup.push(() => app.close());
  await pair(a.agent, app, role);
  await app.handshake();
  return { a, app };
}

const startArgs = { profile: "mock", project: "proj-a", prompt: "p1s" };
const count = (a: TestAgent) => a.agent.tasks.list({ limit: 100 }).length;
async function send(app: TestApp, method: string, params: Record<string, unknown>, life: { iat?: number; ttl?: number; id?: string }) {
  const { env, reqId } = app.buildRequest(method, params, "session", life);
  const p = app.waitResponse(reqId);
  await app.client.send(env);
  return p;
}
const sec = (c: { now(): number }) => Math.floor(c.now() / 1000);

describe("command expiry", () => {
  it("accepts a state-changing command that is still inside its minute", async () => {
    const c = clock();
    const { a, app } = await rig({ nowMs: c.now });
    const r = await send(app, "task.start", startArgs, { iat: sec(c) - 55, ttl: 60 });
    expect(r.e).toBeUndefined();
    expect(count(a)).toBe(1);
  });

  it.each([
    ["at its expiry second", -60, 60, "expired"],
    ["two minutes old", -120, 60, "expired"],
    ["an hour old", -3600, 60, "expired"],
    ["eight days old", -8 * 24 * 3600, 60, "expired"],
    ["claiming a 61 second life", 0, 61, "invalid"],
    ["claiming a seven day life", -3600, 7 * 24 * 3600, "invalid"],
    ["dated in the future", 120, 60, "invalid"],
  ])("rejects a state-changing command %s", async (_n, age, ttl, code) => {
    const c = clock();
    const { a, app } = await rig({ nowMs: c.now });
    const r = await send(app, "task.start", startArgs, { iat: sec(c) + age, ttl });
    expect(r.e?.code).toBe(code);
    expect(count(a)).toBe(0);
    expect(a.agent.audit.memory.some((e) => e.outcome === "denied" && e.action === "task.start")).toBe(true);
  });

  it("judges expiry by the Core's clock, not the sender's", async () => {
    const c = clock();
    const { a, app } = await rig({ nowMs: c.now });
    c.offset = 3600; // the Core is an hour ahead of the phone
    expect((await send(app, "task.start", startArgs, {})).e?.code).toBe("expired");
    expect(count(a)).toBe(0);
  });

  it("limits sensitive commands to 60 seconds and reads to 120", async () => {
    const { a, app } = await rig();
    expect((await send(app, "connector.action", { id: "probe1", action: "ping" }, { ttl: 90 })).e?.code).toBe("invalid");
    expect((await send(app, "agent.info", {}, { ttl: 120 })).r).toMatchObject({ id: a.agent.id });
    expect((await send(app, "agent.info", {}, { ttl: 121 })).e?.code).toBe("invalid");
  });

  it("drops a request with missing or malformed lifetime fields without executing it", async () => {
    const { a, app } = await rig();
    const channel = app.channel!;
    const base = { k: "req", id: newMessageId(), m: "task.start", p: startArgs };
    const now = Math.floor(Date.now() / 1000);
    for (const bad of [base, { ...base, iat: now }, { ...base, exp: now + 60 }, { ...base, iat: "now", exp: now + 60 }, { ...base, iat: now, exp: now - 1 }, { ...base, iat: now, exp: now + 60.5 }, { ...base, id: "short", iat: now, exp: now + 60 }]) {
      const f = channel.encrypt(new TextEncoder().encode(JSON.stringify(bad)));
      await app.client.send({ v: 1, id: newMessageId(), from: app.identity.id, to: a.agent.id, ts: now, mode: "session", body: { sid: channel.sidB64, c: f.c, ct: f.ct } });
    }
    await sleep(300);
    expect(count(a)).toBe(0);
  });

  it("re-checks expiry after approval: an approval cannot revive an old command", async () => {
    const c = clock();
    const { a, app } = await rig({ nowMs: c.now });
    const id = newMessageId();
    const first = await send(app, "command.run", { id: "clean" }, { id, iat: sec(c) });
    expect(first.e?.code).toBe("approval_required");
    const confirm = (first.e!.data!.approval as { id: string }).id;
    c.offset = 90;
    const late = await send(app, "command.run", { id: "clean", confirm }, { iat: sec(c) - 90 });
    expect(late.e?.code).toBe("expired");
    expect(a.agent.audit.memory.some((e) => e.action === "command.run" && e.outcome === "ok")).toBe(false);
  });
});

describe("replay", () => {
  it("executes a command id once, even with fresh timestamps", async () => {
    const { a, app } = await rig();
    const id = newMessageId();
    const life = { id, iat: Math.floor(Date.now() / 1000) };
    const first = await send(app, "task.start", startArgs, life);
    expect(first.e).toBeUndefined();
    expect(await send(app, "task.start", startArgs, life)).toEqual(first); // the recorded result
    expect((await send(app, "task.start", { ...startArgs, prompt: "other" }, life)).e?.code).toBe("replayed");
    expect(count(a)).toBe(1);
  });

  it("remembers executed ids across a Core restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-p1s-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const shared = { identity: generateIdentity(), secrets: new MemorySecretStore(), statePath: join(dir, "state.json") };
    const first = await rig(shared);
    const id = newMessageId();
    const life = { id, iat: Math.floor(Date.now() / 1000) };
    const original = await send(first.app, "task.start", startArgs, life);
    expect(original.e).toBeUndefined();
    await first.a.stop();
    const second = await startAgent(baseConfig(hub.url, ws, "p1s-agent"), shared);
    cleanup.push(() => second.stop());
    await first.app.handshake();
    expect(await send(first.app, "task.start", startArgs, life)).toEqual(original);
    expect(second.agent.tasks.list({ limit: 100 }).filter((t) => t.status === "queued" || t.status === "running")).toHaveLength(0);
  });
});

describe("parameter validation before any connector or execution layer", () => {
  it("runs a connector action only with parameters its schema allows", async () => {
    const { app } = await rig();
    runs.length = 0;
    const call = (action: string, params?: unknown) => app.call("connector.action", { id: "probe1", action, ...(params === undefined ? {} : { params }) });
    for (const bad of [{}, { level: 4 }, { level: -1 }, { level: "1" }, { level: 1, extra: true }, { level: 1, __proto__x: 1 }, [1]]) {
      expect((await call("set", bad)).e?.code, JSON.stringify(bad)).toBe("invalid");
    }
    expect((await call("ping", { anything: 1 })).e?.code).toBe("invalid"); // no schema = no parameters
    expect(runs).toEqual([]);
    expect((await call("set", { level: 2 })).e).toBeUndefined();
    expect((await call("ping")).e).toBeUndefined();
    expect(runs).toEqual([{ level: 2 }, {}]);
  });

  it("refuses undeclared read queries and unknown method parameters", async () => {
    const { app } = await rig();
    expect((await app.call("connector.read", { id: "probe1", query: { sql: "drop" } })).e?.code).toBe("invalid");
    expect((await app.call("connector.read", { id: "probe1" })).e).toBeUndefined();
    expect((await app.call("agent.info", { admin: true })).e?.code).toBe("invalid");
    expect((await app.call("task.start", { ...startArgs, autoApprove: true })).e?.code).toBe("invalid");
    expect((await app.call("device.setRole", { id: "x", role: "root" })).e?.code).toBe("invalid");
  });
});

describe("admin passphrase", () => {
  const make = (c = clock(), secrets = new MemorySecretStore()) => {
    const store = { data: {} as { adminThrottle?: { fails: number; until: number } }, save: () => undefined };
    return { c, secrets, store, auth: new AdminAuth(secrets, store, c.now, TEST_SCRYPT) };
  };

  it("stores only a salted hash, and salts differ", async () => {
    const x = make();
    const y = make();
    await x.auth.set(PASS);
    await y.auth.set(PASS);
    const [vx, vy] = [await x.secrets.get("admin-verifier"), await y.secrets.get("admin-verifier")];
    expect(vx).not.toContain(PASS);
    expect(JSON.parse(vx!).hash).not.toBe(JSON.parse(vy!).hash);
    expect(JSON.parse(vx!).salt).not.toBe(JSON.parse(vy!).salt);
    expect(await x.auth.verify(PASS)).toBe(true);
  });

  it("uses expensive scrypt parameters in production", () => {
    expect(SCRYPT_PARAMS).toEqual({ N: 2 ** 17, r: 8, p: 1 });
  });

  it("refuses short passphrases and fails closed when none is set", async () => {
    const x = make();
    await expect(x.auth.set("short")).rejects.toMatchObject({ code: "weak" });
    await expect(x.auth.verify("anything at all")).rejects.toMatchObject({ code: "not_set" });
  });

  it("delays grow with every failure, survive a restart, and reject even the right passphrase while locked", async () => {
    const x = make();
    await x.auth.set(PASS);
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      expect(await x.auth.verify("wrong passphrase")).toBe(false);
      const wait = x.store.data.adminThrottle!.until - x.c.now();
      waits.push(Math.round(wait / 1000));
      const restarted = new AdminAuth(x.secrets, x.store, x.c.now, TEST_SCRYPT);
      await expect(restarted.verify(PASS)).rejects.toMatchObject({ code: "locked" });
      x.c.offset += wait / 1000 + 0.1;
    }
    expect(waits).toEqual([1, 2, 4, 8]);
    expect(await x.auth.verify(PASS)).toBe(true);
    expect(x.store.data.adminThrottle).toEqual({ fails: 0, until: 0 });
  });

  it("does not let parallel guesses slip past the lock", async () => {
    const x = make();
    await x.auth.set(PASS);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => x.auth.verify("wrong passphrase")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});

describe("local administration", () => {
  async function api() {
    const c = clock();
    const { a, app } = await rig({ nowMs: c.now });
    const control = "control-token-for-tests";
    const local = new LocalApi({ agent: a.agent, port: 0, controlToken: control, hookToken: "hook-token-for-tests" });
    const port = await local.start();
    cleanup.push(() => local.stop());
    await a.agent.admin.set(PASS);
    const call = async (path: string, token: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, body: (await r.json()) as Record<string, any> };
    };
    const admin = (path: string, body: Record<string, unknown> = {}) => call(path, control, { ...body, passphrase: PASS });
    return { a, app, c, control, call, admin };
  }
  const POSTS = ["/pair", "/pair/confirm", "/devices/revoke", "/approvals/decide", "/mcp/tokens", "/mcp/tokens/revoke", "/shutdown", "/retire"];

  it("the control token alone cannot change anything", async () => {
    const x = await api();
    for (const path of POSTS) expect((await x.call(path, x.control, { id: x.app.identity.id, approve: true, role: "admin", name: "x" })).status, path).toBe(401);
    expect(x.a.agent.devices()).toHaveLength(1);
    expect(x.a.agent.mcpTokens.list()).toEqual([]);
    expect((await x.call("/status", x.control)).status).toBe(200);
  });

  it("a wrong passphrase is refused, throttled and never logged", async () => {
    const x = await api();
    const wrong = "a very wrong passphrase";
    expect((await x.call("/mcp/tokens", x.control, { passphrase: wrong, name: "n", role: "editor" })).status).toBe(401);
    expect((await x.admin("/mcp/tokens", { name: "n", role: "editor" })).status).toBe(429);
    x.c.offset = 5;
    expect((await x.admin("/mcp/tokens", { name: "n", role: "editor" })).status).toBe(200);
    const everything = JSON.stringify(x.a.agent.audit.memory) + x.a.logs.join("\n") + JSON.stringify(x.a.agent.state.data);
    expect(everything).not.toContain(wrong);
    expect(everything).not.toContain(PASS);
  });

  it("MCP tokens cannot approve, pair, grant, revoke or mint tokens", async () => {
    const x = await api();
    const { token, record } = (await x.admin("/mcp/tokens", { name: "claude", role: "editor" })).body as { token: string; record: { id: string } };
    for (const path of [...POSTS, "/status", "/devices", "/approvals", "/mcp/tokens"]) {
      const body = { passphrase: PASS, id: record.id, approve: true, role: "editor", name: "x" };
      expect((await x.call(path, token, path === "/status" ? undefined : body)).status, path).toBe(401);
    }
    for (const tool of ["approval_decide", "device_revoke", "grant_set", "token_create", "pair_confirm"]) {
      expect((await x.call("/mcp/call", token, { tool, input: {} })).status, tool).toBe(404);
    }
    expect(x.a.agent.devices()).toHaveLength(1);
    expect(x.a.agent.mcpTokens.list()).toHaveLength(1);
    expect((await x.call("/mcp/whoami", token)).body.permissions).toEqual(MCP_ROLES.editor);
  });

  it("enforces each token's permissions and input schemas, and executes nothing yet", async () => {
    const x = await api();
    const mint = async (role: string) => (await x.admin("/mcp/tokens", { name: role, role })).body.token as string;
    const observer = await mint("observer");
    const reader = await mint("reader");
    const editor = await mint("editor");
    const tool = (t: string, name: string, input: unknown = {}) => x.call("/mcp/call", t, { tool: name, input });
    expect((await tool(observer, "status_get")).status).toBe(501);
    expect((await tool(observer, "dashboard_list")).body.error).toBe("permission_required");
    expect((await tool(reader, "dashboard_list")).status).toBe(501);
    expect((await tool(reader, "dashboard_delete", { dashboardId: "d1" })).status).toBe(403);
    expect((await tool(editor, "data_query", { sourceId: "s", query: { dataset: "d", select: ["a"] } })).status).toBe(403); // values are separate
    expect((await tool(editor, "dashboard_delete", { dashboardId: "d1", force: true })).status).toBe(400);
    expect((await tool(editor, "action_request", { sourceId: "probe1", actionId: "set", params: { level: 9 } })).status).toBe(400);
    expect((await tool(editor, "action_request", { sourceId: "probe1", actionId: "nope" })).status).toBe(404);
    runs.length = 0;
    const ok = await tool(editor, "action_request", { sourceId: "probe1", actionId: "set", params: { level: 1 } });
    expect(ok.status).toBe(202); // only a request for a person to decide
    expect(ok.body).toMatchObject({ error: "approval_pending", approvalId: expect.any(String) });
    expect(runs).toEqual([]);
  });

  it("revoked and expired tokens stop working", async () => {
    const x = await api();
    const one = (await x.admin("/mcp/tokens", { name: "one", role: "reader", ttlSec: 60 })).body;
    const two = (await x.admin("/mcp/tokens", { name: "two", role: "reader" })).body;
    await x.admin("/mcp/tokens/revoke", { id: two.record.id });
    expect((await x.call("/mcp/whoami", two.token)).status).toBe(401);
    expect((await x.call("/mcp/whoami", one.token)).status).toBe(200);
    x.c.offset = 61;
    expect((await x.call("/mcp/whoami", one.token)).status).toBe(401);
  });

  it("pairing and revocation work with the passphrase", async () => {
    const x = await api();
    expect((await x.admin("/devices/revoke", { id: x.app.identity.id })).status).toBe(200);
    await waitFor(() => !hub.store.isMember(x.app.identity.id), 3000, "removed from hub");
    expect(x.a.agent.devices()).toHaveLength(0);
  });
});

describe("MCP token records", () => {
  const make = () => {
    const c = clock();
    const store = { data: {} as { mcpTokens?: McpTokenRecord[] }, save: () => undefined };
    return { c, store, tokens: new McpTokens(store, c.now) };
  };

  it("keeps only a hash, and a caller cannot widen its permissions", () => {
    const { store, tokens } = make();
    const { token } = tokens.create({ name: "a", role: "observer" });
    expect(JSON.stringify(store.data)).not.toContain(token);
    const got = tokens.authenticate(token)!;
    got.permissions.push("write", "values");
    expect(tokens.authenticate(token)!.permissions).toEqual(["metadata"]);
    expect(tokens.authenticate(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeUndefined();
  });

  it("rejects unknown roles, over-long lifetimes and long-lived value access", () => {
    const { tokens } = make();
    for (const role of ["admin", "approver", "__proto__", "constructor"]) expect(() => tokens.create({ name: "a", role }), role).toThrow(/role/);
    expect(() => tokens.create({ name: "a", role: "reader", ttlSec: 91 * 86400 })).toThrow(/ttlSec/);
    expect(() => tokens.create({ name: "a", role: "reader", values: true, ttlSec: 2 * 86400 })).toThrow(/ttlSec/);
    expect(() => tokens.create({ name: "a", role: "reader", values: "yes" })).toThrow(/values/);
    expect(tokens.create({ name: "a", role: "reader", values: true }).record.permissions).toContain("values");
  });
});

describe("pairing requests", () => {
  it("cannot be accepted more than ten minutes after they arrived", async () => {
    const c = clock();
    const a = await startAgent(baseConfig(hub.url, ws, "late-confirm"), { nowMs: c.now });
    cleanup.push(() => a.stop());
    const app = await new TestApp(hub.url, "slow phone").connect();
    cleanup.push(() => app.close());
    await app.sendPairRequest((await a.agent.link.createOffer("admin", 120)).code);
    const pending = await waitFor(() => a.agent.link.pendingPairings()[0], 4000, "pending");
    c.offset = 601;
    await expect(a.agent.link.confirmPairing(pending.id, true)).rejects.toThrow(/no such pending/);
    expect(a.agent.devices()).toHaveLength(0);
  });
});
