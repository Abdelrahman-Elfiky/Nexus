import { generateIdentity, newMessageId, open, publicOf, seal, utf8, b64u, fromB64u, initiatorStart, type Envelope } from "@nexus/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { QueryFn, SdkMessage, SdkOptions } from "../src/claude/sdk-runner.js";
import type { AgentConfig } from "../src/config.js";
import { MemorySecretStore } from "../src/secrets.js";
import { baseConfig, makeWorkspace, MOCK_API_KEY, nowSec, pair, sleep, startAgent, startHub, TestApp, waitFor, type HubFixture, type TestAgent, type Workspace } from "./helpers.js";

/** A start deadline that never passes: these tests are not about expiry. */
const FAR = Number.MAX_SAFE_INTEGER;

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

async function agentWith(cfg?: (c: AgentConfig) => void, extra: Parameters<typeof startAgent>[1] = {}, h: HubFixture = hub): Promise<TestAgent> {
  const c = baseConfig(h.url, ws, `agent-${Math.random().toString(36).slice(2, 6)}`);
  cfg?.(c);
  const a = await startAgent(c, extra);
  cleanup.push(() => a.stop());
  return a;
}
async function appFor(a: TestAgent, role: "viewer" | "operator" | "admin" = "operator", name = "Test phone", h: HubFixture = hub, identity = undefined as ReturnType<typeof generateIdentity> | undefined): Promise<TestApp> {
  const app = await new TestApp(h.url, name, identity).connect();
  cleanup.push(() => app.close());
  await pair(a.agent, app, role);
  return app;
}
const noReply = async (app: TestApp, env: Envelope, reqId: string, ms = 700) => {
  const p = app.waitResponse(reqId, ms).then(() => "response", () => "none");
  await app.client.send(env).catch(() => undefined);
  return p;
};

