/**
 * Security verification of the "untrusted relay" property (PROJECT_PLAN §3, Phase 2 precondition).
 * The relay is modelled as an active attacker that sees and controls every envelope between an app
 * and an agent: it can read, modify, drop, reorder, replay, reflect, redirect and inject messages,
 * and it has its own valid identity. None of that may yield plaintext or an accepted forged message.
 */
import { describe, expect, it } from "vitest";
import {
  b64u, createRotation, decodeInner, encodeInner, fromB64u, fromUtf8, generateIdentity, identityFromSeeds,
  initiatorFinish, initiatorStart, open, paddedLength, ProtocolError, publicOf, responderRespond, seal,
  SealedReplayGuard, utf8, verifyRotation, type DataFrame, type Identity, type SecureChannel,
} from "../src/index.js";

const NOW = 1_765_800_000;

function pairUp(app: Identity, agent: Identity, now = NOW) {
  const nonces = new Set<string>();
  const s = initiatorStart({ me: app, peer: publicOf(agent), now });
  const r = responderRespond({
    me: agent, lookupPeer: (id) => (id === app.id ? publicOf(app) : undefined), wire: s.wire, now,
    checkNonce: (i, n) => (nonces.has(i + n) ? false : (nonces.add(i + n), true)),
  });
  return { app: initiatorFinish(s.state, r.wire, now), agent: r.channel, hs1: s.wire, nonces };
}

function flipBit(ct: string, byte = 0): string {
  const b = fromB64u(ct);
  b[byte]! ^= 0x01;
  return b64u(b);
}

const expectReject = (fn: () => unknown) => expect(fn).toThrow(ProtocolError);

describe("malicious relay: confidentiality and metadata", () => {
  it("relay-visible data contains no names, paths or payload content", () => {
    const app = generateIdentity();
    const agent = generateIdentity();
    const ch = pairUp(app, agent);
    const secretish = { title: "Payroll dashboard", path: "C:\\Users\\alice\\projects\\acme-secret", apiKey: "sk-ant-api03-XXXX" };
    const frame = ch.agent.encrypt(encodeInner({ k: "evt", topic: "dashboard.updated", d: secretish }));
    const sealed = seal({ sender: agent, recipientId: app.id, recipientKpk: app.kpk, messageId: "m1", ts: NOW, plaintext: utf8(JSON.stringify(secretish)) });
    const wire = JSON.stringify({ frame, sealed });
    for (const needle of ["Payroll", "acme-secret", "alice", "sk-ant", "dashboard.updated"]) {
      expect(wire).not.toContain(needle);
    }
  });

  it("padding hides exact message sizes (same bucket ⇒ same ciphertext length)", () => {
    const app = generateIdentity();
    const agent = generateIdentity();
    const ch = pairUp(app, agent);
    const small = ch.agent.encrypt(encodeInner({ k: "evt", topic: "a", d: { x: 1 } }));
    const bigger = ch.agent.encrypt(encodeInner({ k: "evt", topic: "a", d: { x: "y".repeat(150) } }));
    expect(fromB64u(small.ct).length).toBe(fromB64u(bigger.ct).length);
    expect(decodeInner(ch.app.decrypt(small))).toMatchObject({ topic: "a" });
    expect([paddedLength(1), paddedLength(257), paddedLength(70_000)]).toEqual([256, 512, 131_072]);
  });
});

describe("malicious relay: integrity (modification)", () => {
  it("any bit flip in a session frame is rejected", () => {
    const ch = pairUp(generateIdentity(), generateIdentity());
    const f = ch.app.encrypt(utf8("cancel task 7"));
    for (const byte of [0, 5, fromB64u(f.ct).length - 1]) expectReject(() => ch.agent.decrypt({ c: f.c, ct: flipBit(f.ct, byte) }));
    expect(fromUtf8(ch.agent.decrypt(f))).toBe("cancel task 7"); // original still accepted
  });

  it("changing the counter of a valid frame is rejected", () => {
    const ch = pairUp(generateIdentity(), generateIdentity());
    const f = ch.app.encrypt(utf8("x"));
    expectReject(() => ch.agent.decrypt({ c: f.c + 1, ct: f.ct }));
  });

  it("sealed: modifying ciphertext, sender, id, timestamp or ephemeral key is rejected", () => {
    const a = generateIdentity();
    const b = generateIdentity();
    const body = seal({ sender: a, recipientId: b.id, recipientKpk: b.kpk, messageId: "m1", ts: NOW, plaintext: utf8("alert") });
    const base = { recipient: b, senderId: a.id, messageId: "m1", ts: NOW, expectedSenderKpk: a.kpk };
    expectReject(() => open({ ...base, body: { ...body, ct: flipBit(body.ct) } }));
    expectReject(() => open({ ...base, body: { ...body, eph: b64u(generateIdentity().kpk) } }));
    expectReject(() => open({ ...base, messageId: "m2", body }));
    expectReject(() => open({ ...base, ts: NOW - 1, body }));
    expectReject(() => open({ ...base, senderId: generateIdentity().id, body }));
  });
});

