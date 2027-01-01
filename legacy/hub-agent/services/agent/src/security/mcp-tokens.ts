/**
 * Limited tokens for MCP clients (architecture-v2 §10b). A token names a role; no role contains any
 * administrative permission, and nothing authenticated by such a token can create or change tokens.
 * Only the SHA-256 of a token is stored.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type McpPermission = "metadata" | "read" | "write" | "refresh" | "values";
export type McpRole = "observer" | "reader" | "editor";
export const MCP_ROLES: Record<McpRole, McpPermission[]> = {
  observer: ["metadata"],
  reader: ["metadata", "read"],
  editor: ["metadata", "read", "write", "refresh"],
};
const DAY = 24 * 3600;
export const MCP_TOKEN_MAX_SEC = 90 * DAY;
/** A token that may see values is short-lived. */
export const MCP_VALUES_MAX_SEC = DAY;
const MAX_TOKENS = 32;

export interface McpTokenRecord {
  id: string;
  name: string;
  role: McpRole;
  permissions: McpPermission[];
  hash: string;
  createdAt: number;
  expiresAt: number;
}
export type PublicMcpToken = Omit<McpTokenRecord, "hash">;

export interface TokenStore {
  data: { mcpTokens?: McpTokenRecord[] };
  save(): void;
}

const hashOf = (token: string) => createHash("sha256").update(token).digest();

export class McpTokens {
  constructor(private readonly store: TokenStore, private readonly nowMs: () => number = Date.now) {}

  private now(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  create(p: { name: unknown; role: unknown; values?: unknown; ttlSec?: unknown }): { token: string; record: PublicMcpToken } {
    if (typeof p.name !== "string" || !/^[\w .-]{1,40}$/.test(p.name)) throw new Error("name must be 1 to 40 letters, digits, spaces, dots or dashes");
    if (typeof p.role !== "string" || !Object.hasOwn(MCP_ROLES, p.role)) throw new Error("role must be observer, reader or editor");
    if (p.values !== undefined && typeof p.values !== "boolean") throw new Error("values must be true or false");
    const max = p.values ? MCP_VALUES_MAX_SEC : MCP_TOKEN_MAX_SEC;
    const ttl = p.ttlSec === undefined ? (p.values ? 3600 : 30 * DAY) : p.ttlSec;
    if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 60 || ttl > max) throw new Error(`ttlSec must be 60 to ${max}`);
    const list = (this.store.data.mcpTokens ?? []).filter((t) => t.expiresAt > this.now());
    if (list.length >= MAX_TOKENS) throw new Error("too many tokens; revoke one first");
    const role = p.role as McpRole;
    const token = `nxm_${randomBytes(32).toString("base64url")}`;
    const record: McpTokenRecord = {
      id: `mcp_${randomBytes(6).toString("hex")}`, name: p.name, role,
      permissions: [...MCP_ROLES[role], ...(p.values ? (["values"] as const) : [])],
      hash: hashOf(token).toString("base64url"), createdAt: this.now(), expiresAt: this.now() + ttl,
    };
    this.store.data.mcpTokens = [...list, record];
    this.store.save();
    return { token, record: publicOf(record) };
  }

  /** Returns a copy, so a caller cannot widen the stored permissions. */
  authenticate(token: string): PublicMcpToken | undefined {
    if (!/^nxm_[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const h = hashOf(token);
    const found = (this.store.data.mcpTokens ?? []).find((t) => timingSafeEqual(Buffer.from(t.hash, "base64url"), h));
    return found && found.expiresAt > this.now() ? publicOf(found) : undefined;
  }

  revoke(id: string): boolean {
    const before = this.store.data.mcpTokens ?? [];
    this.store.data.mcpTokens = before.filter((t) => t.id !== id);
    this.store.save();
    return this.store.data.mcpTokens.length !== before.length;
  }

  list(): PublicMcpToken[] {
    return (this.store.data.mcpTokens ?? []).map(publicOf);
  }
}

function publicOf({ hash: _h, ...rest }: McpTokenRecord): PublicMcpToken {
  return { ...rest, permissions: [...rest.permissions] };
}