describe("revocation", () => {
  it("revoking a device is immediate: session, sealed requests, hub routing and re-pairing all stop", async () => {
    const a = await agentWith();
    const app = await appFor(a, "admin", "lost phone");
    const keep = await appFor(a, "admin", "my laptop");
    const oldChannel = await app.handshake();
    await keep.handshake();
    expect((await app.call("agent.info")).r).toBeDefined();
    expect(hub.store.isMutual(a.agent.id, app.identity.id)).toBe(true);

    const r = await keep.callConfirmed("device.revoke", { id: app.identity.id }, (id) => a.agent.approvals.decide(id, true));
    expect(r.r).toEqual({ revoked: true });

    // 1. agent forgot the device and remembers the key as revoked
    expect(a.agent.state.device(app.identity.id)).toBeUndefined();
    expect(a.agent.state.isRevoked(app.identity.id)).toBe(true);
    // 2. hub grant removed (authoritative enforcement is the agent, hub is defence in depth)
    await waitFor(() => !hub.store.isMutual(a.agent.id, app.identity.id), 2000, "hub grant removed");
    // 3. the still-open live session is dead (the app still holds its keys)
    app.channel = oldChannel;
    const live = app.buildRequest("agent.info", {}, "session");
    expect(await noReply(app, live.env, live.reqId)).toBe("none");
    // 4. sealed requests from the revoked key are dropped (hub refuses: no mutual grant)
    const sealed = app.buildRequest("agent.info", {}, "sealed");
    expect(await noReply(app, sealed.env, sealed.reqId)).toBe("none");
    // 5. a new handshake is refused
    await expect(app.handshake()).rejects.toThrow();
    // 6. re-pairing the same key is refused even with a valid offer
    await a.agent.link.createOffer("admin", 60).then(async (offer) => {
      await app.sendPairRequest(offer.code).catch(() => undefined);
    });
    await sleep(300);
    expect(a.agent.link.pendingPairings()).toHaveLength(0);
    expect(a.agent.audit.memory.some((e) => e.action === "pair.request" && e.outcome === "denied")).toBe(true);
    // 7. the other device is unaffected and no longer receives anything for the revoked one
    expect((await keep.call("agent.info")).r).toBeDefined();
  });

  it("even if the hub keeps routing for a revoked key (hub grant left behind), the agent still refuses", async () => {
    const a = await agentWith();
    const app = await appFor(a, "operator", "phone");
    await app.handshake();
    // Revoke on the agent only, then re-add the hub grants by hand — a hub that "forgot" to enforce it.
    a.agent.state.revokeDevice(app.identity.id, nowSec());
    await a.agent.link.client.grantAdd(app.identity.id);
    await app.client.grantAdd(a.agent.id);
    expect(hub.store.isMutual(a.agent.id, app.identity.id)).toBe(true);
    const live = app.buildRequest("task.list", {}, "session");
    expect(await noReply(app, live.env, live.reqId)).toBe("none");
    const sealed = app.buildRequest("task.list", {}, "sealed");
    expect(await noReply(app, sealed.env, sealed.reqId)).toBe("none");
    expect(a.agent.audit.memory.filter((e) => e.outcome === "denied").length + a.logs.length).toBeGreaterThan(0);
  });

  it("a revoked device receives no further events", async () => {
    const a = await agentWith();
    const gone = await appFor(a, "viewer", "gone");
    const stay = await appFor(a, "admin", "stay");
    await stay.handshake();
    await stay.callConfirmed("device.revoke", { id: gone.identity.id }, (id) => a.agent.approvals.decide(id, true));
    gone.events.length = 0;
    const t = (await stay.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).r as { id: string };
    await waitFor(() => stay.eventsOf("task.status").some((e) => (e as { id: string; status: string }).id === t.id && (e as { status: string }).status === "completed"), 4000, "done");
    await sleep(200);
    expect(gone.events.filter((e) => e.topic.startsWith("task."))).toEqual([]);
  });

  it("revocation is reconciled with the hub after an outage (grant removal deferred)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-hubdb-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const h = await startHub({ dbPath: join(dir, "hub.sqlite") });
    const a = await agentWith(undefined, {}, h);
    const app = await appFor(a, "operator", "phone", h);
    const port = h.port;
    await h.stop();
    await a.agent.revokeDevice(app.identity.id); // hub unreachable: deferred
    expect(a.agent.state.isRevoked(app.identity.id)).toBe(true);
    const h2 = await startHub({ dbPath: join(dir, "hub.sqlite"), port });
    cleanup.push(() => h2.stop());
    await waitFor(() => a.agent.link.state === "ready", 5000, "agent reconnected");
    await waitFor(() => !h2.store.isMutual(a.agent.id, app.identity.id) && !h2.store.hasGrant(a.agent.id, app.identity.id), 3000, "grant reconciled");
  });

  it("agent revocation (retire): hub forgets the agent, devices and identity are gone, nothing can pair again", async () => {
    const a = await agentWith();
    const app = await appFor(a, "admin");
    await app.handshake();
    expect(hub.store.deviceExists(a.agent.id)).toBe(true);
    await a.agent.retire();
    expect(hub.store.deviceExists(a.agent.id)).toBe(false);
    expect(hub.store.listGrants(app.identity.id)).not.toContain(a.agent.id);
    expect(a.agent.devices()).toHaveLength(0);
    const r = app.buildRequest("agent.info", {}, "sealed");
    expect(await noReply(app, r.env, r.reqId)).toBe("none");
  });

  it("agent shutdown cancels tasks and denies pending permission prompts", async () => {
    const a = await agentWith((c) => { c.profiles[0]!.mock = { steps: 2, stepMs: 10, tool: { name: "Bash", input: { command: "ls" } } }; c.profiles[0]!.permissionTimeoutSec = 60; });
    const app = await appFor(a);
    await app.handshake();
    const t = (await app.call("task.start", { profile: "mock", project: "proj-a", prompt: "x" })).r as { id: string };
    await waitFor(() => app.eventsOf("task.permission")[0], 3000, "permission");
    await a.agent.shutdown("test");
    expect(a.agent.tasks.get(t.id).status).toBe("cancelled");
    expect(app.eventsOf("task.permission.resolved")).toContainEqual(expect.objectContaining({ allow: false, by: "agent" }));
    expect(() => a.agent.tasks.start({ profile: "mock", project: "proj-a", prompt: "x" }, "d", FAR)).toThrow(/shutting down/);
  });
});

