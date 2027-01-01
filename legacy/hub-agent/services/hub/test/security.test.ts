import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  b64u, buildPairRequest, createPairingOffer, fromB64u, fromUtf8, generateIdentity, HubClient, newMessageId, open,
  parsePairingCode, publicOf, seal, SealedReplayGuard, utf8, verifyPairRequest, type Envelope,
} from "@nexus/protocol";
import { WebSocket } from "ws";
import { HubServer } from "../src/server.js";
import { SqliteStore } from "../src/store.js";
import { WAKE_PAYLOAD } from "../src/push.js";
import {
  connectDevice, establishSession, HUB_NAME, link, nowSec, openSealed, openSession, sealedEnvelope, sessionEnvelope,
  startHub, waitFor, type Fixture,
} from "./helpers.js";

let fx: Fixture;
beforeEach(async () => { fx = await startHub(); });
afterEach(async () => { await fx.stop(); });

describe("pairing through the hub", () => {
  async function pairingSetup() {
    const agent = await connectDevice(fx);
    const app = await connectDevice(fx);
    const offer = createPairingOffer({ agent: agent.identity, hub: "ws://127.0.0.1:1", name: "Laptop", now: nowSec() });
    await agent.client.pairOpen(offer.tokenHash, offer.offer.exp);
    const parsed = parsePairingCode(offer.code, nowSec());
    const req = buildPairRequest(app.identity, parsed, "Pixel", "android");
    const id = newMessageId();
    const ts = nowSec();
    const body = seal({ sender: app.identity, recipientId: agent.identity.id, recipientKpk: parsed.agent.kpk, messageId: id, ts, plaintext: utf8(JSON.stringify(req)) });
    const env: Envelope = { v: 1, id, from: app.identity.id, to: agent.identity.id, ts, mode: "sealed", body };
    return { agent, app, offer, env };
  }

  it("completes pairing end-to-end; the hub only ever holds the token hash", async () => {
    const { agent, app, offer, env } = await pairingSetup();
    await app.client.grantAdd(agent.identity.id);
    expect(await app.client.pairSend(offer.tokenHash, env)).toBe("delivered");
    const got = await waitFor(() => agent.inbox[0]);
    if (got.env.mode !== "sealed") throw new Error("expected sealed");
    const opened = open({ recipient: agent.identity, senderId: got.env.from, messageId: got.env.id, ts: got.env.ts, body: got.env.body });
    const v = verifyPairRequest(agent.identity, offer.token, JSON.parse(fromUtf8(opened.plaintext)), opened.senderKpk);
    expect(v.client.id).toBe(app.identity.id);
    await agent.client.grantAdd(app.identity.id); // agent accepts → link complete
    expect(await agent.client.send(sealedEnvelope(agent.identity, v.client, '{"t":"pair.accept"}'))).toBe("delivered");
    expect(openSealed(app.identity, publicOf(agent.identity), (await waitFor(() => app.inbox[0])).env)).toBe('{"t":"pair.accept"}');
    const all = JSON.stringify(fx.logs) + JSON.stringify(fx.store.listGrants(agent.identity.id));
    expect(all).not.toContain(b64u(offer.token));
  });

  it("a pairing token is single-use", async () => {
    const { app, offer, env } = await pairingSetup();
    await app.client.pairSend(offer.tokenHash, env);
    await expect(app.client.pairSend(offer.tokenHash, { ...env, id: newMessageId() })).rejects.toMatchObject({ code: "not_found" });
  });

  it("a pairing token cannot be redirected to a different device", async () => {
    const { app, offer, env } = await pairingSetup();
    const other = await connectDevice(fx);
    await expect(app.client.pairSend(offer.tokenHash, { ...env, to: other.identity.id })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("expired pairing offers are refused", async () => {
    const { app, offer, env } = await pairingSetup();
    fx.clock.offsetSec = 601;
    await expect(app.client.pairSend(offer.tokenHash, env)).rejects.toMatchObject({ code: "not_found" });
  });

  it("another device cannot hijack an open token hash", async () => {
    const { offer } = await pairingSetup();
    const thief = await connectDevice(fx);
    await expect(thief.client.pairOpen(offer.tokenHash, nowSec() + 60)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("limits the number of open pairing offers", async () => {
    const agent = await connectDevice(fx);
    for (let i = 0; i < 5; i++) await agent.client.pairOpen(b64u(new Uint8Array(32).fill(i)), nowSec() + 60);
    await expect(agent.client.pairOpen(b64u(new Uint8Array(32).fill(9)), nowSec() + 60)).rejects.toMatchObject({ code: "quota_exceeded" });
    await expect(agent.client.pairOpen(b64u(new Uint8Array(32).fill(8)), nowSec() + 3600)).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("revocation", () => {
  it("removing a grant stops routing immediately and purges queued messages between the pair", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    app.client.close();
    await waitFor(() => !fx.hub.isOnline(app.identity.id));
    await agent.client.send(sealedEnvelope(agent.identity, publicOf(app.identity), "pending alert"));
    expect(fx.store.mailboxUsage(app.identity.id).count).toBe(1);

    await agent.client.grantRemove(app.identity.id); // agent revokes the (e.g. lost) phone
    expect(fx.store.mailboxUsage(app.identity.id).count).toBe(0);
    const phone = await connectDevice(fx, app.identity);
    expect(phone.client.lastQueuedCount).toBe(0);
    await expect(phone.client.send(sealedEnvelope(phone.identity, publicOf(agent.identity), "start task"))).rejects.toMatchObject({ code: "forbidden" });
  });

  it("revocation also tears down an established live session path", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    const ch = await establishSession(app, agent);
    await agent.client.grantRemove(app.identity.id);
    await expect(app.client.send(sessionEnvelope(app.identity, agent.identity.id, ch.app, "still there?"))).rejects.toMatchObject({ code: "forbidden" });
    await waitFor(() => app.presence.find(([p, on]) => p === agent.identity.id && !on), 3000, "offline presence after revoke");
  });

  it("retiring a device (compromised key) deletes all its hub state and notifies peers", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    await app.client.pushRegister("fcm", "push-token-xyz");
    await agent.client.retire();
    expect(fx.store.listGrants(agent.identity.id)).toEqual([]);
    expect(fx.store.listGrants(app.identity.id)).toEqual([]);
    expect(fx.store.deviceExists(agent.identity.id)).toBe(false);
    await waitFor(() => app.presence.find(([p, on]) => p === agent.identity.id && !on), 3000, "presence offline");
  });
});

describe("malicious hub operator (direct database tampering)", () => {
  it("tampered stored ciphertext is detected by the recipient", async () => {
    const app = await connectDevice(fx);
    const agentId = generateIdentity();
    const agent0 = await connectDevice(fx, agentId);
    await link(app, agent0);
    agent0.client.close();
    await waitFor(() => !fx.hub.isOnline(agentId.id));
    await app.client.send(sealedEnvelope(app.identity, publicOf(agentId), "stop task 4"));
    // Operator flips a byte in the stored envelope.
    const item = fx.store.pending(agentId.id, 1)[0]!;
    const env = JSON.parse(item.envJson);
    const ct = fromB64u(env.body.ct);
    ct[0]! ^= 1;
    env.body.ct = b64u(ct);
    (fx.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): void } } }).db
      .prepare("UPDATE mailbox SET env = ? WHERE seq = ?").run(JSON.stringify(env), item.seq);
    const agent = await connectDevice(fx, agentId);
    const got = await waitFor(() => agent.inbox[0]);
    expect(() => openSealed(agentId, publicOf(app.identity), got.env)).toThrow(/decryption failed/);
  });

  it("an operator re-injecting an already-delivered message is caught by the recipient's replay guard", async () => {
    const app = await connectDevice(fx);
    const agentId = generateIdentity();
    const agent = await connectDevice(fx, agentId);
    await link(app, agent);
    const guard = new SealedReplayGuard();
    const accept = (env: Envelope) => {
      openSealed(agentId, publicOf(app.identity), env); // authentic
      return guard.check(env.from, env.id, env.ts, nowSec());
    };
    await app.client.send(sealedEnvelope(app.identity, publicOf(agentId), "delete branch"));
    const first = await waitFor(() => agent.inbox[0]);
    expect(accept(first.env)).toBe("ok");
    await waitFor(() => fx.store.mailboxUsage(agentId.id).count === 0);
    // Operator re-inserts the identical envelope with a fresh seq.
    fx.store.enqueue(agentId.id, app.identity.id, `${first.env.id}`, JSON.stringify(first.env), nowSec(), nowSec() + 100);
    agent.client.close();
    const again = await connectDevice(fx, agentId);
    const replayed = await waitFor(() => again.inbox[0]);
    expect(accept(replayed.env)).toBe("replay");
  });

  it("an operator replaying a live session frame is rejected by the channel", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    const ch = await establishSession(app, agent);
    const env = sessionEnvelope(app.identity, agent.identity.id, ch.app, "approve tool call");
    await app.client.send(env);
    const got = await waitFor(() => agent.inbox.find((r) => r.env.mode === "session"));
    expect(openSession(ch.agent, got.env)).toBe("approve tool call");
    expect(() => openSession(ch.agent, got.env)).toThrow(/replay/);
  });
});

describe("push notifications (content-free wake-ups)", () => {
  it("wakes an offline device with a fixed payload that carries no data, coalesced", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    await app.client.pushRegister("fcm", "token-abc");
    app.client.close();
    await waitFor(() => !fx.hub.isOnline(app.identity.id));
    await agent.client.send(sealedEnvelope(agent.identity, publicOf(app.identity), "Build failed in C:\\secret\\repo"));
    await agent.client.send(sealedEnvelope(agent.identity, publicOf(app.identity), "second alert"));
    await waitFor(() => fx.push.sent.length >= 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(fx.push.sent).toHaveLength(1); // coalesced
    expect(fx.push.sent[0]!.payload).toEqual(WAKE_PAYLOAD);
    const leaked = JSON.stringify(fx.push.sent);
    for (const needle of ["secret", "Build", "alert", agent.identity.id, app.identity.id]) expect(leaked).not.toContain(needle);
  });

  it("no wake-up after unregistering", async () => {
    const app = await connectDevice(fx);
    const agent = await connectDevice(fx);
    await link(app, agent);
    await app.client.pushRegister("apns", "t");
    await app.client.pushUnregister();
    app.client.close();
    await waitFor(() => !fx.hub.isOnline(app.identity.id));
    await agent.client.send(sealedEnvelope(agent.identity, publicOf(app.identity), "x"));
    await new Promise((r) => setTimeout(r, 50));
    expect(fx.push.sent).toHaveLength(0);
  });
});

describe("limits and abuse controls", () => {
  it("frames over 2 MiB are refused", async () => {
    const a = await connectDevice(fx);
    a.client.sendRaw("x".repeat(2 * 1024 * 1024 + 10));
    await waitFor(() => a.client.currentState === "closed", 3000, "oversize close");
  });

  it("mailbox quota stops a device from filling another's storage", async () => {
    const a = await connectDevice(fx);
    const b = await connectDevice(fx);
    await link(a, b);
    b.client.close();
    await waitFor(() => !fx.hub.isOnline(b.identity.id));
    for (let i = 0; i < 500; i++) fx.store.enqueue(b.identity.id, a.identity.id, `m${i}`, "{}", nowSec(), nowSec() + 100);
    await expect(a.client.send(sealedEnvelope(a.identity, publicOf(b.identity), "one too many"))).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("refuses to listen on a LAN address without TLS unless explicitly allowed", () => {
    const store = new SqliteStore();
    expect(() => new HubServer({ hubName: "h", host: "0.0.0.0", port: 0 }, { store })).toThrow(/without TLS/);
    expect(() => new HubServer({ hubName: "h", host: "0.0.0.0", port: 0, allowInsecureLan: true }, { store })).not.toThrow();
    store.close();
  });

  it("serves a minimal health endpoint that reveals no usage data", async () => {
    const res = await fetch(`http://127.0.0.1:${fx.port}/healthz`);
    expect(await res.json()).toEqual({ ok: true, v: 1 });
    expect((await fetch(`http://127.0.0.1:${fx.port}/`)).status).toBe(404);
  });
});

describe("TLS (wss://)", () => {
  let hasOpenssl = true;
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
  } catch {
    hasOpenssl = false;
  }

  it.skipIf(!hasOpenssl)("serves wss:// with a certificate and authenticates a client pinned to it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-tls-"));
    const cert = join(dir, "cert.pem");
    const key = join(dir, "key.pem");
    const cfg = join(dir, "san.cnf");
    writeFileSync(cfg, "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
      "-keyout", key, "-out", cert, "-config", cfg], { stdio: "ignore" });
    const tlsFx = await startHub({ config: { tls: { certFile: cert, keyFile: key } } });
    try {
      const { readFileSync } = await import("node:fs");
      const ca = readFileSync(cert);
      const client = new HubClient({
        url: `wss://127.0.0.1:${tlsFx.port}/v1`, hubName: HUB_NAME, identity: generateIdentity(), reconnect: false,
        createSocket: (url) => new WebSocket(url, { ca }) as never,
      });
      await client.connect();
      await client.ping();
      client.close();
      // A client that does not trust the certificate cannot connect.
      const untrusting = new HubClient({
        url: `wss://127.0.0.1:${tlsFx.port}/v1`, hubName: HUB_NAME, identity: generateIdentity(), reconnect: false,
        createSocket: (url) => new WebSocket(url) as never,
      });
      await expect(untrusting.connect()).rejects.toThrow();
    } finally {
      await tlsFx.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
