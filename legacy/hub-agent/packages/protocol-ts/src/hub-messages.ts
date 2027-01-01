/** Hub control protocol v1 (docs/hub-protocol.md): message types, validation and auth transcript. */
import { frame } from "./bytes.js";
import { validateEnvelope, type Envelope } from "./envelope.js";
import { ProtocolError } from "./errors.js";
import { DEVICE_ID_RE } from "./identity.js";

export const HUB_PROTOCOL_VERSION = 1;
export const HUB_MAX_FRAME_BYTES = 2 * 1024 * 1024;
const REF_RE = /^[A-Za-z0-9_-]{1,32}$/;
const B64U_RE = /^[A-Za-z0-9_-]+$/;
const TH_RE = /^[A-Za-z0-9_-]{43}$/; // b64u(SHA-256)

export function hubAuthBytes(hubName: string, nonce: Uint8Array, id: string, spk: Uint8Array): Uint8Array {
  return frame("nexus/v1/hub-auth", hubName, nonce, id, spk);
}

export type PushProviderName = "fcm" | "apns";
export type AckStatus = "delivered" | "queued" | "offline" | "duplicate";
export type HubErrorCode =
  | "bad_request" | "unauthenticated" | "forbidden" | "not_found" | "rate_limited" | "too_large" | "quota_exceeded" | "internal";

// ---- client → hub ----
export type ClientMessage =
  | { t: "hello"; v: 1; id: string; spk: string }
  | { t: "auth"; sig: string }
  | { t: "send"; ref?: string; env: Envelope }
  | { t: "grant.add"; ref?: string; peer: string }
  | { t: "grant.remove"; ref?: string; peer: string }
  | { t: "grant.list"; ref?: string }
  | { t: "pair.open"; ref?: string; th: string; exp: number }
  | { t: "pair.close"; ref?: string; th: string }
  | { t: "pair.send"; ref?: string; th: string; env: Envelope }
  | { t: "mailbox.ack"; seqs: number[] }
  | { t: "push.register"; ref?: string; provider: PushProviderName; token: string }
  | { t: "push.unregister"; ref?: string }
  | { t: "retire"; ref?: string }
  | { t: "ping"; ref?: string }
  | { t: "enrol"; ref?: string; code: string }
  | { t: "device.register"; ref?: string; device: string; spk: string }
  | { t: "device.unregister"; ref?: string; device: string }
  | { t: "device.list"; ref?: string };

// ---- hub → client ----
export type ServerMessage =
  | { t: "challenge"; hub: string; nonce: string }
  | { t: "ready"; queued: number }
  | { t: "ack"; ref?: string; id: string; status: AckStatus }
  | { t: "ok"; ref?: string }
  | { t: "grants"; ref?: string; peers: string[] }
  | { t: "deliver"; env: Envelope; seq?: number }
  | { t: "presence"; peer: string; online: boolean }
  | { t: "pong"; ref?: string }
  | { t: "devices"; ref?: string; devices: string[] }
  | { t: "error"; ref?: string; code: HubErrorCode; message: string };

function bad(msg: string): never {
  throw new ProtocolError("invalid", msg);
}

function parseObject(raw: string): Record<string, unknown> {
  if (raw.length > HUB_MAX_FRAME_BYTES) throw new ProtocolError("too_large", "frame too large");
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    bad("frame is not JSON");
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) bad("frame must be an object");
  const m = o as Record<string, unknown>;
  if (typeof m.t !== "string") bad("missing t");
  if (m.ref !== undefined && (typeof m.ref !== "string" || !REF_RE.test(m.ref))) bad("bad ref");
  return m;
}

const onlyKeys = (m: Record<string, unknown>, ...allowed: string[]) => Object.keys(m).every((k) => k === "t" || k === "ref" || allowed.includes(k));

const isId = (x: unknown): x is string => typeof x === "string" && DEVICE_ID_RE.test(x);