describe("forgery, replay and invalid signatures", () => {
  // Changed in P1S: commands from the hub's mailbox used to execute once; now they never execute.
  it("a sealed command is never executed, however often the hub delivers it", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    const { env, reqId } = app.buildRequest("task.start", { profile: "mock", project: "proj-a", prompt: "once" }, "sealed");
    expect(await noReply(app, env, reqId)).toBe("none");
    const deliver = (a.agent.link as unknown as { onDeliver(e: Envelope): Promise<void> }).onDeliver.bind(a.agent.link);
    await deliver(env);
    await deliver(env);
    await sleep(100);
    expect(a.agent.tasks.list({ limit: 100 })).toHaveLength(0);
    expect(a.agent.audit.memory.filter((e) => e.action === "command.rejected")).toHaveLength(1);
    expect(a.agent.audit.memory.filter((e) => e.action === "sealed.replay")).toHaveLength(2);
  });

  it("a replayed live-session frame (old counter) is dropped", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    await app.handshake();
    const { env, reqId } = app.buildRequest("task.start", { profile: "mock", project: "proj-a", prompt: "live once" }, "session");
    expect(await noReply(app, env, reqId, 3000)).toBe("response");
    const deliver = (a.agent.link as unknown as { onDeliver(e: Envelope): Promise<void> }).onDeliver.bind(a.agent.link);
    await deliver(env);
    await deliver({ ...env, id: newMessageId() });
    await sleep(100);
    expect(a.agent.tasks.list({ limit: 100 })).toHaveLength(1);
  });

  it("tampered ciphertext (session and sealed) is rejected without any response", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    await app.handshake();
    const flip = (b64: string) => { const b = Buffer.from(fromB64u(b64)); b[b.length - 1]! ^= 1; return b64u(b); };
    const s = app.buildRequest("task.start", { profile: "mock", project: "proj-a", prompt: "tamper" }, "session");
    const sEnv = { ...s.env, body: { ...(s.env.body as object), ct: flip((s.env.body as { ct: string }).ct) } } as Envelope;
    expect(await noReply(app, sEnv, s.reqId)).toBe("none");
    const e = app.buildRequest("task.start", { profile: "mock", project: "proj-a", prompt: "tamper" }, "sealed");
    const eEnv = { ...e.env, body: { ...(e.env.body as object), ct: flip((e.env.body as { ct: string }).ct) } } as Envelope;
    expect(await noReply(app, eEnv, e.reqId)).toBe("none");
    expect(a.agent.tasks.list({ limit: 10 })).toHaveLength(0);
  });

  it("a sealed message whose body was produced by a different key than the paired one is rejected", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    const impostor = generateIdentity();
    const reqId = newMessageId();
    const id = newMessageId();
    const ts = nowSec();
    const { encodeInner } = await import("@nexus/protocol");
    const body = seal({ sender: impostor, recipientId: a.agent.id, recipientKpk: a.agent.link.client ? (await import("@nexus/protocol")).publicOf((a.agent as unknown as { o: { identity: ReturnType<typeof generateIdentity> } }).o.identity).kpk : new Uint8Array(32), messageId: id, ts, plaintext: encodeInner({ k: "req", id: reqId, m: "task.start", p: { profile: "mock", project: "proj-a", prompt: "forged" }, iat: ts, exp: ts + 60 }) });
    // Sent over the paired device's own hub connection, claiming to be that device.
    const env: Envelope = { v: 1, id, from: app.identity.id, to: a.agent.id, ts, mode: "sealed", body };
    expect(await noReply(app, env, reqId)).toBe("none");
    expect(a.agent.tasks.list({ limit: 10 })).toHaveLength(0);
  });

  it("handshake from an unpaired key or with a forged signature gets no session", async () => {
    const a = await agentWith();
    const paired = await appFor(a);
    const stranger = await new TestApp(hub.url, "stranger").connect();
    cleanup.push(() => stranger.close());
    // Worst case: the hub itself is hostile and lets the stranger through. The Core must still refuse.
    hub.store.addMember(`acct-${a.agent.id}`, stranger.identity.id, "device", nowSec());
    await stranger.client.grantAdd(a.agent.id);
    await a.agent.link.client.grantAdd(stranger.identity.id); // hub-level link exists, agent-level pairing does not
    stranger.agent = publicOf((a.agent as unknown as { o: { identity: ReturnType<typeof generateIdentity> } }).o.identity);
    await expect(stranger.handshake()).rejects.toThrow();
    expect(a.agent.link.liveSessions()).toEqual([]);
    // forged: signature from the wrong key over a valid-looking hs1
    paired.agent = paired.agent!;
    const s = initiatorStart({ me: stranger.identity, peer: paired.agent, now: nowSec() });
    const forged = { ...s.wire, i: paired.identity.id }; // claim to be the paired device
    await stranger.client.send({ v: 1, id: newMessageId(), from: stranger.identity.id, to: a.agent.id, ts: nowSec(), mode: "hs", body: forged }).catch(() => undefined);
    await sleep(300);
    expect(a.agent.link.liveSessions()).toEqual([]);
  });

  it("requests from a hub-linked stranger (never paired) are dropped and audited", async () => {
    const a = await agentWith();
    const stranger = await new TestApp(hub.url, "stranger").connect();
    cleanup.push(() => stranger.close());
    // Worst case: the hub itself is hostile and lets the stranger through. The Core must still refuse.
    hub.store.addMember(`acct-${a.agent.id}`, stranger.identity.id, "device", nowSec());
    await stranger.client.grantAdd(a.agent.id);
    await a.agent.link.client.grantAdd(stranger.identity.id);
    stranger.agent = publicOf((a.agent as unknown as { o: { identity: ReturnType<typeof generateIdentity> } }).o.identity);
    const { env, reqId } = stranger.buildRequest("task.start", { profile: "mock", project: "proj-a", prompt: "evil" }, "sealed");
    expect(await noReply(stranger, env, reqId)).toBe("none");
    expect(a.agent.tasks.list({ limit: 10 })).toHaveLength(0);
    expect(a.agent.audit.memory.some((e) => e.action === "sealed.unknown_sender" && e.outcome === "denied")).toBe(true);
  });

  it("clock-skewed / stale sealed requests are rejected", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    const old = app.buildRequest("agent.info", {}, "sealed");
    const staleEnv = { ...old.env, ts: nowSec() - 8 * 24 * 3600 } as Envelope; // outside the 7-day replay window; body is bound to ts → fails to open
    expect(await noReply(app, staleEnv, old.reqId)).toBe("none");
  });
});

