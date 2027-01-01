/**
 * Interfaces only (architecture-v2 §4, §8, §10b). Nothing here is implemented in phase P1.
 */

// ---------------------------------------------------------------- transport (§8)
export type TransportKind = "direct" | "relay";
export type TransportState = "connecting" | "ready" | "closed";

/** Carries end-to-end protocol envelopes. Pairing, sessions, dashboards and MCP do not know which kind is in use. */
export interface Transport<Envelope> {
  readonly kind: TransportKind;
  readonly state: TransportState;
  connect(): Promise<void>;
  send(envelope: Envelope): Promise<"delivered" | "queued" | "offline">;
  onEnvelope(listener: (envelope: Envelope) => void): () => void;
  close(): void;
}

// ---------------------------------------------------------------- connectors (§4)
export type FieldType = "string" | "number" | "integer" | "boolean" | "datetime";
export interface Field { name: string; type: FieldType }
export interface Dataset { id: string; title: string; fields: Field[]; refreshHintSeconds?: number }
export interface Query {
  dataset: string;
  select: string[];
  filter?: { field: string; op: string; value: unknown }[];
  groupBy?: string[];
  aggregates?: { field: string; fn: string; as: string }[];
  sort?: { field: string; dir: "asc" | "desc" }[];
  range?: { field: string; from?: string; to?: string };
  limit: number;
  cursor?: string;
}
export interface Rows { rows: Record<string, unknown>[]; nextCursor?: string; fetchedAt: number }
export interface ActionSpec { id: string; title: string; paramsSchema: Record<string, unknown> }

export type SourceState = "proposed" | "configured" | "tested" | "active" | "degraded" | "disabled" | "removed";

/** The only way a connector reaches the outside: bound by the Core to the configured hosts and paths. */
export interface ConnectorContext {
  secret(slot: string): Promise<string>;
  fetch(url: string, init?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<{ status: number; text(): Promise<string> }>;
  readFile(path: string, maxBytes: number): Promise<Uint8Array>;
}

export interface ConnectorInstance {
  describe(): Promise<Dataset[]>;
  query(q: Query, signal: AbortSignal): Promise<Rows>;
  actions?(): ActionSpec[];
  invoke?(actionId: string, params: Record<string, unknown>, idempotencyKey: string): Promise<unknown>;
  subscribe?(dataset: string, emit: () => void): () => void;
  health(): Promise<{ ok: boolean; code?: string }>;
  close(): Promise<void>;
}

export interface ConnectorType {
  manifest: { type: string; version: string; configSchema: Record<string, unknown>; secretSlots: string[] };
  open(config: Record<string, unknown>, context: ConnectorContext): Promise<ConnectorInstance>;
}

// ---------------------------------------------------------------- local authorization (§10b)
export type AiAccessLevel = "hidden" | "schema" | "aggregates" | "rows";

/** Authentication: who is asking. An MCP client can never be "admin". */
export type Principal =
  | { kind: "device"; id: string; role: "viewer" | "operator" | "admin" }
  | { kind: "mcp"; id: string; name: string }
  | { kind: "admin"; via: "passphrase" };

/** Authorization: what a principal may see of one source. */
export interface Grant { principal: string; source: string; level: AiAccessLevel; expiresAt?: number }

/** Approval: a single-use decision about one command. Never produced by an MCP principal. */
export interface Approval {
  commandId: string;
  paramsHash: string;
  approvedBy: Extract<Principal, { kind: "device" | "admin" }>;
  expiresAt: number;
}

/** Stored form of the admin passphrase: a salted scrypt hash, never the passphrase. */
export interface PassphraseVerifier { alg: "scrypt"; N: number; r: number; p: number; salt: string; hash: string }

export interface AdminAuthenticator {
  isSet(): boolean;
  set(passphrase: string): Promise<void>;
  /** Throttled: failures add delay. Implementations must not log or retain the argument. */
  verify(passphrase: string): Promise<boolean>;
}
