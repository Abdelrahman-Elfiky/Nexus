import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateIdentity, HubError, publicOf } from "@nexus/protocol";
import {
  connectDevice, envelope, establishSession, link, openSealed, openSession, sealedEnvelope, sessionEnvelope, startHub, waitFor,
  type Fixture,
} from "./helpers.js";

let fx: Fixture;
beforeEach(async () => { fx = await startHub(); });
afterEach(async () => { await fx.stop(); });

describe("encrypted routing", () => {
  it("routes an end-to-end session between linked devices; the hub only relays ciphertext", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    const ch = await establishSession(app, agent);
    const n = agent.inbox.length;
    expect(await app.client.send(sessionEnvelope(app.identity, agent.identity.id, ch.app, "list tasks in C:\\work\\secret-project"))).toBe("delivered");
    const got = await waitFor(() => agent.inbox[n]);
    expect(openSession(ch.agent, got.env)).toBe("list tasks in C:\\work\\secret-project");
    // reply direction
    const m = app.inbox.length;
    await agent.client.send(sessionEnvelope(agent.identity, app.identity.id, ch.agent, "3 tasks"));
    expect(openSession(ch.app, (await waitFor(() => app.inbox[m])).env)).toBe("3 tasks");
    // nothing sensitive in hub logs
    const logs = fx.logs.join("\n");
    expect(logs).not.toContain("secret-project");
    expect(logs).not.toContain(ch.app.sidB64);
  });

  it("refuses routing without a mutual grant (none, or one-sided)", async () => {
    const a = await connectDevice(fx);
    const b = await connectDevice(fx);
    await expect(a.client.send(sealedEnvelope(a.identity, publicOf(b.identity), "x"))).rejects.toMatchObject({ code: "forbidden" });
    await a.client.grantAdd(b.identity.id);
    await expect(a.client.send(sealedEnvelope(a.identity, publicOf(b.identity), "x"))).rejects.toMatchObject({ code: "forbidden" });
    await b.client.grantAdd(a.identity.id);
    expect(await a.client.send(sealedEnvelope(a.identity, publicOf(b.identity), "x"))).toBe("delivered");
  });

  it("refuses envelopes whose sender is not the authenticated device (spoofing)", async () => {
    const a = await connectDevice(fx);
    const b = await connectDevice(fx);
    const c = await connectDevice(fx);
    await link(b, c);
    await link(a, c);
    const spoof = sealedEnvelope(b.identity, publicOf(c.identity), "pretend to be b");
    await expect(a.client.send(spoof)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("rejects malformed envelopes but keeps the connection usable", async () => {
    const a = await connectDevice(fx);
    a.client.sendRaw(JSON.stringify({ t: "send", ref: "x1", env: { v: 1, id: "bad id!", from: a.identity.id } }));
    await waitFor(() => a.errors.find((e) => e instanceof HubError && e.code === "bad_request") ?? false, 3000, "bad_request");
    await a.client.ping();
  });
});

describe("multiple agents and multiple users (isolation)", () => {
  it("one app controls two agents; a second user can reach neither, and vice versa", async () => {
    // User A: one app, two agents (laptop + cloud server). User B: one app, one agent.
    const appA = await connectDevice(fx);
    const laptopA = await connectDevice(fx);
    const cloudA = await connectDevice(fx);
    const appB = await connectDevice(fx);
    const agentB = await connectDevice(fx);
    await link(appA, laptopA);
    await link(appA, cloudA);
    await link(appB, agentB);

    const s1 = await establishSession(appA, laptopA);
    const s2 = await establishSession(appA, cloudA);
    const sB = await establishSession(appB, agentB);
    await appA.client.send(sessionEnvelope(appA.identity, laptopA.identity.id, s1.app, "to laptop"));
    await appA.client.send(sessionEnvelope(appA.identity, cloudA.identity.id, s2.app, "to cloud"));
    await appB.client.send(sessionEnvelope(appB.identity, agentB.identity.id, sB.app, "to B agent"));
    expect(openSession(s1.agent, (await waitFor(() => laptopA.inbox.find((r) => r.env.mode === "session"))).env)).toBe("to laptop");
    expect(openSession(s2.agent, (await waitFor(() => cloudA.inbox.find((r) => r.env.mode === "session"))).env)).toBe("to cloud");
    expect(openSession(sB.agent, (await waitFor(() => agentB.inbox.find((r) => r.env.mode === "session"))).env)).toBe("to B agent");

    // Cross-user attempts fail at the hub…
    for (const [from, to] of [[appB, laptopA], [appB, cloudA], [appA, agentB], [agentB, appA]] as const) {
      await expect(from.client.send(sealedEnvelope(from.identity, publicOf(to.identity), "x"))).rejects.toMatchObject({ code: "forbidden" });
      await expect(from.client.send(envelope(from.identity, to.identity.id, "session", { sid: "AAAA", c: 0, ct: "AAAA" }))).rejects.toMatchObject({ code: "forbidden" });
    }
    // …including when the attacker grants itself one-sidedly.
    await appB.client.grantAdd(laptopA.identity.id);
    await expect(appB.client.send(sealedEnvelope(appB.identity, publicOf(laptopA.identity), "x"))).rejects.toMatchObject({ code: "forbidden" });

    // Grants are private per device: B sees only its own.
    expect(await appB.client.grantList()).toEqual([agentB.identity.id, laptopA.identity.id].sort());
    // And no cross-user traffic ever arrived.
    expect(laptopA.inbox.every((r) => r.env.from === appA.identity.id)).toBe(true);
    expect(agentB.inbox.every((r) => r.env.from === appB.identity.id)).toBe(true);
  });

  it("presence is only shown to mutually linked devices", async () => {
    const app = await connectDevice(fx);
    const stranger = await connectDevice(fx);
    const agentId = generateIdentity();
    const agent0 = await connectDevice(fx, agentId);
    await link(app, agent0);
    agent0.client.close();
    await waitFor(() => app.presence.find(([p, on]) => p === agentId.id && !on), 3000, "offline presence");
    await connectDevice(fx, agentId);
    await waitFor(() => app.presence.filter(([p, on]) => p === agentId.id && on).length >= 2, 3000, "online presence");
    expect(stranger.presence).toEqual([]);
  });
});

describe("offline delivery and reconnection", () => {
  it("queues sealed messages for an offline agent and delivers them on connect", async () => {
    const app = await connectDevice(fx);
    const agentId = generateIdentity();
    const agent0 = await connectDevice(fx, agentId);
    await link(app, agent0);
    agent0.client.close();
    await waitFor(() => !fx.hub.isOnline(agentId.id));

    expect(await app.client.send(sealedEnvelope(app.identity, publicOf(agentId), "queued 1"))).toBe("queued");
    expect(await app.client.send(sealedEnvelope(app.identity, publicOf(agentId), "queued 2"))).toBe("queued");
    // live-only modes are not stored
    expect(await app.client.send(envelope(app.identity, agentId.id, "session", { sid: "AAAA", c: 0, ct: "AAAA" }))).toBe("offline");

    const agent = await connectDevice(fx, agentId);
    expect(agent.client.lastQueuedCount).toBe(2);
    await waitFor(() => agent.inbox.length === 2);
    expect(agent.inbox.map((r) => openSealed(agentId, publicOf(app.identity), r.env))).toEqual(["queued 1", "queued 2"]);
    await waitFor(() => fx.store.mailboxUsage(agentId.id).count === 0, 3000, "acks processed");

    // reconnecting again does not redeliver acknowledged messages
    agent.client.close();
    const again = await connectDevice(fx, agentId);
    expect(again.client.lastQueuedCount).toBe(0);
  });

  it("unacknowledged messages (receiver crashed mid-processing) are redelivered", async () => {
    const app = await connectDevice(fx);
    const agentId = generateIdentity();
    const agent = await connectDevice(fx, agentId);
    await link(app, agent);
    agent.failNext.n = 1;
    expect(await app.client.send(sealedEnvelope(app.identity, publicOf(agentId), "important"))).toBe("delivered");
    await waitFor(() => agent.errors.length > 0);
    expect(fx.store.mailboxUsage(agentId.id).count).toBe(1);
    agent.client.close();
    const again = await connectDevice(fx, agentId);
    await waitFor(() => again.inbox.length === 1);
    expect(openSealed(agentId, publicOf(app.identity), again.inbox[0]!.env)).toBe("important");
  });

  it("the hub suppresses duplicate sealed envelopes (same sender + id)", async () => {
    const a = await connectDevice(fx);
    const b = await connectDevice(fx);
    await link(a, b);
    b.client.close();
    await waitFor(() => !fx.hub.isOnline(b.identity.id));
    const env = sealedEnvelope(a.identity, publicOf(b.identity), "once");
    expect(await a.client.send(env)).toBe("queued");
    expect(await a.client.send(env)).toBe("duplicate");
    expect(fx.store.mailboxUsage(b.identity.id).count).toBe(1);
  });

  it("a client reconnects automatically after the hub restarts, and the mailbox survives (file DB)", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "nexus-hub-"));
    const db = join(dir, "hub.sqlite");
    await fx.stop();
    fx = await startHub({ dbPath: db });
    const port = fx.port;
    const app = await connectDevice(fx);
    const agentId = generateIdentity();
    const agent0 = await connectDevice(fx, agentId);
    await link(app, agent0);
    agent0.client.close();
    await waitFor(() => !fx.hub.isOnline(agentId.id));
    expect(await app.client.send(sealedEnvelope(app.identity, publicOf(agentId), "survives restart"))).toBe("queued");

    const resilient = await connectDevice(fx, generateIdentity(), { reconnect: true });
    const oldFx = fx;
    await fx.kill();
    await waitFor(() => resilient.client.currentState === "connecting", 3000, "client notices outage");
    fx = await startHub({ dbPath: db, port });
    fx.clients.push(...oldFx.clients);
    await resilient.client.waitReady();
    expect(resilient.client.currentState).toBe("ready");

    const agent = await connectDevice(fx, agentId);
    await waitFor(() => agent.inbox.length === 1);
    expect(openSealed(agentId, publicOf(app.identity), agent.inbox[0]!.env)).toBe("survives restart");
    await fx.stop();
    rmSync(dir, { recursive: true, force: true });
    fx = await startHub();
  });

  it("expired mailbox items are swept after the TTL", async () => {
    const a = await connectDevice(fx);
    const b = await connectDevice(fx);
    await link(a, b);
    b.client.close();
    await waitFor(() => !fx.hub.isOnline(b.identity.id));
    await a.client.send(sealedEnvelope(a.identity, publicOf(b.identity), "stale"));
    fx.clock.offsetSec = 7 * 24 * 3600 + 1;
    fx.hub.sweep();
    expect(fx.store.mailboxUsage(b.identity.id).count).toBe(0);
  });
});
