import { generateIdentity, newMessageId, open, publicOf, seal, utf8, type Envelope } from "@nexus/protocol";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { QueryFn, SdkMessage, SdkOptions } from "../src/claude/sdk-runner.js";
import type { AgentConfig } from "../src/config.js";
import { baseConfig, HUB_NAME, makeWorkspace, MOCK_API_KEY, nowSec, pair, sleep, startAgent, startHub, TestApp, waitFor, type HubFixture, type TestAgent, type Workspace } from "./helpers.js";

let ws: Workspace;
let hub: HubFixture;
const cleanup: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  ws = makeWorkspace();
  hub = await startHub();
});
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});
afterAll(async () => {
  await hub.stop();
  ws.cleanup();
});

async function agentWith(cfg?: (c: AgentConfig) => void, extra: Parameters<typeof startAgent>[1] = {}, h = hub): Promise<TestAgent> {
  const c = baseConfig(h.url, ws, `agent-${Math.random().toString(36).slice(2, 6)}`);
  cfg?.(c);
  const a = await startAgent(c, extra);
  cleanup.push(() => a.stop());
  return a;
}
async function appFor(a: TestAgent, role: "viewer" | "operator" | "admin" = "operator", name = "Test phone", h = hub): Promise<TestApp> {
  const app = await new TestApp(h.url, name).connect();
  cleanup.push(() => app.close());
  await pair(a.agent, app, role);
  return app;
}
const taskDone = (app: TestApp, id: string, status = "completed") =>
  waitFor(() => app.eventsOf("task.status").find((e) => (e as { id: string; status: string }).id === id && (e as { status: string }).status === status), 5000, `task ${id} ${status}`);

describe("agent ↔ hub: authentication and connectivity", () => {
  it("authenticates with the real hub by its device key", async () => {
    const a = await agentWith();
    expect(a.agent.link.state).toBe("ready");
    expect(hub.hub.isOnline(a.agent.id)).toBe(true);
  });

  it("refuses a hub that presents another name (misconfiguration / wrong server)", async () => {
    const c = baseConfig(hub.url, ws);
    c.hub.name = "some-other-hub";
    const errors: string[] = [];
    const { Agent } = await import("../src/agent.js");
    const { MemorySecretStore } = await import("../src/secrets.js");
    const { memoryLogger } = await import("../src/log.js");
    const log = memoryLogger();
    const agent = new Agent({ config: c, identity: generateIdentity(), secrets: new MemorySecretStore(), statePath: null, auditPath: null, log, reconnect: false, elevatedCheck: () => false });
    await agent.start().catch((e: Error) => errors.push(e.message));
    expect(agent.link.state).not.toBe("ready");
    expect(hub.hub.isOnline(agent.id)).toBe(false);
    agent.link.stop();
  });
});