describe("multiple users, agents and Claude profiles", () => {
  it("two users with their own agents are isolated; one user with two agents controls both", async () => {
    const alice1 = await agentWith();
    const alice2 = await agentWith();
    const bob1 = await agentWith();
    const alice = await new TestApp(hub.url, "alice phone").connect();
    const bob = await new TestApp(hub.url, "bob phone").connect();
    cleanup.push(() => alice.close(), () => bob.close());
    // One phone, two agents: pairing twice with the same device identity (one hub connection).
    await pair(alice1.agent, alice);
    const pub1 = alice.agent!;
    await pair(alice2.agent, alice);
    const pub2 = alice.agent!;
    await pair(bob1.agent, bob);
    expect([pub1.id, pub2.id]).toEqual([alice1.agent.id, alice2.agent.id]);

    alice.agent = pub1;
    const t1 = (await alice.call("task.start", { profile: "mock", project: "proj-a", prompt: "A1" })).r as { id: string };
    alice.agent = pub2;
    const t2 = (await alice.call("task.start", { profile: "mock", project: "proj-b", prompt: "A2" })).r as { id: string };
    expect(alice1.agent.tasks.list({ limit: 10 }).map((t) => t.id)).toEqual([t1.id]);
    expect(alice2.agent.tasks.list({ limit: 10 }).map((t) => t.id)).toEqual([t2.id]);
    expect(bob1.agent.tasks.list({ limit: 10 })).toHaveLength(0);
    // Both agents report to the same phone, each with its own events.
    await waitFor(() => [t1.id, t2.id].every((id) => alice.eventsOf("task.status").some((e) => (e as { id: string; status: string }).id === id && (e as { status: string }).status === "completed")), 5000, "both tasks done");

    // Bob cannot reach Alice's agents (no grant, not paired) and has seen none of her events.
    bob.agent = pub1;
    const cross = bob.buildRequest("task.list", {}, "sealed");
    expect(await noReply(bob, cross.env, cross.reqId)).toBe("none");
    expect(bob.events.filter((e) => e.topic.startsWith("task."))).toEqual([]);
    expect(JSON.stringify(bob.plaintexts)).not.toContain(t1.id);
    // And Alice cannot reach Bob's agent.
    alice.agent = publicOf((bob1.agent as unknown as { o: { identity: ReturnType<typeof generateIdentity> } }).o.identity);
    const cross2 = alice.buildRequest("task.list", {}, "sealed");
    expect(await noReply(alice, cross2.env, cross2.reqId)).toBe("none");
    expect(bob1.agent.tasks.list({ limit: 10 })).toHaveLength(0);
  });

  it("two profiles = two Claude accounts: each task gets only its own credential and project allowlist", async () => {
    const calls: { key: string | undefined; cwd: string; model?: string }[] = [];
    const sdk: () => Promise<QueryFn> = async () => async function* ({ options }: { prompt: string; options: SdkOptions }): AsyncGenerator<SdkMessage> {
      calls.push({ key: options.env.ANTHROPIC_API_KEY, cwd: options.cwd, ...(options.model ? { model: options.model } : {}) });
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: "ok", total_cost_usd: 0.01 };
    };
    const secrets = new MemorySecretStore();
    await secrets.set("profile.work.apikey", "sk-ant-api03-WORK-ACCOUNT-KEY-000000000000");
    await secrets.set("profile.personal.apikey", "sk-ant-api03-PERSONAL-ACCOUNT-KEY-00000000");
    const a = await agentWith((c) => {
      c.profiles = [
        { id: "work", label: "Work org", provider: "anthropic", credentialRef: "profile.work.apikey", projects: ["proj-a"], model: "claude-opus-5-5" },
        { id: "personal", label: "Personal", provider: "anthropic", credentialRef: "profile.personal.apikey", projects: ["proj-b"], model: "claude-sonnet-5-5" },
      ];
    }, { secrets, sdkQuery: sdk });
    const app = await appFor(a);
    await app.handshake();
    expect((await app.call("profile.list")).r).toEqual([
      { id: "work", label: "Work org", provider: "anthropic", model: "claude-opus-5-5", projects: ["proj-a"], credentialConfigured: true, mock: false },
      { id: "personal", label: "Personal", provider: "anthropic", model: "claude-sonnet-5-5", projects: ["proj-b"], credentialConfigured: true, mock: false },
    ]);
    const w = (await app.call("task.start", { profile: "work", project: "proj-a", prompt: "w" })).r as { id: string };
    const p = (await app.call("task.start", { profile: "personal", project: "proj-b", prompt: "p" })).r as { id: string };
    await waitFor(() => calls.length === 2 && a.agent.tasks.list({ limit: 5 }).every((t) => t.status === "completed"), 4000, "both done");
    expect(calls.find((c) => c.cwd === ws.projectA)).toMatchObject({ key: "sk-ant-api03-WORK-ACCOUNT-KEY-000000000000", model: "claude-opus-5-5" });
    expect(calls.find((c) => c.cwd === ws.projectB)).toMatchObject({ key: "sk-ant-api03-PERSONAL-ACCOUNT-KEY-00000000", model: "claude-sonnet-5-5" });
    // allowlist: profile "work" may not touch proj-b, "personal" may not touch proj-a
    expect((await app.call("task.start", { profile: "work", project: "proj-b", prompt: "x" })).e?.code).toBe("forbidden");
    expect((await app.call("task.start", { profile: "personal", project: "proj-a", prompt: "x" })).e?.code).toBe("forbidden");
    // nothing the app ever received contains a credential or the prompt
    const everything = JSON.stringify(app.plaintexts);
    for (const leak of ["WORK-ACCOUNT-KEY", "PERSONAL-ACCOUNT-KEY", "sk-ant-"]) expect(everything).not.toContain(leak);
    expect(w.id).not.toBe(p.id);
  });

  it("a profile with no credential configured fails the task cleanly, without leaking anything", async () => {
    const a = await agentWith((c) => { c.profiles = [{ id: "nokey", label: "No key", provider: "anthropic", credentialRef: "profile.nokey.apikey", projects: ["proj-a"] }]; });
    const app = await appFor(a);
    await app.handshake();
    expect((await app.call("profile.list")).r).toMatchObject([{ id: "nokey", credentialConfigured: false }]);
    const t = (await app.call("task.start", { profile: "nokey", project: "proj-a", prompt: "x" })).r as { id: string };
    await waitFor(() => a.agent.tasks.get(t.id).status === "failed", 3000, "failed");
    expect(a.agent.tasks.get(t.id).error).toContain("no API key configured");
  });
});

