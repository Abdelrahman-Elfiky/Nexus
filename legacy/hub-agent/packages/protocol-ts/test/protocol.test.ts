import { describe, expect, it } from "vitest";
import {
  b64u, buildPairRequest, createPairingOffer, fromB64u, fromUtf8, generateIdentity, identityFromSecretJson,
  identityToSecretJson, initiatorFinish, initiatorStart, open, parseEnvelope, parsePairingCode, ProtocolError,
  publicIdentityFromJson, publicIdentityToJson, publicOf, responderRespond, seal, utf8, validateInner, verifyPairRequest,
} from "../src/index.js";

const NOW = 1_765_800_000;

describe("identity", () => {
  it("round-trips public and secret JSON", () => {
    const id = generateIdentity();
    expect(id.id).toMatch(/^[a-z2-7]{26}$/);
    const pub = publicIdentityFromJson(publicIdentityToJson(publicOf(id)));
    expect(pub.id).toBe(id.id);
    expect(identityFromSecretJson(identityToSecretJson(id)).kpk).toEqual(id.kpk);
  });

  it("rejects identity whose id does not match its key", () => {
    const a = publicIdentityToJson(publicOf(generateIdentity()));
    const b = publicIdentityToJson(publicOf(generateIdentity()));
    expect(() => publicIdentityFromJson({ ...a, id: b.id })).toThrow(/does not match/);
  });
});

describe("sealed messages", () => {
  const alice = generateIdentity();
  const bob = generateIdentity();
  const base = { messageId: "m1", ts: NOW };

  it("round-trips", () => {
    const body = seal({ sender: alice, recipientId: bob.id, recipientKpk: bob.kpk, plaintext: utf8("hi"), ...base });
    const out = open({ recipient: bob, senderId: alice.id, body, expectedSenderKpk: alice.kpk, ...base });
    expect(fromUtf8(out.plaintext)).toBe("hi");
  });

  it("fails if header fields are altered (id, ts, sender)", () => {
    const body = seal({ sender: alice, recipientId: bob.id, recipientKpk: bob.kpk, plaintext: utf8("hi"), ...base });
    expect(() => open({ recipient: bob, senderId: alice.id, body, messageId: "m2", ts: NOW })).toThrow(ProtocolError);
    expect(() => open({ recipient: bob, senderId: alice.id, body, messageId: "m1", ts: NOW + 1 })).toThrow(ProtocolError);
    expect(() => open({ recipient: bob, senderId: bob.id, body, ...base })).toThrow(ProtocolError);
  });

  it("rejects a different sender key than expected", () => {
    const mallory = generateIdentity();
    const body = seal({ sender: mallory, recipientId: bob.id, recipientKpk: bob.kpk, plaintext: utf8("x"), ...base });
    expect(() => open({ recipient: bob, senderId: alice.id, body, expectedSenderKpk: alice.kpk, ...base })).toThrow(/sender key mismatch/);
  });

  it("cannot be opened by a third party", () => {
    const eve = generateIdentity();
    const body = seal({ sender: alice, recipientId: bob.id, recipientKpk: bob.kpk, plaintext: utf8("x"), ...base });
    expect(() => open({ recipient: { ...eve, id: bob.id }, senderId: alice.id, body, ...base })).toThrow(ProtocolError);
  });
});

