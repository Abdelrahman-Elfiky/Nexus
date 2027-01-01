import { DEVICE_ID_RE } from "./identity.js";
import { ProtocolError } from "./errors.js";
import { MESSAGE_ID_RE, type SealedBody } from "./sealed.js";
import type { DataFrame, Hs1Wire, Hs2Wire } from "./handshake.js";

export const MAX_ENVELOPE_BYTES = 1.5 * 1024 * 1024;
const B64U_RE = /^[A-Za-z0-9_-]+$/;

export type EnvelopeMode = "hs" | "session" | "sealed";

export interface SessionBody extends DataFrame {
  sid: string;
}

export type Envelope =
  | { v: 1; id: string; from: string; to: string; ts: number; mode: "hs"; body: Hs1Wire | Hs2Wire }
  | { v: 1; id: string; from: string; to: string; ts: number; mode: "session"; body: SessionBody }
  | { v: 1; id: string; from: string; to: string; ts: number; mode: "sealed"; body: SealedBody };

function isB64(x: unknown): x is string {
  return typeof x === "string" && B64U_RE.test(x);
}

/**
 * Structural validation of an outer envelope (spec §7). Used by the hub (routing) and by endpoints
 * (before cryptographic processing). Does not decrypt anything.
 */
export function parseEnvelope(raw: string): Envelope {
  if (Buffer.byteLength(raw, "utf8") > MAX_ENVELOPE_BYTES) throw new ProtocolError("too_large", "envelope too large");
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new ProtocolError("invalid", "envelope is not JSON");
  }
  return validateEnvelope(o);
}

export function validateEnvelope(o: unknown): Envelope {
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw new ProtocolError("invalid", "envelope must be an object");
  const e = o as Record<string, unknown>;
  if (e.v !== 1) throw new ProtocolError("invalid", "unsupported envelope version");
  if (typeof e.id !== "string" || !MESSAGE_ID_RE.test(e.id)) throw new ProtocolError("invalid", "bad envelope id");
  if (typeof e.from !== "string" || !DEVICE_ID_RE.test(e.from)) throw new ProtocolError("invalid", "bad from");
  if (typeof e.to !== "string" || !DEVICE_ID_RE.test(e.to)) throw new ProtocolError("invalid", "bad to");
  if (e.from === e.to) throw new ProtocolError("invalid", "from == to");
  if (typeof e.ts !== "number" || !Number.isSafeInteger(e.ts) || e.ts < 0) throw new ProtocolError("invalid", "bad ts");
  const b = e.body as Record<string, unknown> | null;
  if (typeof b !== "object" || b === null || Array.isArray(b)) throw new ProtocolError("invalid", "bad body");
  switch (e.mode) {
    case "hs":
      if (b.t === "hs1") {
        if (typeof b.i !== "string" || typeof b.r !== "string" || !isB64(b.e) || typeof b.ts !== "number" || !isB64(b.n) || !isB64(b.sig)) {
          throw new ProtocolError("invalid", "bad hs1 body");
        }
        if (b.i !== e.from || b.r !== e.to) throw new ProtocolError("invalid", "hs1 ids do not match envelope");
      } else if (b.t === "hs2") {
        if (!isB64(b.e) || !isB64(b.n) || !isB64(b.sig)) throw new ProtocolError("invalid", "bad hs2 body");
      } else {
        throw new ProtocolError("invalid", "unknown handshake message");
      }
      break;
    case "session":
      if (!isB64(b.sid) || !isB64(b.ct) || typeof b.c !== "number" || !Number.isSafeInteger(b.c) || b.c < 0) {
        throw new ProtocolError("invalid", "bad session body");
      }
      break;
    case "sealed":
      if (!isB64(b.eph) || !isB64(b.skp) || !isB64(b.ct)) throw new ProtocolError("invalid", "bad sealed body");
      break;
    default:
      throw new ProtocolError("invalid", "unknown mode");
  }
  return e as unknown as Envelope;
}