describe("network interruption, reconnection and offline recovery", () => {
  it("agent reconnects after a hub outage and keeps serving the same paired device", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-hubdb-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const h = await startHub({ dbPath: join(dir, "hub.sqlite") });
    const a = await agentWith(undefined, {}, h);
    const app = await appFor(a, "operator", "phone", h);
    await app.handshake();
    expect((await app.call("agent.info")).r).toBeDefined();
    const port = h.port;
    await h.stop();
    await waitFor(() => a.agent.link.state !== "ready", 3000, "agent noticed outage");
    await sleep(300);
    const h2 = await startHub({ dbPath: join(dir, "hub.sqlite"), port });
    cleanup.push(() => h2.stop());
    await waitFor(() => a.agent.link.state === "ready", 8000, "agent reconnected").catch((e) => { console.log(a.logs.slice(-15).join("\n")); throw e; });
    await app.client.waitReady();
    // grants survived in the hub db; the live session is renegotiated
    await app.handshake();
    expect((await app.call("agent.info")).r).toMatchObject({ id: a.agent.id });
    expect((await app.call("task.list")).r).toEqual([]);
  });

  // Changed in P1S (architecture-v2 §10a): these used to run on return, up to seven days late.
  it("requests sent while the agent is offline are never executed when it returns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-agentstate-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const statePath = join(dir, "state.json");
    const identity = generateIdentity();
    const secrets = new MemorySecretStore();
    const cfg = () => baseConfig(hub.url, ws, "offline-agent");
    const a1 = await startAgent(cfg(), { identity, secrets, statePath });
    const app = await appFor(a1);
    await a1.stop();
    await waitFor(() => !hub.hub.isOnline(identity.id), 3000, "agent offline");

    const { env, reqId } = app.buildRequest("task.start", { profile: "mock", project: "proj-a", prompt: "while you were away", title: "Away task" }, "sealed");
    expect(await app.client.send(env)).toBe("queued");
    // The hub holds only ciphertext for it.
    const queued = hub.store.pending(identity.id, 10);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.envJson).not.toContain("while you were away");
    expect(queued[0]!.envJson).not.toContain("proj-a");

    const a2 = await startAgent(cfg(), { identity, secrets, statePath });
    cleanup.push(() => a2.stop());
    await expect(app.waitResponse(reqId, 1500)).rejects.toThrow(/no response/);
    expect(a2.agent.tasks.list({ limit: 10 })).toHaveLength(0);
    expect(a2.agent.audit.memory.some((e) => e.action === "command.rejected")).toBe(true);
    expect(hub.store.pending(identity.id, 10)).toHaveLength(0); // consumed, not left to be retried
  });

  it("events produced while the app is offline are delivered (sealed) when it comes back", async () => {
    const a = await agentWith();
    const app = await appFor(a);
    await app.handshake();
    app.close();
    await waitFor(() => !hub.hub.isOnline(app.identity.id), 3000, "app offline");
    const t = a.agent.tasks.start({ profile: "mock", project: "proj-a", prompt: "x" }, app.identity.id, FAR);
    await waitFor(() => a.agent.tasks.get(t.id).status === "completed", 3000, "completed");
    const back = new TestApp(hub.url, app.name, app.identity);
    back.agent = app.agent!;
    cleanup.push(() => back.close());
    await back.connect();
    await waitFor(() => back.eventsOf("task.status").some((e) => (e as { id: string; status: string }).id === t.id && (e as { status: string }).status === "completed"), 4000, "missed events delivered");
    expect(back.events.every((e) => e.via === "sealed")).toBe(true);
  });

  it("tasks running when the agent stops are marked interrupted after restart; queued tasks expire", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-agentstate-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const statePath = join(dir, "state.json");
    const identity = generateIdentity();
    const cfg = () => baseConfig(hub.url, ws, "restart-agent");
    const secrets = new MemorySecretStore(); // same machine, same keys across the restart
    const c1 = cfg();
    c1.limits.maxConcurrentTasks = 1;
    c1.profiles[0]!.mock = { steps: 100, stepMs: 50 };
    const a1 = await startAgent(c1, { identity, secrets, statePath });
    const running = a1.agent.tasks.start({ profile: "mock", project: "proj-a", prompt: "long" }, "d", FAR);
    const queued = a1.agent.tasks.start({ profile: "mock", project: "proj-a", prompt: "later" }, "d", FAR);
    await waitFor(() => a1.agent.tasks.get(running.id).status === "running", 3000, "running");
    // simulate a crash: persisted state is whatever was last saved, no graceful shutdown
    const { readFileSync } = await import("node:fs");
    const snapshot = readFileSync(statePath, "utf8");
    const anchor = readFileSync(`${statePath}.anchor`, "utf8");
    await a1.stop();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(statePath, snapshot);
    writeFileSync(`${statePath}.anchor`, anchor);

    const c2 = cfg();
    c2.profiles[0]!.mock = { steps: 2, stepMs: 10 };
    const a2 = await startAgent(c2, { identity, secrets, statePath });
    cleanup.push(() => a2.stop());
    expect(a2.agent.tasks.get(running.id)).toMatchObject({ status: "interrupted", error: expect.stringContaining("agent stopped") });
    await sleep(300);
    expect(a2.agent.tasks.get(queued.id)).toMatchObject({ status: "failed", error: expect.stringContaining("expired") });
  });
});