describe("malicious relay: forgery (relay has its own valid keys)", () => {
  const app = generateIdentity();
  const agent = generateIdentity();
  const relay = generateIdentity();
  const lookup = (id: string) => (id === app.id ? publicOf(app) : undefined);

  it("cannot start a session impersonating the app", () => {
    const s = initiatorStart({ me: { ...relay, id: app.id }, peer: publicOf(agent), now: NOW });
    expect(() => responderRespond({ me: agent, lookupPeer: lookup, wire: s.wire, now: NOW })).toThrow(/signature/);
  });

  it("cannot answer a handshake impersonating the agent (MITM)", () => {
    const s = initiatorStart({ me: app, peer: publicOf(agent), now: NOW });
    const fake = responderRespond({ me: { ...relay, id: agent.id }, lookupPeer: lookup, wire: s.wire, now: NOW });
    expect(() => initiatorFinish(s.state, fake.wire, NOW)).toThrow(/signature/);
  });

  it("cannot splice its own ephemeral key into an honest handshake", () => {
    const s = initiatorStart({ me: app, peer: publicOf(agent), now: NOW });
    const r = responderRespond({ me: agent, lookupPeer: lookup, wire: s.wire, now: NOW });
    const swapped = { ...r.wire, e: b64u(generateIdentity().kpk) };
    expect(() => initiatorFinish(s.state, swapped, NOW)).toThrow(/signature/);
    const swapped1 = { ...s.wire, e: b64u(generateIdentity().kpk) };
    expect(() => responderRespond({ me: agent, lookupPeer: lookup, wire: swapped1, now: NOW })).toThrow(/signature/);
  });

  it("cannot inject session frames without the session keys", () => {
    const ch = pairUp(app, agent);
    const injected: DataFrame = { c: 0, ct: b64u(new Uint8Array(48)) };
    expectReject(() => ch.agent.decrypt(injected));
  });

  it("cannot forge a sealed message from the agent", () => {
    // (a) honest about its own key → recipient sees a key mismatch
    const body = seal({ sender: relay, recipientId: app.id, recipientKpk: app.kpk, messageId: "f1", ts: NOW, plaintext: utf8("{}") });
    expect(() => open({ recipient: app, senderId: agent.id, messageId: "f1", ts: NOW, body, expectedSenderKpk: agent.kpk })).toThrow(/sender key mismatch/);
    // (b) claims the agent's key but cannot compute DH(agent_kx, app_kx) → authentication fails
    const lie = { ...body, skp: b64u(agent.kpk) };
    expect(() => open({ recipient: app, senderId: agent.id, messageId: "f1", ts: NOW, body: lie, expectedSenderKpk: agent.kpk })).toThrow(/decryption failed/);
  });

  it("cannot forge a key rotation for another device", () => {
    const attackerRotation = createRotation({ ...relay, id: agent.id }, generateIdentity(), NOW);
    expect(() => verifyRotation(publicOf(agent), attackerRotation, NOW)).toThrow(/old-key signature/);
  });
});