describe("pairing (real hub relay, real SAS)", () => {
  it("pairs a device, grants it at the hub, tells it its role, stores only public keys", async () => {
    const a = await agentWith();
    const app = await appFor(a, "operator");
    expect(a.agent.devices()).toHaveLength(1);
    expect(a.agent.devices()[0]).toMatchObject({ id: app.identity.id, role: "operator", platform: "android" });
    expect(hub.store.isMutual(a.agent.id, app.identity.id)).toBe(true);
    expect(app.eventsOf("pair.accepted")[0]).toMatchObject({ role: "operator", name: a.agent.config.name });
    expect(JSON.stringify(a.agent.state.data)).not.toContain(Buffer.from(app.identity.kxPriv).toString("base64"));
  });

  it("a pairing code is single use: a second device using the same code is not paired", async () => {
    const a = await agentWith();
    const offer = await a.agent.link.createOffer("admin", 120);
    const first = await new TestApp(hub.url, "first").connect();
    const second = await new TestApp(hub.url, "second").connect();
    cleanup.push(() => first.close(), () => second.close());
    await first.sendPairRequest(offer.code);
    await waitFor(() => a.agent.link.pendingPairings().length === 1, 3000, "first pending");
    await expect(second.sendPairRequest(offer.code)).rejects.toThrow(); // hub refuses a consumed token
    await sleep(200);
    expect(a.agent.link.pendingPairings().map((p) => p.name)).toEqual(["first"]);
  });

  it("rejecting on the SAS check pairs nobody and leaves no hub grant", async () => {
    const a = await agentWith();
    const app = await new TestApp(hub.url, "mitm").connect();
    cleanup.push(() => app.close());
    const offer = await a.agent.link.createOffer("operator", 120);
    await app.sendPairRequest(offer.code);
    const p = await waitFor(() => a.agent.link.pendingPairings()[0], 3000, "pending");
    await a.agent.link.confirmPairing(p.id, false);
    expect(a.agent.devices()).toHaveLength(0);
    expect(hub.store.hasGrant(a.agent.id, app.identity.id)).toBe(false);
    expect((await app.call("agent.info", {}, "sealed", 800).catch(() => "no-response"))).toBe("no-response");
  });

  it("a pairing request with a wrong proof (attacker without the token) is ignored", async () => {
    const a = await agentWith();
    const attacker = await new TestApp(hub.url, "attacker").connect();
    cleanup.push(() => attacker.close());
    const offer = await a.agent.link.createOffer("admin", 120);
    // Attacker saw the public offer fields but forges a request with a random token.
    const { parsePairingCode, buildPairRequest, tokenHash } = await import("@nexus/protocol");
    const parsed = parsePairingCode(offer.code, nowSec());
    const forged = { ...parsed, token: new Uint8Array(32).fill(7) };
        const req = buildPairRequest(attacker.identity, forged, "attacker", "android");
    const id = newMessageId();
    const ts = nowSec();
    const body = seal({ sender: attacker.identity, recipientId: parsed.agent.id, recipientKpk: parsed.agent.kpk, messageId: id, ts, plaintext: utf8(JSON.stringify(req)) });
    // Even delivered through a (legitimately consumed) token hash path, the proof check fails on the agent.
    await attacker.client.pairSend(tokenHash(parsed.token), { v: 1, id, from: attacker.identity.id, to: parsed.agent.id, ts, mode: "sealed", body });
    await sleep(300);
    expect(a.agent.link.pendingPairings()).toHaveLength(0);
    expect(a.agent.devices()).toHaveLength(0);
  });

  it("an expired offer cannot be used", async () => {
    let now = Date.now();
    const a = await agentWith(undefined, { nowMs: () => now });
    const offer = await a.agent.link.createOffer("operator", 30);
    const app = await new TestApp(hub.url, "late").connect();
    cleanup.push(() => app.close());
    now += 60_000;
    await app.sendPairRequest(offer.code).catch(() => undefined);
    await sleep(300);
    expect(a.agent.link.pendingPairings()).toHaveLength(0);
  });
});