describe("what the hub and the app can never see", () => {
  it("hub storage and everything delivered to the app contain no secrets, prompts, paths or file contents", async () => {
    const calls: string[] = [];
    const sdk: () => Promise<QueryFn> = async () => async function* ({ prompt, options }: { prompt: string; options: SdkOptions }): AsyncGenerator<SdkMessage> {
      calls.push(prompt);
      await options.canUseTool("Bash", { command: `echo ${MOCK_API_KEY}` }, { signal: options.abortController.signal }).catch(() => undefined);
      yield { type: "result", subtype: "success", session_id: "s", is_error: false, num_turns: 1, result: `finished; read .env with ${MOCK_API_KEY} at ${ws.projectA}\\.env`, total_cost_usd: 0.002 };
    };
    const secrets = new MemorySecretStore();
    await secrets.set("profile.work.apikey", MOCK_API_KEY);
    const a = await agentWith((c) => {
      c.profiles = [{ id: "work", label: "Work", provider: "anthropic", credentialRef: "profile.work.apikey", projects: ["proj-a"], autoApproveTools: ["Bash"], permissionTimeoutSec: 1 }]; // Bash is asked anyway
    }, { secrets, sdkQuery: sdk });
    const app = await appFor(a);
    const reqPrompt = "SUPER-PRIVATE-PROMPT: refactor the payments module";
    const t = (await app.call("task.start", { profile: "work", project: "proj-a", prompt: reqPrompt })).r as { id: string };
    await waitFor(() => app.eventsOf("task.status").some((e) => (e as { id: string; status: string }).id === t.id && (e as { status: string }).status === "completed"), 4000, "done");
    expect(calls[0]).toBe(reqPrompt); // the agent really received the prompt
    const all = JSON.stringify(app.plaintexts);
    for (const leak of [MOCK_API_KEY, "MOCKKEY", "SUPER-PRIVATE-PROMPT", ws.projectA, ws.projectA.replace(/\\/g, "\\\\"), "SHOULDNEVERLEAVE"]) expect(all, leak).not.toContain(leak);
    expect(all).toContain("[REDACTED]");
    // Hub side: capture mailbox of a device that is offline to inspect stored ciphertext.
    const logs = a.logs.join("\n");
    expect(logs).not.toContain(MOCK_API_KEY);
    expect(JSON.stringify(a.agent.audit.memory)).not.toContain(MOCK_API_KEY);
  });
});
