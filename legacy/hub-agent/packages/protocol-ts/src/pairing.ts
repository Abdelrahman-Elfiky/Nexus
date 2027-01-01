import { b64u, equalBytes, frame, fromB64u, fromUtf8, utf8 } from "./bytes.js";
import { hmacSha256, randomBytes, sha256 } from "./crypto.js";
import { ProtocolError } from "./errors.js";
import { deviceId, type Identity, type PublicIdentity } from "./identity.js";

export const PAIRING_PREFIX = "nexus1:";
export const MAX_OFFER_TTL_SEC = 600;
const MAX_CODE_LEN = 2048;

export interface PairingOffer {
  v: 1;
  hub: string;
  agent: string;
  name: string;
  spk: string;
  kpk: string;
  tok: string;
  exp: number;
}

export interface ParsedOffer {
  offer: PairingOffer;
  agent: PublicIdentity;
  token: Uint8Array;
}

/** Hub URLs must be TLS, except loopback for local development. */
export function isAllowedHubUrl(hub: string): boolean {
  let u: URL;
  try {
    u = new URL(hub);
  } catch {
    return false;
  }
  if (u.protocol === "wss:") return true;
  return u.protocol === "ws:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

export function tokenHash(token: Uint8Array): string {
  return b64u(sha256(token));
}

export interface CreateOfferParams {
  agent: Identity;
  hub: string;
  name: string;
  now: number;
  ttlSec?: number;
  /** Test-vector hook only. */
  token?: Uint8Array;
}

export function createPairingOffer(p: CreateOfferParams): { offer: PairingOffer; code: string; token: Uint8Array; tokenHash: string } {
  const ttl = p.ttlSec ?? MAX_OFFER_TTL_SEC;
  if (ttl <= 0 || ttl > MAX_OFFER_TTL_SEC) throw new ProtocolError("invalid", "offer ttl out of range");
  if (!isAllowedHubUrl(p.hub)) throw new ProtocolError("invalid", "hub URL must use wss:// (ws:// only for loopback)");
  const token = p.token ?? randomBytes(32);
  if (token.length !== 32) throw new ProtocolError("invalid", "token must be 32 bytes");
  // Key order is part of the wire format (spec §4.1).
  const offer: PairingOffer = {
    v: 1,
    hub: p.hub,
    agent: p.agent.id,
    name: p.name,
    spk: b64u(p.agent.spk),
    kpk: b64u(p.agent.kpk),
    tok: b64u(token),
    exp: p.now + ttl,
  };
  const code = PAIRING_PREFIX + b64u(utf8(JSON.stringify(offer)));
  return { offer, code, token, tokenHash: tokenHash(token) };
}

export function parsePairingCode(code: string, now: number): ParsedOffer {
  const trimmed = code.trim();
  if (trimmed.length > MAX_CODE_LEN || !trimmed.startsWith(PAIRING_PREFIX)) {
    throw new ProtocolError("invalid", "not a Nexus pairing code");
  }
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(fromUtf8(fromB64u(trimmed.slice(PAIRING_PREFIX.length)))) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof ProtocolError) throw e;
    throw new ProtocolError("invalid", "pairing code is not valid JSON");
  }
  if (typeof o !== "object" || o === null || o.v !== 1) throw new ProtocolError("invalid", "unsupported pairing version");
  for (const f of ["hub", "agent", "name", "spk", "kpk", "tok"] as const) {
    if (typeof o[f] !== "string") throw new ProtocolError("invalid", `pairing field ${f} missing`);
  }
  if (typeof o.exp !== "number" || !Number.isSafeInteger(o.exp)) throw new ProtocolError("invalid", "pairing exp missing");
  const offer = o as unknown as PairingOffer;
  if (!isAllowedHubUrl(offer.hub)) throw new ProtocolError("invalid", "hub URL not allowed");
  if (offer.name.length > 64) throw new ProtocolError("invalid", "agent name too long");
  const spk = fromB64u(offer.spk, 32);
  const kpk = fromB64u(offer.kpk, 32);
  const token = fromB64u(offer.tok, 32);
  if (deviceId(spk) !== offer.agent) throw new ProtocolError("invalid", "agent id does not match key");
  if (offer.exp <= now) throw new ProtocolError("expired", "pairing code expired");
  if (offer.exp > now + MAX_OFFER_TTL_SEC + 60) throw new ProtocolError("invalid", "pairing code lifetime too long");
  return { offer, agent: { id: offer.agent, spk, kpk }, token };
}

export function pairingProof(token: Uint8Array, agent: PublicIdentity, client: PublicIdentity): Uint8Array {
  return hmacSha256(token, frame("nexus/v1/pair-proof", agent.id, client.id, agent.spk, agent.kpk, client.spk, client.kpk));
}

export function shortAuthString(agentSpk: Uint8Array, clientSpk: Uint8Array, token: Uint8Array): string {
  const h = sha256(frame("nexus/v1/sas", agentSpk, clientSpk, token));
  const n = new DataView(h.buffer, h.byteOffset, 4).getUint32(0, false) % 1_000_000;
  return n.toString().padStart(6, "0");
}

export interface PairRequest {
  t: "pair.request";
  client: string;
  spk: string;
  kpk: string;
  name: string;
  platform: string;
  proof: string;
}

export const PLATFORMS = ["android", "ios", "windows", "macos", "linux", "web", "cli"] as const;

export function buildPairRequest(client: Identity, parsed: ParsedOffer, name: string, platform: string): PairRequest {
  return {
    t: "pair.request",
    client: client.id,
    spk: b64u(client.spk),
    kpk: b64u(client.kpk),
    name,
    platform,
    proof: b64u(pairingProof(parsed.token, parsed.agent, client)),
  };
}

/**
 * Agent side of spec §4.2. `sealedSenderKpk` is the `skp` from the sealed body.
 * Token expiry / single-use tracking is the caller's responsibility (agent state).
 */
export function verifyPairRequest(
  agent: Identity,
  token: Uint8Array,
  req: unknown,
  sealedSenderKpk: Uint8Array,
): { client: PublicIdentity; name: string; platform: string; sas: string } {
  const r = req as Record<string, unknown> | null;
  if (!r || r.t !== "pair.request") throw new ProtocolError("invalid", "not a pair request");
  for (const f of ["client", "spk", "kpk", "name", "platform", "proof"] as const) {
    if (typeof r[f] !== "string") throw new ProtocolError("invalid", `pair request field ${f} missing`);
  }
  const name = r.name as string;
  const platform = r.platform as string;
  if (name.length === 0 || name.length > 64) throw new ProtocolError("invalid", "device name length");
  if (!(PLATFORMS as readonly string[]).includes(platform)) throw new ProtocolError("invalid", "unknown platform");
  const spk = fromB64u(r.spk as string, 32);
  const kpk = fromB64u(r.kpk as string, 32);
  if (deviceId(spk) !== r.client) throw new ProtocolError("invalid", "client id does not match key");
  if (!equalBytes(kpk, sealedSenderKpk)) throw new ProtocolError("auth", "sealed sender key mismatch");
  const client: PublicIdentity = { id: r.client as string, spk, kpk };
  const expected = pairingProof(token, agent, client);
  if (!equalBytes(expected, fromB64u(r.proof as string, 32))) throw new ProtocolError("auth", "invalid pairing proof");
  return { client, name, platform, sas: shortAuthString(agent.spk, spk, token) };
}