describe("RPC over the encrypted session, authorization per request", () => {
  it("serves requests over a forward-secret live session", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    await app.handshake();
    const r = await app.call("agent.info");
    expect(r.r).toMatchObject({ id: a.agent.id, role: "operator", methods: expect.arrayContaining(["task.start", "device.revoke"]) });
    expect(app.rawEnvelopes.at(-1)!.mode).toBe("session");
    expect((await app.call("project.list")).r).toEqual([{ id: "proj-a", label: "Project A", excerpts: true }, { id: "proj-b", label: "Project B", excerpts: false }]);
  });

  // Changed in P1S: sealed messages are stored and forwarded by the hub, so they can no longer carry commands.
  it("does not serve requests sent as sealed messages", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    await expect(app.call("profile.list", {}, "sealed", 800)).rejects.toThrow(/no response/);
  });

  it("enforces roles on every method (viewer < operator < admin)", async () => {
    const a = await agentWith();
    const viewer = await appFor(a, "viewer", "viewer");
    const operator = await appFor(a, "operator", "operator");
    await viewer.handshake();
    await operator.handshake();
    expect((await viewer.call("task.list")).r).toEqual([]);
    expect((await viewer.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).e).toMatchObject({ code: "forbidden", message: "requires role operator" });
    expect((await viewer.call("device.list")).e?.code).toBe("forbidden");
    expect((await viewer.call("project.readExcerpt", { project: "proj-a", path: "README.md" })).e?.code).toBe("forbidden");
    expect((await operator.call("device.list")).e?.code).toBe("forbidden");
    expect((await operator.call("device.revoke", { id: viewer.identity.id })).e?.code).toBe("forbidden");
    expect((await operator.call("device.setRole", { id: operator.identity.id, role: "admin" })).e?.code).toBe("forbidden");
    expect(a.agent.state.device(operator.identity.id)!.role).toBe("operator");
    expect((await operator.call("no.such.method")).e?.code).toBe("method_not_found");
    expect(a.agent.audit.memory.filter((e) => e.outcome === "denied").length).toBeGreaterThanOrEqual(5);
  });

  it("role changes apply immediately to the next request", async () => {
    const a = await agentWith();
    const admin = await appFor(a, "admin", "admin");
    const other = await appFor(a, "viewer", "other");
    await admin.handshake();
    await other.handshake();
    expect((await other.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).e?.code).toBe("forbidden");
    expect((await admin.callConfirmed("device.setRole", { id: other.identity.id, role: "operator" }, (id) => a.agent.approvals.decide(id, true))).r).toMatchObject({ role: "operator" });
    expect((await other.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).r).toMatchObject({ status: expect.stringMatching(/queued|running/) });
  });

  it("validates parameters (never trusts the caller)", async () => {
    const a = await agentWith();
    const app = await appFor(a, "operator");
    await app.handshake();
    expect((await app.call("task.start", { profile: "mock", project: "proj-a", prompt: 42 })).e?.code).toBe("invalid");
    expect((await app.call("task.start", { profile: "nope", project: "proj-a", prompt: "x" })).e?.code).toBe("not_found");
    expect((await app.call("task.get", { id: { $ne: 1 } })).e?.code).toBe("invalid");
    expect((await app.call("project.listDir", { project: "proj-a", path: "../outside" })).e?.code).toBe("forbidden");
    expect((await app.call("project.listDir", { project: "proj-a", path: "escape" })).e?.code).toBe("forbidden");
    expect((await app.call("project.readExcerpt", { project: "proj-a", path: ".env" })).e?.code).toBe("forbidden");
    expect((await app.call("project.readExcerpt", { project: "proj-a", path: "C:\\Windows\\win.ini" })).e?.code).toBe("forbidden");
    expect((await app.call("project.readExcerpt", { project: "proj-b", path: "notes.txt" })).e?.code).toBe("forbidden");
    expect((await app.call("project.listDir", { project: "proj-a", path: "src" })).r).toEqual([{ name: "app.ts", type: "file", size: 20 }]);
    const ex = (await app.call("project.readExcerpt", { project: "proj-a", path: "README.md" })).r as { text: string };
    expect(ex.text).toContain("# Project A");
    expect(ex.text).not.toContain("THISISASECRETKEY");
  });
});