describe("pairing", () => {
  const agent = generateIdentity();
  const client = generateIdentity();

  it("full flow: offer → parse → request → verify, both sides agree on SAS", () => {
    const { code, token } = createPairingOffer({ agent, hub: "wss://hub.example.com", name: "Laptop", now: NOW });
    const parsed = parsePairingCode(code, NOW + 10);
    expect(parsed.agent.id).toBe(agent.id);
    const req = buildPairRequest(client, parsed, "Pixel", "android");
    const body = seal({ sender: client, recipientId: agent.id, recipientKpk: parsed.agent.kpk, messageId: "p1", ts: NOW, plaintext: utf8(JSON.stringify(req)) });
    const opened = open({ recipient: agent, senderId: client.id, messageId: "p1", ts: NOW, body });
    const res = verifyPairRequest(agent, token, JSON.parse(fromUtf8(opened.plaintext)), opened.senderKpk);
    expect(res.client.id).toBe(client.id);
    expect(res.sas).toMatch(/^\d{6}$/);
  });

  it("rejects wrong token (attacker without the QR code)", () => {
    const { code } = createPairingOffer({ agent, hub: "wss://h.example", name: "L", now: NOW });
    const parsed = parsePairingCode(code, NOW);
    const req = buildPairRequest(client, { ...parsed, token: new Uint8Array(32) }, "P", "ios");
    expect(() => verifyPairRequest(agent, parsed.token, req, client.kpk)).toThrow(/invalid pairing proof/);
  });

  it("rejects expired, tampered, or insecure-hub codes", () => {
    const { code } = createPairingOffer({ agent, hub: "wss://h.example", name: "L", now: NOW, ttlSec: 60 });
    expect(() => parsePairingCode(code, NOW + 61)).toThrow(/expired/);
    const json = JSON.parse(fromUtf8(fromB64u(code.slice(7))));
    const other = generateIdentity();
    const tampered = "nexus1:" + b64u(utf8(JSON.stringify({ ...json, spk: b64u(other.spk) })));
    expect(() => parsePairingCode(tampered, NOW)).toThrow(/does not match/);
    expect(() => createPairingOffer({ agent, hub: "ws://evil.example", name: "L", now: NOW })).toThrow(/wss/);
    expect(() => createPairingOffer({ agent, hub: "ws://127.0.0.1:8787", name: "L", now: NOW })).not.toThrow();
  });

  it("rejects a request whose sealed sender key differs from the claimed key", () => {
    const { code } = createPairingOffer({ agent, hub: "wss://h.example", name: "L", now: NOW });
    const parsed = parsePairingCode(code, NOW);
    const req = buildPairRequest(client, parsed, "P", "android");
    expect(() => verifyPairRequest(agent, parsed.token, req, generateIdentity().kpk)).toThrow(/sender key mismatch/);
  });
});

describe("handshake + channel", () => {
  const app = generateIdentity();
  const agent = generateIdentity();
  const lookup = (id: string) => (id === app.id ? publicOf(app) : undefined);

  function establish() {
    const { wire, state } = initiatorStart({ me: app, peer: publicOf(agent), now: NOW });
    const r = responderRespond({ me: agent, lookupPeer: lookup, wire, now: NOW });
    const appChan = initiatorFinish(state, r.wire, NOW);
    return { appChan, agentChan: r.channel, hs1: wire };
  }

  it("establishes matching channels in both directions", () => {
    const { appChan, agentChan } = establish();
    expect(appChan.sidB64).toBe(agentChan.sidB64);
    expect(fromUtf8(agentChan.decrypt(appChan.encrypt(utf8("ping"))))).toBe("ping");
    expect(fromUtf8(appChan.decrypt(agentChan.encrypt(utf8("pong"))))).toBe("pong");
  });

  it("rejects replayed and reordered frames, accepts gaps", () => {
    const { appChan, agentChan } = establish();
    const f0 = appChan.encrypt(utf8("a"));
    const f1 = appChan.encrypt(utf8("b"));
    const f2 = appChan.encrypt(utf8("c"));
    agentChan.decrypt(f0);
    expect(() => agentChan.decrypt(f0)).toThrow(/replay/);
    agentChan.decrypt(f2); // gap (f1 dropped)
    expect(() => agentChan.decrypt(f1)).toThrow(/replay/);
  });

  it("a forged frame does not advance the counter", () => {
    const { appChan, agentChan } = establish();
    const f0 = appChan.encrypt(utf8("a"));
    expect(() => agentChan.decrypt({ c: 5, ct: f0.ct })).toThrow(/decryption failed/);
    expect(fromUtf8(agentChan.decrypt(f0))).toBe("a");
  });

  it("rejects unknown initiators, stale timestamps, bad signatures and replayed hs1", () => {
    const stranger = generateIdentity();
    const s = initiatorStart({ me: stranger, peer: publicOf(agent), now: NOW });
    expect(() => responderRespond({ me: agent, lookupPeer: lookup, wire: s.wire, now: NOW })).toThrow(/unknown initiator/);

    const old = initiatorStart({ me: app, peer: publicOf(agent), now: NOW - 301 });
    expect(() => responderRespond({ me: agent, lookupPeer: lookup, wire: old.wire, now: NOW })).toThrow(/outside window/);

    const ok = initiatorStart({ me: app, peer: publicOf(agent), now: NOW });
    const forged = { ...ok.wire, ts: NOW + 1 };
    expect(() => responderRespond({ me: agent, lookupPeer: lookup, wire: forged, now: NOW })).toThrow(/signature/);

    const seen = new Set<string>();
    const checkNonce = (i: string, n: string) => (seen.has(i + n) ? false : (seen.add(i + n), true));
    responderRespond({ me: agent, lookupPeer: lookup, wire: ok.wire, now: NOW, checkNonce });
    expect(() => responderRespond({ me: agent, lookupPeer: lookup, wire: ok.wire, now: NOW, checkNonce })).toThrow(/replay/);
  });

  it("initiator rejects an hs2 signed by someone other than the expected agent", () => {
    const impostor = generateIdentity();
    const { wire, state } = initiatorStart({ me: app, peer: publicOf(agent), now: NOW });
    const r = responderRespond({ me: { ...impostor, id: agent.id }, lookupPeer: lookup, wire, now: NOW });
    expect(() => initiatorFinish(state, r.wire, NOW)).toThrow(/hs2 signature/);
  });
});