export function parseClientMessage(raw: string): ClientMessage {
  const m = parseObject(raw);
  switch (m.t) {
    case "hello":
      if (m.v !== HUB_PROTOCOL_VERSION) bad("unsupported hub protocol version");
      if (!isId(m.id) || typeof m.spk !== "string" || !B64U_RE.test(m.spk)) bad("bad hello");
      break;
    case "auth":
      if (typeof m.sig !== "string" || !B64U_RE.test(m.sig)) bad("bad auth");
      break;
    case "send":
      m.env = validateEnvelope(m.env);
      break;
    case "grant.add":
    case "grant.remove":
      if (!isId(m.peer)) bad("bad peer");
      break;
    case "enrol":
      if (typeof m.code !== "string" || !TH_RE.test(m.code) || !onlyKeys(m, "code")) bad("bad enrol");
      break;
    case "device.register":
      if (!isId(m.device) || typeof m.spk !== "string" || !TH_RE.test(m.spk) || !onlyKeys(m, "device", "spk")) bad("bad device.register");
      break;
    case "device.unregister":
      if (!isId(m.device) || !onlyKeys(m, "device")) bad("bad device.unregister");
      break;
    case "device.list":
      if (!onlyKeys(m)) bad("bad device.list");
      break;
    case "grant.list":
    case "push.unregister":
    case "retire":
    case "ping":
      break;
    case "pair.open":
      if (typeof m.th !== "string" || !TH_RE.test(m.th) || typeof m.exp !== "number" || !Number.isSafeInteger(m.exp)) bad("bad pair.open");
      break;
    case "pair.close":
      if (typeof m.th !== "string" || !TH_RE.test(m.th)) bad("bad pair.close");
      break;
    case "pair.send":
      if (typeof m.th !== "string" || !TH_RE.test(m.th)) bad("bad pair.send");
      m.env = validateEnvelope(m.env);
      if ((m.env as Envelope).mode !== "sealed") bad("pair.send requires a sealed envelope");
      break;
    case "mailbox.ack":
      if (!Array.isArray(m.seqs) || m.seqs.length > 1000 || !m.seqs.every((s) => Number.isSafeInteger(s) && (s as number) > 0)) bad("bad seqs");
      break;
    case "push.register":
      if ((m.provider !== "fcm" && m.provider !== "apns") || typeof m.token !== "string" || m.token.length === 0 || m.token.length > 4096) {
        bad("bad push.register");
      }
      break;
    default:
      bad("unknown message type");
  }
  return m as unknown as ClientMessage;
}

/** Light validation of hub → client messages (the client does not trust the hub either). */
export function parseServerMessage(raw: string): ServerMessage {
  const m = parseObject(raw);
  switch (m.t) {
    case "challenge":
      if (typeof m.hub !== "string" || typeof m.nonce !== "string") bad("bad challenge");
      break;
    case "ready":
      if (typeof m.queued !== "number") bad("bad ready");
      break;
    case "ack":
      if (typeof m.id !== "string" || !["delivered", "queued", "offline", "duplicate"].includes(m.status as string)) bad("bad ack");
      break;
    case "grants":
      if (!Array.isArray(m.peers) || !m.peers.every(isId)) bad("bad grants");
      break;
    case "deliver":
      m.env = validateEnvelope(m.env);
      if (m.seq !== undefined && !(Number.isSafeInteger(m.seq) && (m.seq as number) > 0)) bad("bad seq");
      break;
    case "presence":
      if (!isId(m.peer) || typeof m.online !== "boolean") bad("bad presence");
      break;
    case "error":
      if (typeof m.code !== "string" || typeof m.message !== "string") bad("bad error");
      break;
    case "devices":
      if (!Array.isArray(m.devices) || !m.devices.every(isId)) bad("bad devices");
      break;
    case "ok":
    case "pong":
      break;
    default:
      bad("unknown message type");
  }
  return m as unknown as ServerMessage;
}