describe("tasks: lifecycle, concurrency, permissions", () => {
  it("runs a task and streams status events to authorized devices only", async () => {
    const a = await agentWith();
    const operator = await appFor(a, "operator", "op");
    const viewer = await appFor(a, "viewer", "vw");
    await operator.handshake();
    await viewer.handshake();
    const t = (await operator.call("task.start", { profile: "mock", project: "proj-a", prompt: "summarise the repo", title: "Summarise" })).r as { id: string };
    await taskDone(operator, t.id);
    await taskDone(viewer, t.id);
    const statuses = viewer.eventsOf("task.status").filter((e) => (e as { id: string }).id === t.id).map((e) => (e as { status: string }).status);
    expect(statuses[0]).toBe("queued");
    expect(statuses.at(-1)).toBe("completed");
    const final = (await viewer.call("task.get", { id: t.id })).r as Record<string, unknown>;
    expect(final).toMatchObject({ status: "completed", mock: true, title: "Summarise", turns: 2 });
    expect(final.prompt).toBeUndefined();
    expect(String(final.summary)).toContain("mock result");
  });

  it("runs many tasks concurrently within the limit and finishes all of them", async () => {
    const a = await agentWith((c) => { c.limits.maxConcurrentTasks = 3; c.profiles[0]!.mock = { steps: 3, stepMs: 60 }; });
    const app = await appFor(a);
    await app.handshake();
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(((await app.call("task.start", { profile: "mock", project: i % 2 ? "proj-a" : "proj-b", prompt: `job ${i}` })).r as { id: string }).id);
    let peak = 0;
    const timer = setInterval(() => { peak = Math.max(peak, a.agent.tasks.stats().running); }, 5);
    await Promise.all(ids.map((id) => taskDone(app, id)));
    clearInterval(timer);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
    expect(a.agent.tasks.stats()).toMatchObject({ running: 0, queued: 0 });
    expect(a.agent.tasks.list({ limit: 50 }).filter((t) => t.status === "completed")).toHaveLength(8);
  });

  it("cancels running and queued tasks", async () => {
    const a = await agentWith((c) => { c.limits.maxConcurrentTasks = 1; c.profiles[0]!.mock = { steps: 50, stepMs: 40 }; });
    const app = await appFor(a);
    await app.handshake();
    const t1 = (await app.call("task.start", { profile: "mock", project: "proj-a", prompt: "long" })).r as { id: string };
    const t2 = (await app.call("task.start", { profile: "mock", project: "proj-a", prompt: "queued" })).r as { id: string };
    await waitFor(() => a.agent.tasks.get(t1.id).status === "running", 3000, "running");
    expect(a.agent.tasks.get(t2.id).status).toBe("queued");
    await app.call("task.cancel", { id: t2.id });
    await app.call("task.cancel", { id: t1.id });
    await taskDone(app, t1.id, "cancelled");
    await taskDone(app, t2.id, "cancelled");
  });

  it("reports task errors as events", async () => {
    const a = await agentWith((c) => { c.profiles[0]!.mock = { steps: 1, stepMs: 5, fail: true }; });
    const app = await appFor(a);
    await app.handshake();
    const t = (await app.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).r as { id: string };
    const ev = (await taskDone(app, t.id, "failed")) as { error: string };
    expect(ev.error).toContain("scripted failure");
  });

  it("remote tool permission: operator approves, viewer cannot answer, silence denies", async () => {
    const a = await agentWith((c) => {
      c.profiles[0]!.mock = { steps: 2, stepMs: 10, tool: { name: "Bash", input: { command: "npm test\nsecret line" } } };
      c.profiles[0]!.permissionTimeoutSec = 1;
    });
    const op = await appFor(a, "operator", "op");
    const vw = await appFor(a, "viewer", "vw");
    const op2 = await appFor(a, "operator", "op2");
    await op.handshake();
    await vw.handshake();
    await op2.handshake();

    const t1 = (await op.call("task.start", { profile: "mock", project: "proj-a", prompt: "run tests" })).r as { id: string };
    const prm = (await waitFor(() => op.eventsOf("task.permission")[0], 3000, "permission event")) as { id: string; tool: string; summary: string };
    expect(prm.tool).toBe("Bash");
    expect(prm.summary).toBe("npm test"); // first line only
    expect(vw.eventsOf("task.permission")).toHaveLength(0); // viewers are not asked
    expect((await vw.call("task.permission.respond", { id: prm.id, allow: true })).e?.code).toBe("forbidden");
    expect((await op.call("task.permission.respond", { id: prm.id, allow: true })).e?.code).toBe("forbidden"); // it asked for the task
    expect((await op2.call("task.permission.respond", { id: prm.id, allow: true })).r).toEqual({ ok: true });
    await taskDone(op, t1.id);
    expect((await op2.call("task.permission.respond", { id: prm.id, allow: true })).e?.code).toBe("not_found"); // already answered

    op.events.length = 0;
    const t2 = (await op.call("task.start", { profile: "mock", project: "proj-a", prompt: "again" })).r as { id: string };
    const ev = (await taskDone(op, t2.id, "failed")) as { error: string };
    expect(ev.error).toContain("denied");
    expect(op.eventsOf("task.permission.resolved")).toContainEqual(expect.objectContaining({ allow: false, by: "timeout" }));
  });
});

