import { b64u, equalBytes, frame, fromB64u, u64be } from "./bytes.js";
import { aeadDecrypt, aeadEncrypt, hkdf, randomBytes, sha256, x25519, x25519PublicKey } from "./crypto.js";
import { ProtocolError } from "./errors.js";
import type { Identity } from "./identity.js";

export const MAX_PLAINTEXT = 1024 * 1024;
export const MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ZERO_NONCE = new Uint8Array(12);

export interface SealedBody {
  eph: string;
  skp: string;
  ct: string;
}

export interface SealParams {
  sender: Identity;
  recipientId: string;
  recipientKpk: Uint8Array;
  messageId: string;
  ts: number;
  plaintext: Uint8Array;
  /** Test-vector hook only. Production callers MUST omit it. */
  ephemeralPrivate?: Uint8Array;
}

function header(senderId: string, recipientId: string, messageId: string, ts: number, eph: Uint8Array): Uint8Array {
  if (!MESSAGE_ID_RE.test(messageId)) throw new ProtocolError("invalid", "invalid message id");
  return frame("nexus/v1/sealed", senderId, recipientId, messageId, u64be(ts), eph);
}

function deriveKey(hdr: Uint8Array, ikm: Uint8Array, senderKpk: Uint8Array, recipientKpk: Uint8Array): Uint8Array {
  const salt = sha256(frame(hdr, senderKpk, recipientKpk));
  return hkdf(ikm, salt, "nexus/v1/sealed-key", 32);
}

/** Spec §6. Encrypts a message for an offline recipient. */
export function seal(p: SealParams): SealedBody {
  if (p.plaintext.length > MAX_PLAINTEXT) throw new ProtocolError("too_large", "plaintext too large");
  const ePriv = p.ephemeralPrivate ?? randomBytes(32);
  const ePub = x25519PublicKey(ePriv);
  const hdr = header(p.sender.id, p.recipientId, p.messageId, p.ts, ePub);
  const ikm = new Uint8Array([...x25519(ePriv, p.recipientKpk), ...x25519(p.sender.kxPriv, p.recipientKpk)]);
  const key = deriveKey(hdr, ikm, p.sender.kpk, p.recipientKpk);
  const ct = aeadEncrypt(key, ZERO_NONCE, p.plaintext, hdr);
  ePriv.fill(0);
  return { eph: b64u(ePub), skp: b64u(p.sender.kpk), ct: b64u(ct) };
}

export interface OpenParams {
  recipient: Identity;
  senderId: string;
  messageId: string;
  ts: number;
  body: SealedBody;
  /** Stored key for the sender. Omit ONLY for pair.request, which is authenticated by the pairing proof. */
  expectedSenderKpk?: Uint8Array;
}

export interface Opened {
  plaintext: Uint8Array;
  senderKpk: Uint8Array;
}

export function open(p: OpenParams): Opened {
  const ePub = fromB64u(p.body.eph, 32);
  const senderKpk = fromB64u(p.body.skp, 32);
  const ct = fromB64u(p.body.ct);
  if (ct.length > MAX_PLAINTEXT + 16) throw new ProtocolError("too_large", "ciphertext too large");
  if (p.expectedSenderKpk && !equalBytes(p.expectedSenderKpk, senderKpk)) {
    throw new ProtocolError("auth", "sender key mismatch");
  }
  const hdr = header(p.senderId, p.recipient.id, p.messageId, p.ts, ePub);
  const ikm = new Uint8Array([...x25519(p.recipient.kxPriv, ePub), ...x25519(p.recipient.kxPriv, senderKpk)]);
  const key = deriveKey(hdr, ikm, senderKpk, p.recipient.kpk);
  return { plaintext: aeadDecrypt(key, ZERO_NONCE, ct, hdr), senderKpk };
}
