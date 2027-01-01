/**
 * What an MCP client may see of each source (architecture-v2 §10). The default is "schema": names and
 * types, never values. Anything more is given per client and per source, expires, and can only be set
 * by a paired admin device or with the admin passphrase. Nothing reachable by an MCP client calls this.
 */
import type { AiAccessLevel, Grant } from "@nexus/protocol";

export const AI_LEVELS: AiAccessLevel[] = ["hidden", "schema", "aggregates", "rows"];
const DEFAULT_RAISED_SEC = 3600;
const MAX_SEC = 30 * 24 * 3600;
/** A grant that exposes values may not last longer than this. */
export const MAX_VALUES_SEC = 24 * 3600;
const MAX_GRANTS = 256;

export interface GrantStore {
  data: { grants?: Grant[] };
  save(): void;
}

export class GrantError extends Error {
  constructor(readonly code: "invalid" | "not_found" | "busy", message: string) {
    super(message);
  }
}

export class Grants {
  constructor(
    private readonly store: GrantStore,
    private readonly known: { principal(id: string): boolean; source(id: string): boolean },
    private readonly nowMs: () => number = Date.now,
  ) {}

  private now(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  private live(): Grant[] {
    const now = this.now();
    return (this.store.data.grants ?? []).filter((g) => g.expiresAt === undefined || g.expiresAt > now);
  }

  set(p: { principal: unknown; source: unknown; level: unknown; expiresInSec?: unknown }): Grant {
    if (typeof p.principal !== "string" || !this.known.principal(p.principal)) throw new GrantError("not_found", "unknown MCP client");
    if (typeof p.source !== "string" || !this.known.source(p.source)) throw new GrantError("not_found", "unknown source");
    if (typeof p.level !== "string" || !(AI_LEVELS as string[]).includes(p.level)) throw new GrantError("invalid", "unknown access level");
    const level = p.level as AiAccessLevel;
    const values = level === "aggregates" || level === "rows";
    const max = values ? MAX_VALUES_SEC : MAX_SEC;
    const ttl = p.expiresInSec === undefined ? (values ? DEFAULT_RAISED_SEC : undefined) : p.expiresInSec;
    if (ttl !== undefined && (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 60 || ttl > max)) throw new GrantError("invalid", `expiresInSec must be 60 to ${max}`);
    const others = this.live().filter((g) => g.principal !== p.principal || g.source !== p.source);
    if (others.length >= MAX_GRANTS) throw new GrantError("busy", "too many grants");
    const grant: Grant = { principal: p.principal, source: p.source, level, ...(ttl === undefined ? {} : { expiresAt: this.now() + ttl }) };
    this.store.data.grants = [...others, grant];
    this.store.save();
    return { ...grant };
  }

  level(principal: string, source: string): AiAccessLevel {
    return this.live().find((g) => g.principal === principal && g.source === source)?.level ?? "schema";
  }

  list(): Grant[] {
    return this.live().map((g) => ({ ...g }));
  }

  /**
   * A source that is removed, disabled or re-configured loses its grants, so nothing comes back by
   * itself. `keepHidden` keeps restrictions: dropping them would widen access to the default.
   */
  dropSource(source: string, keepHidden = false): void {
    this.store.data.grants = (this.store.data.grants ?? []).filter((g) => g.source !== source || (keepHidden && g.level === "hidden"));
    this.store.save();
  }

  dropPrincipal(principal: string): void {
    this.store.data.grants = (this.store.data.grants ?? []).filter((g) => g.principal !== principal);
    this.store.save();
  }
}
