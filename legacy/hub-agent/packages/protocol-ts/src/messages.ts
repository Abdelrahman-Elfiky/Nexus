import { ProtocolError } from "./errors.js";

/** Inner (end-to-end encrypted) messages, spec §8. */
export type InnerMessage =
  /** `id` is the command id: 128 random bits. `iat`/`exp` are unix seconds; the Core enforces them. */
  | { k: "req"; id: string; m: string; p: Record<string, unknown>; iat: number; exp: number }
  | { k: "res"; id: string; r: unknown }
  | { k: "res"; id: string; e: { code: string; message: string } }
  | { k: "evt"; topic: string; d: unknown };

export const COMMAND_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const NAME_RE = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$/;

export function validateInner(o: unknown): InnerMessage {
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw new ProtocolError("invalid", "message must be an object");
  const m = o as Record<string, unknown>;
  switch (m.k) {
    case "req":
      if (typeof m.id !== "string" || !COMMAND_ID_RE.test(m.id)) throw new ProtocolError("invalid", "bad req id");
      if (!Number.isSafeInteger(m.iat) || !Number.isSafeInteger(m.exp) || (m.iat as number) < 0 || (m.exp as number) <= (m.iat as number)) {
        throw new ProtocolError("invalid", "bad command lifetime");
      }
      if (typeof m.m !== "string" || !NAME_RE.test(m.m) || m.m.length > 64) throw new ProtocolError("invalid", "bad method");
      if (typeof m.p !== "object" || m.p === null || Array.isArray(m.p)) throw new ProtocolError("invalid", "bad params");
      return m as InnerMessage;
    case "res": {
      if (typeof m.id !== "string" || m.id.length === 0 || m.id.length > 64) throw new ProtocolError("invalid", "bad res id");
      const hasR = "r" in m;
      const hasE = "e" in m;
      if (hasR === hasE) throw new ProtocolError("invalid", "res needs exactly one of r/e");
      if (hasE) {
        const e = m.e as Record<string, unknown> | null;
        if (!e || typeof e.code !== "string" || typeof e.message !== "string") throw new ProtocolError("invalid", "bad error");
      }
      return m as InnerMessage;
    }
    case "evt":
      if (typeof m.topic !== "string" || !NAME_RE.test(m.topic) || m.topic.length > 64) throw new ProtocolError("invalid", "bad topic");
      return m as InnerMessage;
    default:
      throw new ProtocolError("invalid", "unknown message kind");
  }
}

// ---- Size padding (spec §8.1) ----
// Inner plaintext is JSON followed by ASCII spaces up to a size bucket, so the relay only learns a
// coarse size class. JSON parsers ignore trailing whitespace, so decoding needs no length field.
const MIN_BUCKET = 256;
const LARGE_STEP = 64 * 1024;

export function paddedLength(n: number): number {
  if (n <= MIN_BUCKET) return MIN_BUCKET;
  if (n <= LARGE_STEP) return 2 ** Math.ceil(Math.log2(n));
  return Math.ceil(n / LARGE_STEP) * LARGE_STEP;
}

export function encodeInner(msg: InnerMessage): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(validateInner(msg)));
  const out = new Uint8Array(paddedLength(json.length)).fill(0x20);
  out.set(json);
  return out;
}

export function decodeInner(bytes: Uint8Array): InnerMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ProtocolError("invalid", "inner message is not JSON");
  }
  return validateInner(parsed);
}
