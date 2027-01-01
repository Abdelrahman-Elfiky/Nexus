import { base32, b64u, fromB64u } from "./bytes.js";
import { ed25519PublicKey, randomBytes, sha256, x25519PublicKey } from "./crypto.js";
import { ProtocolError } from "./errors.js";

/** Private identity of one device (app install or agent). Never leaves the device. */
export interface Identity {
  readonly id: string;
  readonly signSeed: Uint8Array;
  readonly spk: Uint8Array;
  readonly kxPriv: Uint8Array;
  readonly kpk: Uint8Array;
}

/** What a peer stores about another device. */
export interface PublicIdentity {
  readonly id: string;
  readonly spk: Uint8Array;
  readonly kpk: Uint8Array;
}

export const DEVICE_ID_RE = /^[a-z2-7]{26}$/;

export function deviceId(spk: Uint8Array): string {
  return base32(sha256(spk)).slice(0, 26);
}

export function identityFromSeeds(signSeed: Uint8Array, kxPriv: Uint8Array): Identity {
  const spk = ed25519PublicKey(signSeed);
  const kpk = x25519PublicKey(kxPriv);
  return { id: deviceId(spk), signSeed: new Uint8Array(signSeed), spk, kxPriv: new Uint8Array(kxPriv), kpk };
}

export function generateIdentity(): Identity {
  return identityFromSeeds(randomBytes(32), randomBytes(32));
}

export function publicOf(identity: Identity): PublicIdentity {
  return { id: identity.id, spk: identity.spk, kpk: identity.kpk };
}

export interface PublicIdentityJson {
  id: string;
  spk: string;
  kpk: string;
}

export function publicIdentityToJson(p: PublicIdentity): PublicIdentityJson {
  return { id: p.id, spk: b64u(p.spk), kpk: b64u(p.kpk) };
}

/** Parses and validates a public identity (id must match spk). */
export function publicIdentityFromJson(j: unknown): PublicIdentity {
  if (typeof j !== "object" || j === null) throw new ProtocolError("invalid", "identity must be an object");
  const o = j as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.spk !== "string" || typeof o.kpk !== "string") {
    throw new ProtocolError("invalid", "identity fields missing");
  }
  const spk = fromB64u(o.spk, 32);
  const kpk = fromB64u(o.kpk, 32);
  if (deviceId(spk) !== o.id) throw new ProtocolError("invalid", "identity id does not match signing key");
  return { id: o.id, spk, kpk };
}

/** Serialisation of a private identity for at-rest storage. Callers MUST encrypt/protect it (OS keystore). */
export function identityToSecretJson(i: Identity): { v: 1; sign: string; kx: string } {
  return { v: 1, sign: b64u(i.signSeed), kx: b64u(i.kxPriv) };
}

export function identityFromSecretJson(j: unknown): Identity {
  const o = j as Record<string, unknown> | null;
  if (!o || o.v !== 1 || typeof o.sign !== "string" || typeof o.kx !== "string") {
    throw new ProtocolError("invalid", "invalid identity secret");
  }
  return identityFromSeeds(fromB64u(o.sign, 32), fromB64u(o.kx, 32));
}
