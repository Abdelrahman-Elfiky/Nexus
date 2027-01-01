import { b64u, frame, fromB64u, u64be } from "./bytes.js";
import { ed25519Sign, ed25519Verify } from "./crypto.js";
import { ProtocolError } from "./errors.js";
import { deviceId, type Identity, type PublicIdentity } from "./identity.js";

/**
 * Routine identity key rotation — spec §10.
 * The old key vouches for the new key and the new key proves possession. A peer accepts it only
 * from a sender it already trusts under the old identity, delivered inside an authenticated message.
 *
 * NOT a remedy for a compromised key: an attacker holding the old key could rotate to their own key.
 * Compromise is handled by revocation + re-pairing (docs/security.md §8).
 */
export const ROTATION_MAX_AGE_SEC = 24 * 3600;

export interface RotationWire {
  t: "key.rotate";
  old: string;
  new: string;
  spk: string;
  kpk: string;
  ts: number;
  sigOld: string;
  sigNew: string;
}

function rotationBytes(oldId: string, newId: string, spk: Uint8Array, kpk: Uint8Array, ts: number): Uint8Array {
  return frame("nexus/v1/rotate", oldId, newId, spk, kpk, u64be(ts));
}

export function createRotation(oldIdentity: Identity, newIdentity: Identity, now: number): RotationWire {
  const m = rotationBytes(oldIdentity.id, newIdentity.id, newIdentity.spk, newIdentity.kpk, now);
  return {
    t: "key.rotate",
    old: oldIdentity.id,
    new: newIdentity.id,
    spk: b64u(newIdentity.spk),
    kpk: b64u(newIdentity.kpk),
    ts: now,
    sigOld: b64u(ed25519Sign(oldIdentity.signSeed, m)),
    sigNew: b64u(ed25519Sign(newIdentity.signSeed, m)),
  };
}

export function verifyRotation(stored: PublicIdentity, wire: unknown, now: number): PublicIdentity {
  const w = wire as Partial<RotationWire> | null;
  if (!w || w.t !== "key.rotate" || typeof w.old !== "string" || typeof w.new !== "string" || typeof w.spk !== "string" ||
      typeof w.kpk !== "string" || typeof w.ts !== "number" || !Number.isSafeInteger(w.ts) ||
      typeof w.sigOld !== "string" || typeof w.sigNew !== "string") {
    throw new ProtocolError("invalid", "malformed rotation");
  }
  if (w.old !== stored.id) throw new ProtocolError("auth", "rotation is not from the stored identity");
  if (Math.abs(now - w.ts) > ROTATION_MAX_AGE_SEC) throw new ProtocolError("expired", "rotation outside time window");
  const spk = fromB64u(w.spk, 32);
  const kpk = fromB64u(w.kpk, 32);
  if (deviceId(spk) !== w.new) throw new ProtocolError("invalid", "new id does not match key");
  if (w.new === w.old) throw new ProtocolError("invalid", "rotation to the same key");
  const m = rotationBytes(w.old, w.new, spk, kpk, w.ts);
  if (!ed25519Verify(stored.spk, m, fromB64u(w.sigOld, 64))) throw new ProtocolError("auth", "bad old-key signature");
  if (!ed25519Verify(spk, m, fromB64u(w.sigNew, 64))) throw new ProtocolError("auth", "bad new-key signature");
  return { id: w.new, spk, kpk };
}
