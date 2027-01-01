/**
 * P1S round 3: the requester is never the approver, identical retries get the recorded result, lost
 * state is never a new installation, and the frozen modules are off by default.
 */
import { generateIdentity, newMessageId } from "@nexus/protocol";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import type { Connector, ConnectorFactory } from "../src/connectors/types.js";
import { LocalApi } from "../src/local-api.js";
import { MemorySecretStore } from "../src/secrets.js";
import { ApprovalManager, type BoundCommand } from "../src/security/approvals.js";
import { StateCipher } from "../src/security/at-rest.js";
import { CommandGate, type CommandMemory } from "../src/security/command-gate.js";
import { readRevocations } from "../src/security/revocations.js";
import { openState } from "../src/state.js";
import {
  baseConfig, HUB_NAME, makeWorkspace, pair, startAgent, startHub, TestApp,
  type HubFixture, type TestAgent, type Workspace,
} from "./helpers.js";

let ws: Workspace;
let hub: HubFixture;
let dir: string;
const cleanup: (() => unknown)[] = [];
beforeAll(async () => {
  ws = makeWorkspace();
  hub = await startHub();
  dir = mkdtempSync(join(tmpdir(), "nexus-p1s3-"));
}, 60_000);
afterEach(async () => {
  effects = 0;
  gateOpen = Promise.resolve();
  for (const c of cleanup.splice(0).reverse()) await c();
});
afterAll(async () => {
  await hub.stop();
  ws.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

let effects = 0;
let gateOpen: Promise<unknown> = Promise.resolve();
const probe: ConnectorFactory = {
  type: "probe",
  create: (spec): Connector => ({
    id: spec.id, type: "probe", title: "Probe", readRole: "viewer",
    actions: [
      { name: "count", title: "Count", minRole: "operator", run: async () => { await gateOpen; return { n: ++effects }; } },
      { name: "wipe", title: "Wipe", minRole: "operator", destructive: true, run: async () => ({ n: ++effects }) },
    ],
    dashboards: () => [],
    read: async () => ({ value: 1 }),
  }),
};
const COUNT = { id: "probe1", action: "count" };
const WIPE = { id: "probe1", action: "wipe" };
const now = () => Math.floor(Date.now() / 1000);

function config() {
  const c = baseConfig(hub.url, ws, "p1s3-agent");
  c.connectors = [{ id: "probe1", type: "probe" }];
  return c;
}
async function agent(extra: Parameters<typeof startAgent>[1] = {}, c = config()) {
  const a = await startAgent(c, { connectorFactories: [probe], ...extra });
  cleanup.push(() => a.stop());
  return a;
}
async function device(a: TestAgent, role: "viewer" | "operator" | "admin", identity?: TestApp["identity"]) {
  const app = await new TestApp(hub.url, `p1s3 ${role}`).connect();
  if (identity) Object.assign(app, { identity });
  cleanup.push(() => app.close());
  await pair(a.agent, app, role);
  await app.handshake();
  return app;
}
async function ask(app: TestApp, method: string, params: Record<string, unknown>) {
  const life = { id: newMessageId(), iat: now() };
  const res = await app.send(method, params, life);
  expect(res.e?.code, JSON.stringify(res)).toBe("approval_required");
  const approval = res.e!.data!.approval as { id: string; mode: string; summary: string };
  return { life, res, ...approval, confirm: () => app.send(method, { ...params, confirm: approval.id }, life) };
}

describe("the requester is never the approver", () => {
  it("an admin cannot approve its own request; another admin can, once", async () => {
    const a = await agent();
    const alice = await device(a, "admin");
    const bob = await device(a, "admin");
    const req = await ask(alice, "connector.action", WIPE);
    expect((await req.confirm()).e?.code).toBe("approval_pending"); // confirming is not approving
    expect((await alice.call("approval.decide", { id: req.id, approve: true })).e?.code).toBe("forbidden");
    expect(effects).toBe(0);
    expect((await bob.call("approval.decide", { id: req.id, approve: true })).r).toMatchObject({ state: "approved" });
    expect((await req.confirm()).r).toEqual({ n: 1 });
    expect(effects).toBe(1);
  });

  it("an approval cannot be substituted into another request, and dies with its approver", async () => {
    const a = await agent();
    const alice = await device(a, "admin");
    const bob = await device(a, "admin");
    const one = await ask(alice, "connector.action", WIPE);
    const two = await ask(alice, "connector.action", WIPE);
    await bob.call("approval.decide", { id: one.id, approve: true });
    expect((await alice.send("connector.action", { ...WIPE, confirm: one.id }, two.life)).e?.code).toBe("approval_required"); // recorded answer of `two`
    expect(effects).toBe(0);
    a.agent.state.upsertDevice({ ...a.agent.state.device(bob.identity.id)!, role: "viewer" });
    expect((await one.confirm()).e?.code).toBe("approval_invalid");
    expect(effects).toBe(0);
  });

  it("shows the approver every parameter, and refuses what cannot be shown in full", async () => {
    const a = await agent();
    const alice = await device(a, "admin");
    const req = await ask(alice, "connector.action", WIPE);
    expect(req.summary).toContain('"action":"wipe"');
    const huge = await alice.call("command.run", { id: "clean", args: Array(32).fill("x".repeat(1024)) });
    expect(huge.e?.code).toBe("too_large");
  });

  it("the manager refuses a self-decision however it is called", () => {
    const cmd: BoundCommand = { commandId: "c", principal: "dev1", method: "m", params: {}, exp: now() + 60 };
    const m = new ApprovalManager();
    const a = m.request(cmd, "s", "paired");
    expect(() => m.decide(a.id, true, { kind: "device", id: "dev1" })).toThrow(/own request/);
    expect(m.consume(cmd, a.id)).toMatchObject({ code: "approval_pending" });
  });
});

describe("repeating a command id", () => {
  it("an identical repeat gets the recorded result and does not run again; a different command is refused", async () => {
    const a = await agent();
    const op = await device(a, "operator");
    const life = { id: newMessageId(), iat: now() };
    const first = await op.send("connector.action", COUNT, life);
    expect(first.r).toEqual({ n: 1 });
    expect((await op.send("connector.action", COUNT, life)).r).toEqual({ n: 1 });
    expect(effects).toBe(1);
    expect((await op.send("connector.action", WIPE, life)).e?.code).toBe("replayed");
    expect((await op.send("agent.info", {}, life)).e?.code).toBe("replayed");
    expect((await op.send("connector.action", COUNT, { ...life, ttl: 59 })).e?.code).toBe("replayed");
    const other = await device(a, "operator");
    expect((await other.send("connector.action", COUNT, life)).e?.code).toBe("replayed");
    expect(effects).toBe(1);
  });

  it("a repeat that arrives while the first is still running does not start a second run", async () => {
    let release!: () => void;
    gateOpen = new Promise<void>((r) => (release = r));
    const a = await agent();
    const op = await device(a, "operator");
    const d = op.identity.id;
    const req = { k: "req" as const, id: newMessageId(), m: "connector.action", p: COUNT, iat: now(), exp: now() + 60 };
    const first = a.agent.router.dispatch(d, req, "session");
    expect(await a.agent.router.dispatch(d, req, "session")).toMatchObject({ e: { code: "in_progress" } });
    release();
    expect(await first).toMatchObject({ r: { n: 1 } });
    expect(effects).toBe(1);
  });

  it("the recorded result survives a restart and is not stored in the clear", async () => {
    const path = join(dir, "replay.json");
    const secrets = new MemorySecretStore();
    const identity = generateIdentity();
    const one = await agent({ statePath: path, secrets, identity });
    const op = await device(one, "operator");
    const req = { k: "req" as const, id: newMessageId(), m: "project.list", p: {}, iat: now(), exp: now() + 60 };
    const first = await one.agent.router.dispatch(op.identity.id, req, "session");
    expect(readFileSync(path, "utf8")).not.toContain("Project A");
    await one.stop();
    const two = await agent({ statePath: path, secrets, identity });
    expect(await two.agent.router.dispatch(op.identity.id, req, "session")).toEqual(first);
  });

  it("an interrupted command has no result, and is still not run again", () => {
    const store: CommandMemory = { data: {}, save: () => undefined };
    const gate = new CommandGate(store, Date.now);
    gate.useCipher(StateCipher.ephemeral());
    const cmd = { id: "x", iat: now(), exp: now() + 60 };
    expect(gate.admit(cmd, "change", "fp")).toEqual({ ok: true });
    const again = gate.admit(cmd, "change", "fp");
    expect(again).toMatchObject({ ok: true, repeat: { fp: "fp" } });
    expect(gate.recorded("x", (again as { repeat: { exp: number; fp: string } }).repeat)).toBeUndefined();
    expect(gate.admit(cmd, "change", "other")).toMatchObject({ ok: false, code: "replayed" });
  });
});

describe("lost or restored state", () => {
  async function revokedOnDisk() {
    const path = join(dir, `${newMessageId()}.json`);
    const secrets = new MemorySecretStore();
    const identity = generateIdentity();
    const one = await agent({ statePath: path, secrets, identity });
    const phone = await device(one, "operator");
    copyFileSync(path, `${path}.backup`);
    copyFileSync(`${path}.anchor`, `${path}.backup-anchor`);
    await one.agent.revokeDevice(phone.identity.id);
    await one.stop();
    return { path, secrets, identity, phone: phone.identity.id };
  }

  it("losing both files is an error, not a new installation", async () => {
    const x = await revokedOnDisk();
    rmSync(x.path);
    rmSync(`${x.path}.anchor`);
    await expect(openState(x.path, x.secrets)).rejects.toThrow(/no saved state/);
    const { Agent } = await import("../src/agent.js");
    const a = new Agent({ config: config(), identity: x.identity, secrets: x.secrets, statePath: x.path, auditPath: null, elevatedCheck: () => false });
    await expect(a.start()).rejects.toThrow(/no saved state/);
  });

  it("revocations survive a reset, and every device must be paired again", async () => {
    const x = await revokedOnDisk();
    rmSync(x.path);
    rmSync(`${x.path}.anchor`);
    (await openState(x.path, x.secrets, true)).save(); // what `state reset` does
    const a = await agent({ statePath: x.path, secrets: x.secrets, identity: x.identity });
    expect(a.agent.devices()).toEqual([]);
    expect(a.agent.state.isRevoked(x.phone)).toBe(true);
    expect(await readRevocations(x.secrets)).toContainEqual(expect.objectContaining({ id: x.phone }));
  });

  it("restoring an old backup of both files does not bring a revoked device back", async () => {
    const x = await revokedOnDisk();
    copyFileSync(`${x.path}.backup`, x.path);
    copyFileSync(`${x.path}.backup-anchor`, `${x.path}.anchor`);
    const a = await agent({ statePath: x.path, secrets: x.secrets, identity: x.identity });
    expect(a.agent.devices()).toEqual([]);
    expect(a.agent.state.isRevoked(x.phone)).toBe(true);
  });
});

describe("frozen modules in a default installation", () => {
  const GONE = ["profile.list", "task.list", "task.get", "task.start", "task.cancel", "task.permission.list", "task.permission.respond", "session.list", "usage.summary", "command.list", "command.run"];
  const fresh = () => {
    const c = defaultConfig("p1s3-default", hub.url, HUB_NAME);
    c.projects = baseConfig(hub.url, ws).projects;
    // even a leftover entry from an older config does not wake the module
    c.connectors.push({ id: "claude", type: "claude-overview" });
    return c;
  };

  it("registers no task, session, profile or command method, loads no module and accepts no hooks", async () => {
    expect(defaultConfig("n", hub.url, HUB_NAME).modules).toEqual({ claudeActivity: false, commandExecution: false });
    expect(defaultConfig("n", hub.url, HUB_NAME).connectors.map((c) => c.type)).toEqual(["agent-status"]);
    const a = await agent({}, fresh());
    expect(a.agent.activity).toBeUndefined();
    for (const m of GONE) expect(a.agent.router.names(), m).not.toContain(m);
    expect(a.agent.connectors.list().map((c) => c.type)).toEqual(["agent-status"]);
    const app = await device(a, "admin");
    expect((await app.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).e?.code).toBe("method_not_found");
    expect((await app.call("command.run", { id: "hello" })).e?.code).toBe("method_not_found");
    const local = new LocalApi({ agent: a.agent, port: 0, controlToken: "control-token-for-tests", hookToken: "hook-token-for-tests" });
    const port = await local.start();
    cleanup.push(() => local.stop());
    const hook = await fetch(`http://127.0.0.1:${port}/hook`, { method: "POST", headers: { authorization: "Bearer hook-token-for-tests", "content-type": "application/json" }, body: "{}" });
    expect(hook.status).toBe(404);
  });

  it("when enabled, the module stays invisible to MCP and to grants", async () => {
    const a = await agent({}, baseConfig(hub.url, ws));
    expect(a.agent.router.names()).toEqual(expect.arrayContaining(GONE));
    const { record } = a.agent.mcpTokens.create({ name: "claude", role: "editor" });
    expect(() => a.agent.setGrant({ principal: record.id, source: "claude", level: "rows" }, "admin")).toThrow(/unknown source/);
    const verdict = a.agent.authorizeMcp(record, "action_request", JSON.stringify({ sourceId: "claude", actionId: "cancel" }));
    expect(verdict).toMatchObject({ ok: false, status: 404 });
  });
});