describe("malicious relay: replay, reflection, reordering, redirection", () => {
  it("replayed session frames are rejected", () => {
    const ch = pairUp(generateIdentity(), generateIdentity());
    const f = ch.app.encrypt(utf8("start task"));
    ch.agent.decrypt(f);
    expect(() => ch.agent.decrypt(f)).toThrow(/replay/);
  });

  it("reordered frames: the later-delivered older frame is rejected", () => {
    const ch = pairUp(generateIdentity(), generateIdentity());
    const f0 = ch.app.encrypt(utf8("a"));
    const f1 = ch.app.encrypt(utf8("b"));
    ch.agent.decrypt(f1);
    expect(() => ch.agent.decrypt(f0)).toThrow(/replay/);
  });

  it("frames reflected back to their sender are rejected (direction-separated keys)", () => {
    const ch = pairUp(generateIdentity(), generateIdentity());
    const f = ch.app.encrypt(utf8("x"));
    expectReject(() => ch.app.decrypt(f));
  });

  it("frames from another session between the same devices are rejected", () => {
    const app = generateIdentity();
    const agent = generateIdentity();
    const s1 = pairUp(app, agent);
    const s2 = pairUp(app, agent);
    expect(s1.app.sidB64).not.toBe(s2.app.sidB64);
    expectReject(() => s2.agent.decrypt(s1.app.encrypt(utf8("x"))));
  });

  it("a recorded hs1 cannot be replayed to open a second session", () => {
    const app = generateIdentity();
    const agent = generateIdentity();
    const ch = pairUp(app, agent);
    expect(() => responderRespond({
      me: agent, lookupPeer: () => publicOf(app), wire: ch.hs1, now: NOW,
      checkNonce: (i, n) => (ch.nonces.has(i + n) ? false : (ch.nonces.add(i + n), true)),
    })).toThrow(/replay/);
    // ...and outside the window it is rejected by timestamp even without the nonce cache
    expect(() => responderRespond({ me: agent, lookupPeer: () => publicOf(app), wire: ch.hs1, now: NOW + 301 })).toThrow(/outside window/);
  });

  it("replayed sealed messages are caught by the recipient's replay guard", () => {
    const a = generateIdentity();
    const b = generateIdentity();
    const guard = new SealedReplayGuard();
    const body = seal({ sender: a, recipientId: b.id, recipientKpk: b.kpk, messageId: "alert-1", ts: NOW, plaintext: utf8("x") });
    const deliver = () => {
      open({ recipient: b, senderId: a.id, messageId: "alert-1", ts: NOW, body, expectedSenderKpk: a.kpk });
      return guard.check(a.id, "alert-1", NOW, NOW + 10);
    };
    expect(deliver()).toBe("ok");
    expect(deliver()).toBe("replay");
    expect(guard.check(a.id, "old", NOW - 8 * 24 * 3600, NOW)).toBe("too_old");
    expect(guard.check(a.id, "future", NOW + 3600, NOW)).toBe("future");
  });

  it("replay guard eviction cannot re-open a replay window", () => {
    const g = new SealedReplayGuard(3);
    for (let i = 0; i < 4; i++) expect(g.check("s", `m${i}`, NOW + i, NOW + 10)).toBe("ok");
    expect(g.size).toBe(3);
    expect(g.check("s", "m0", NOW, NOW + 10)).toBe("too_old"); // evicted, but floor rejects it
    const restored = SealedReplayGuard.fromJSON(JSON.parse(JSON.stringify(g.toJSON())), 3);
    expect(restored.check("s", "m3", NOW + 3, NOW + 10)).toBe("replay");
  });

  it("a sealed message redirected to another user's device cannot be opened", () => {
    const sender = generateIdentity();
    const victimAgent = generateIdentity();
    const otherUsersAgent = generateIdentity();
    const body = seal({ sender, recipientId: victimAgent.id, recipientKpk: victimAgent.kpk, messageId: "m", ts: NOW, plaintext: utf8("x") });
    expectReject(() => open({ recipient: otherUsersAgent, senderId: sender.id, messageId: "m", ts: NOW, body }));
  });
});

describe("key rotation", () => {
  it("session re-key: a new handshake yields fresh keys; old-session frames are rejected", () => {
    const app = generateIdentity();
    const agent = generateIdentity();
    const old = pairUp(app, agent);
    const fresh = pairUp(app, agent, NOW + 3600);
    const recorded = old.app.encrypt(utf8("x"));
    expectReject(() => fresh.agent.decrypt(recorded));
    expect(old.agent.needsRekey(NOW + 24 * 3600 + 1)).toBe(true);
    expect(fresh.agent.needsRekey(NOW + 3601)).toBe(false);
  });

  it("identity rotation: accepted from the stored key, binds the new key, and the new key can then handshake", () => {
    const oldApp = identityFromSeeds(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
    const newApp = generateIdentity();
    const agent = generateIdentity();
    const rot = createRotation(oldApp, newApp, NOW);
    const updated = verifyRotation(publicOf(oldApp), rot, NOW + 60);
    expect(updated.id).toBe(newApp.id);
    const s = initiatorStart({ me: newApp, peer: publicOf(agent), now: NOW });
    const r = responderRespond({ me: agent, lookupPeer: (id) => (id === updated.id ? updated : undefined), wire: s.wire, now: NOW });
    const chan: SecureChannel = initiatorFinish(s.state, r.wire, NOW);
    expect(fromUtf8(r.channel.decrypt(chan.encrypt(utf8("hi"))))).toBe("hi");
  });

  it("identity rotation: rejects stale, tampered or self-rotations", () => {
    const a = generateIdentity();
    const n = generateIdentity();
    const rot = createRotation(a, n, NOW);
    expect(() => verifyRotation(publicOf(a), rot, NOW + 2 * 24 * 3600)).toThrow(/time window/);
    expect(() => verifyRotation(publicOf(a), { ...rot, kpk: b64u(generateIdentity().kpk) }, NOW)).toThrow(/signature/);
    expect(() => verifyRotation(publicOf(a), createRotation(a, a, NOW), NOW)).toThrow(/same key/);
    expect(() => verifyRotation(publicOf(generateIdentity()), rot, NOW)).toThrow(/stored identity/);
  });
});
