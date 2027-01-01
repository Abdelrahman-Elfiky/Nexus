import { timingSafeEqual } from "node:crypto";
import { ProtocolError } from "./errors.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export type Part = Uint8Array | string;

export function utf8(s: string): Uint8Array {
  return encoder.encode(s);
}

export function fromUtf8(b: Uint8Array): string {
  return decoder.decode(b);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function u16be(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new ProtocolError("encoding", `u16 out of range: ${n}`);
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
}

export function u32be(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new ProtocolError("encoding", `u32 out of range: ${n}`);
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
}

export function u64be(n: number | bigint): Uint8Array {
  const v = typeof n === "bigint" ? n : BigInt(n);
  if (typeof n === "number" && !Number.isSafeInteger(n)) throw new ProtocolError("encoding", `u64 not a safe integer: ${n}`);
  if (v < 0n || v > 0xffffffffffffffffn) throw new ProtocolError("encoding", `u64 out of range: ${n}`);
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, v, false);
  return out;
}

/** Length-prefixed framing (spec §1): u16be(len) ‖ bytes for every part. */
export function frame(...parts: Part[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const p of parts) {
    const b = typeof p === "string" ? utf8(p) : p;
    chunks.push(u16be(b.length), b);
  }
  return concat(...chunks);
}

const B64U_RE = /^[A-Za-z0-9_-]*$/;

export function b64u(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64url");
}

/** Strict base64url decode: no padding, no foreign characters, canonical encoding only. */
export function fromB64u(s: string, expectedLength?: number): Uint8Array {
  if (typeof s !== "string" || !B64U_RE.test(s) || s.length % 4 === 1) {
    throw new ProtocolError("encoding", "invalid base64url");
  }
  const out = new Uint8Array(Buffer.from(s, "base64url"));
  if (b64u(out) !== s) throw new ProtocolError("encoding", "non-canonical base64url");
  if (expectedLength !== undefined && out.length !== expectedLength) {
    throw new ProtocolError("encoding", `expected ${expectedLength} bytes, got ${out.length}`);
  }
  return out;
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

/** RFC 4648 base32, lowercase, no padding. */
export function base32(b: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of b) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function toHex(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");
}

export function fromHex(s: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(s)) throw new ProtocolError("encoding", "invalid hex");
  return new Uint8Array(Buffer.from(s, "hex"));
}
