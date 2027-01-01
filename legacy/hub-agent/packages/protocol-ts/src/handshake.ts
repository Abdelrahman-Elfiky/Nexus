import { b64u, concat, frame, fromB64u, u64be } from "./bytes.js";
import { aeadDecrypt, aeadEncrypt, ed25519Sign, ed25519Verify, hkdf, randomBytes, sha256, x25519, x25519PublicKey } from "./crypto.js";
import { ProtocolError } from "./errors.js";
import type { Identity, PublicIdentity } from "./identity.js";

export const MAX_CLOCK_SKEW_SEC = 300;
const MAX_COUNTER = 2 ** 32;

export interface Hs1Wire {
  t: "hs1";
  i: string;
  r: string;
  e: string;
  ts: number;
  n: string;
  sig: string;
}

export interface Hs2Wire {
  t: "hs2";
  e: string;
  n: string;
  sig: string;
}

export interface DataFrame {
  c: number;
  ct: string;
}

interface SessionKeys {
  sid: Uint8Array;
  sendKey: Uint8Array;
  recvKey: Uint8Array;
}

/** Bidirectional encrypted channel (spec §5.1). One instance per side. */
export class SecureChannel {
  readonly sid: Uint8Array;
  readonly peer: PublicIdentity;
  readonly establishedAt: number;
  private readonly sendKey: Uint8Array;
  private readonly recvKey: Uint8Array;
  private sendCounter = 0;
  private lastRecv = -1;

  constructor(keys: SessionKeys, peer: PublicIdentity, establishedAt: number) {
    this.sid = keys.sid;
    this.sendKey = keys.sendKey;
    this.recvKey = keys.recvKey;
    this.peer = peer;
    this.establishedAt = establishedAt;
  }

  get sidB64(): string {
    return b64u(this.sid);
  }

  /** True once the session should be renegotiated. */
  needsRekey(now: number): boolean {
    return this.sendCounter >= MAX_COUNTER - 1024 || now - this.establishedAt > 24 * 3600;
  }

  encrypt(plaintext: Uint8Array): DataFrame {
    const c = this.sendCounter;
    if (c >= MAX_COUNTER) throw new ProtocolError("invalid", "session exhausted; re-handshake required");
    this.sendCounter = c + 1;
    return { c, ct: b64u(aeadEncrypt(this.sendKey, nonceFor(c), plaintext, aadFor(this.sid, c))) };
  }

  decrypt(f: DataFrame): Uint8Array {
    if (!Number.isSafeInteger(f.c) || f.c < 0 || f.c >= MAX_COUNTER) throw new ProtocolError("invalid", "bad counter");
    if (f.c <= this.lastRecv) throw new ProtocolError("replay", "replayed or reordered frame");
    const pt = aeadDecrypt(this.recvKey, nonceFor(f.c), fromB64u(f.ct), aadFor(this.sid, f.c));
    this.lastRecv = f.c; // only advance after successful authentication
    return pt;
  }
}

function nonceFor(c: number): Uint8Array {
  return concat(new Uint8Array(4), u64be(c));
}

function aadFor(sid: Uint8Array, c: number): Uint8Array {
  return frame("nexus/v1/data", sid, u64be(c));
}

function deriveSession(hs1Bytes: Uint8Array, hs2Bytes: Uint8Array, ikm: Uint8Array) {
  const transcript = sha256(frame(hs1Bytes, hs2Bytes));
  const okm = hkdf(ikm, transcript, "nexus/v1/session", 64);
  const sid = sha256(frame("nexus/v1/sid", transcript)).slice(0, 16);
  return { kI2R: okm.slice(0, 32), kR2I: okm.slice(32, 64), sid };
}

function hs1BytesOf(w: { i: string; r: string; e: Uint8Array; ts: number; n: Uint8Array }): Uint8Array {
  return frame("nexus/v1/hs1", w.i, w.r, w.e, u64be(w.ts), w.n);
}

export interface InitiatorState {
  me: Identity;
  peer: PublicIdentity;
  ePriv: Uint8Array;
  hs1Bytes: Uint8Array;
}

export interface StartParams {
  me: Identity;
  peer: PublicIdentity;
  now: number;
  /** Test-vector hooks only. */
  ephemeralPrivate?: Uint8Array;
  nonce?: Uint8Array;
}