describe("envelope + inner messages", () => {
  const a = generateIdentity();
  const b = generateIdentity();

  it("accepts a valid sealed envelope", () => {
    const body = seal({ sender: a, recipientId: b.id, recipientKpk: b.kpk, messageId: "m1", ts: NOW, plaintext: utf8("x") });
    const env = parseEnvelope(JSON.stringify({ v: 1, id: "m1", from: a.id, to: b.id, ts: NOW, mode: "sealed", body }));
    expect(env.mode).toBe("sealed");
  });

  it("rejects malformed envelopes", () => {
    const good = { v: 1, id: "m1", from: a.id, to: b.id, ts: NOW, mode: "session", body: { sid: "AAAA", c: 0, ct: "AAAA" } };
    expect(() => parseEnvelope(JSON.stringify(good))).not.toThrow();
    for (const bad of [
      { ...good, v: 2 },
      { ...good, to: a.id },
      { ...good, id: "has space" },
      { ...good, from: "NOTANID" },
      { ...good, mode: "plain" },
      { ...good, body: { sid: "AAAA", c: -1, ct: "AAAA" } },
    ]) {
      expect(() => parseEnvelope(JSON.stringify(bad))).toThrow(ProtocolError);
    }
    expect(() => parseEnvelope("{")).toThrow(/not JSON/);
    expect(() => parseEnvelope("x".repeat(2 * 1024 * 1024))).toThrow(/too large/);
  });

  it("hs1 envelope ids must match the signed ids", () => {
    const s = initiatorStart({ me: a, peer: publicOf(b), now: NOW });
    const c = generateIdentity();
    expect(() => parseEnvelope(JSON.stringify({ v: 1, id: "h", from: c.id, to: b.id, ts: NOW, mode: "hs", body: s.wire }))).toThrow(/do not match/);
  });

  it("validates inner messages", () => {
    expect(validateInner({ k: "req", id: "A".repeat(22), m: "task.start", p: {}, iat: 1, exp: 61 }).k).toBe("req");
    expect(validateInner({ k: "res", id: "1", r: { ok: true } }).k).toBe("res");
    expect(() => validateInner({ k: "res", id: "1", r: 1, e: { code: "x", message: "y" } })).toThrow();
    expect(() => validateInner({ k: "req", id: "A".repeat(22), m: "Task.Start!", p: {}, iat: 1, exp: 61 })).toThrow(/method/);
    expect(() => validateInner({ k: "evt", topic: "task.updated" })).not.toThrow();
  });
});