describe("destructive actions need explicit approval", () => {
  it("command.run: unapproved → approval_required; confirmed once → runs; replay/other params/other device → refused", async () => {
    const a = await agentWith();
    const op = await appFor(a, "operator", "op");
    const op2 = await appFor(a, "operator", "op2");
    await op.handshake();
    await op2.handshake();
    expect((await op.call("command.list")).r).toContainEqual(expect.objectContaining({ id: "clean", destructive: true }));

    const life = { id: newMessageId(), iat: nowSec() };
    const first = await op.send("command.run", { id: "clean" }, life);
    expect(first.e).toMatchObject({ code: "approval_required", data: { approval: { mode: "paired", summary: expect.stringContaining("Delete build dir") } } });
    const apv = (first.e!.data!.approval as { id: string }).id;
    expect(a.agent.audit.memory.some((e) => e.action === "command.run" && e.outcome === "ok")).toBe(false);

    expect((await op.send("command.run", { id: "clean", confirm: "apv_made_up" }, life)).e?.code).toBe("approval_required"); // the recorded answer
    expect((await op2.send("command.run", { id: "clean", confirm: apv }, life)).e?.code).not.toBeUndefined(); // other device
    expect((await op.call("command.run", { id: "clean", confirm: apv })).e?.code).toBe("approval_invalid"); // another command
    expect((await op.send("command.run", { id: "clean", confirm: apv }, life)).e?.code).toBe("approval_pending"); // asking is not approving
    a.agent.approvals.decide(apv, true);
    const ok = await op.send("command.run", { id: "clean", confirm: apv }, life);
    expect(ok.r).toMatchObject({ command: "clean", exitCode: 0 });
    expect((await op.send("command.run", { id: "clean", confirm: apv }, life)).r).toEqual(ok.r); // the recorded result, not a second run
  });

  it("non-destructive commands run directly; output is redacted; the agent environment does not leak", async () => {
    process.env.NEXUS_TEST_SECRET = "agent-env-secret";
    try {
      const a = await agentWith();
      const op = await appFor(a);
      await op.handshake();
      const r = (await op.call("command.run", { id: "hello" })).r as { exitCode: number; tail: string };
      expect(r.exitCode).toBe(0);
      expect(r.tail).toContain("hello no-secret");
      expect(JSON.stringify(op.plaintexts)).not.toContain("LEAKEDINOUTPUT");
      expect(JSON.stringify(op.plaintexts)).not.toContain("agent-env-secret");
    } finally {
      delete process.env.NEXUS_TEST_SECRET;
    }
  });

  it("unknown commands and argument injection are refused; there is no remote shell method", async () => {
    const a = await agentWith();
    const op = await appFor(a, "admin");
    await op.handshake();
    expect((await op.call("command.run", { id: "powershell -Command Get-ChildItem C:\\" })).e?.code).toBe("not_found");
    expect((await op.call("command.run", { id: "hello", args: ["--evil"] })).e?.code).toBe("forbidden");
    expect((await op.call("command.run", { id: "echo", args: ["ok1", "a;b"] })).e?.code).toBe("forbidden");
    expect(a.agent.router.names().filter((n) => /shell|exec|eval|spawn|bash|terminal/i.test(n))).toEqual([]);
    expect((await op.call("shell.exec", { cmd: "whoami" })).e?.code).toBe("method_not_found");
  });

  it("agent.shutdown needs approval on the agent machine itself, not just on the phone", async () => {
    let shutdown = "";
    const a = await agentWith(undefined, { onShutdown: (r) => { shutdown = r; } });
    const admin = await appFor(a, "admin");
    await admin.handshake();
    const life = { id: newMessageId(), iat: nowSec() };
    const first = await admin.send("agent.shutdown", {}, life);
    expect(first.e).toMatchObject({ code: "approval_required", data: { approval: { mode: "local" } } });
    const id = (first.e!.data!.approval as { id: string }).id;
    expect((await admin.send("agent.shutdown", { confirm: id }, life)).e?.code).toBe("approval_pending");
    expect(shutdown).toBe("");
    a.agent.approvals.decide(id, true); // what `nexus-agent approve <id>` does on the machine
    expect((await admin.send("agent.shutdown", { confirm: id }, life)).r).toEqual({ shuttingDown: true });
    await waitFor(() => shutdown === "remote request", 2000, "shutdown");
  });
});