export function initiatorStart(p: StartParams): { wire: Hs1Wire; state: InitiatorState } {
  const ePriv = p.ephemeralPrivate ?? randomBytes(32);
  const e = x25519PublicKey(ePriv);
  const n = p.nonce ?? randomBytes(16);
  const hs1Bytes = hs1BytesOf({ i: p.me.id, r: p.peer.id, e, ts: p.now, n });
  const sig = ed25519Sign(p.me.signSeed, hs1Bytes);
  return {
    wire: { t: "hs1", i: p.me.id, r: p.peer.id, e: b64u(e), ts: p.now, n: b64u(n), sig: b64u(sig) },
    state: { me: p.me, peer: p.peer, ePriv, hs1Bytes },
  };
}

export interface RespondParams {
  me: Identity;
  /** Looks up the stored public identity of a paired initiator. Return undefined if unknown/revoked. */
  lookupPeer: (id: string) => PublicIdentity | undefined;
  wire: unknown;
  now: number;
  /** Return false if (initiatorId, nonce) was already seen within the skew window. */
  checkNonce?: (initiatorId: string, nonceB64: string) => boolean;
  ephemeralPrivate?: Uint8Array;
  nonce?: Uint8Array;
}

export function responderRespond(p: RespondParams): { wire: Hs2Wire; channel: SecureChannel } {
  const w = p.wire as Partial<Hs1Wire> | null;
  if (!w || w.t !== "hs1" || typeof w.i !== "string" || typeof w.r !== "string" || typeof w.e !== "string" ||
      typeof w.n !== "string" || typeof w.sig !== "string" || typeof w.ts !== "number" || !Number.isSafeInteger(w.ts)) {
    throw new ProtocolError("invalid", "malformed hs1");
  }
  if (w.r !== p.me.id) throw new ProtocolError("invalid", "hs1 addressed to another device");
  const peer = p.lookupPeer(w.i);
  if (!peer) throw new ProtocolError("auth", "unknown initiator");
  if (Math.abs(p.now - w.ts) > MAX_CLOCK_SKEW_SEC) throw new ProtocolError("expired", "hs1 timestamp outside window");
  const eI = fromB64u(w.e, 32);
  const nI = fromB64u(w.n, 16);
  const hs1Bytes = hs1BytesOf({ i: w.i, r: w.r, e: eI, ts: w.ts, n: nI });
  if (!ed25519Verify(peer.spk, hs1Bytes, fromB64u(w.sig, 64))) throw new ProtocolError("auth", "bad hs1 signature");
  if (p.checkNonce && !p.checkNonce(w.i, w.n)) throw new ProtocolError("replay", "hs1 replay");

  const ePriv = p.ephemeralPrivate ?? randomBytes(32);
  const eR = x25519PublicKey(ePriv);
  const nR = p.nonce ?? randomBytes(16);
  const hs2Bytes = frame("nexus/v1/hs2", sha256(hs1Bytes), eR, nR);
  const sig = ed25519Sign(p.me.signSeed, hs2Bytes);
  const ikm = concat(x25519(ePriv, eI), x25519(p.me.kxPriv, eI), x25519(ePriv, peer.kpk));
  ePriv.fill(0);
  const k = deriveSession(hs1Bytes, hs2Bytes, ikm);
  return {
    wire: { t: "hs2", e: b64u(eR), n: b64u(nR), sig: b64u(sig) },
    channel: new SecureChannel({ sid: k.sid, sendKey: k.kR2I, recvKey: k.kI2R }, peer, p.now),
  };
}

export function initiatorFinish(state: InitiatorState, wire: unknown, now: number): SecureChannel {
  const w = wire as Partial<Hs2Wire> | null;
  if (!w || w.t !== "hs2" || typeof w.e !== "string" || typeof w.n !== "string" || typeof w.sig !== "string") {
    throw new ProtocolError("invalid", "malformed hs2");
  }
  const eR = fromB64u(w.e, 32);
  const nR = fromB64u(w.n, 16);
  const hs2Bytes = frame("nexus/v1/hs2", sha256(state.hs1Bytes), eR, nR);
  if (!ed25519Verify(state.peer.spk, hs2Bytes, fromB64u(w.sig, 64))) throw new ProtocolError("auth", "bad hs2 signature");
  const ikm = concat(x25519(state.ePriv, eR), x25519(state.ePriv, state.peer.kpk), x25519(state.me.kxPriv, eR));
  state.ePriv.fill(0);
  const k = deriveSession(state.hs1Bytes, hs2Bytes, ikm);
  return new SecureChannel({ sid: k.sid, sendKey: k.kI2R, recvKey: k.kR2I }, state.peer, now);
}
