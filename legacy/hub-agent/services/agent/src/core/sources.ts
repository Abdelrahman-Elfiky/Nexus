/**
 * Source lifecycle and access (architecture-v2 §4, §10).
 *
 *   proposed → configured → tested → active ⇄ degraded → disabled → removed
 *
 * The Core, not the connector, does permission checks, redaction, limits, retries and audit. Nothing
 * here is reachable by a remote device or an MCP client in phase P2: the owner drives it from the CLI.
 */
import { validateDocument, type AiAccessLevel, type ConnectorContext, type Contracts, type Dataset, type SourceState } from "@nexus/protocol";
import { ConnectorError } from "../connectors/types.js";
import type { ProjectGuard } from "../security/paths.js";
import { redactString, REDACTED } from "../security/redact.js";
import type { SecretStore } from "../secrets.js";
import { checkSourceType, configViolation, SOURCE_TYPES, type SourceType, type TableInstance } from "./connectors.js";
import { guardedRead } from "./files.js";
import { checkSourceUrl, guardedGet, type Resolver } from "./net.js";
import { runQuery, type QueryDoc, type QueryResult } from "./query.js";
import type { CoreStore } from "./store.js";
import type { Table } from "./tabular.js";

export interface FieldPolicy {
  /** Never shown to anyone as a value. */
  masked: string[];
  /** Shown to the owner's devices although the name looks like a secret. */
  shown: string[];
  /** Invisible to MCP clients, names included. */
  hidden: string[];
}

export interface SourceRecord {
  id: string;
  type: string;
  title: string;
  state: Exclude<SourceState, "removed">;
  config: Record<string, unknown>;
  policy: FieldPolicy;
  /** Consecutive failures, and the time before which the source is not contacted again. */
  failures: number;
  retryAt: number;
  lastError?: string;
}

export interface SourceDeps {
  store: CoreStore;
  secrets: SecretStore;
  guard: ProjectGuard;
  contracts: Contracts;
  nowMs?: () => number;
  audit?: (action: string, detail: Record<string, string>) => void;
  resolve?: Resolver;
  types?: readonly SourceType[];
  /** Ends permissions on a source. "values" keeps restrictions ("hidden"). */
  resetAccess?: (source: string, what: "all" | "values") => void;
  /** Ids already taken elsewhere (connectors from agent.json). */
  reserved?: (id: string) => boolean;
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** Field names that look like credentials are masked unless the owner explicitly shows them. */
const SECRET_NAME_RE = /(?:pass(?:word|wd)?|secret|token|api[_.-]?key|apikey|private[_.-]?key|credentials?|authorization|cookie)$/i;
export const MIN_GROUP = 5;
const MAX_SOURCES = 100;

export class SourceService {
  private readonly types = new Map<string, SourceType>();
  private readonly inflight = new Map<string, Promise<Table>>();
  private readonly now: () => number;

  constructor(private readonly d: SourceDeps) {
    this.now = d.nowMs ?? Date.now;
    for (const t of [...SOURCE_TYPES, ...(d.types ?? [])]) {
      checkSourceType(t);
      this.types.set(t.manifest.type, t);
    }
  }

  private audit(action: string, id: string, detail: Record<string, string> = {}): void {
    this.d.audit?.(action, { source: id, ...detail });
  }

  has(id: string): boolean {
    return this.d.store.get("source", id) !== undefined;
  }

  get(id: string): SourceRecord {
    const s = this.d.store.get<SourceRecord>("source", id);
    if (!s) throw new ConnectorError("not_found", "unknown source");
    return s;
  }

  list(): SourceRecord[] {
    return this.d.store.list<SourceRecord>("source");
  }

  private save(s: SourceRecord): SourceRecord {
    this.d.store.put("source", s.id, s);
    return s;
  }

  private type(name: string): SourceType {
    const t = this.types.get(name);
    if (!t) throw new ConnectorError("invalid", "unknown source type");
    return t;
  }

  private checkConfig(type: SourceType, config: Record<string, unknown>): void {
    const bad = configViolation(type, config);
    if (bad) throw new ConnectorError("invalid", `invalid ${type.manifest.type} configuration at ${bad}`);
    // Refused when configured, not only when first used.
    if (typeof config.url === "string") checkSourceUrl(config.url, config.allowPrivate === true);
    if (typeof config.project === "string") this.d.guard.resolve(config.project, config.path);
  }

  add(p: { id: string; type: string; title?: string; config: Record<string, unknown> }): SourceRecord {
    if (!ID_RE.test(p.id)) throw new ConnectorError("invalid", "source id: lower-case letters, digits, - and _");
    if (this.has(p.id) || this.d.reserved?.(p.id)) throw new ConnectorError("invalid", "that id is already in use");
    if (this.list().length >= MAX_SOURCES) throw new ConnectorError("too_large", "too many sources");
    const type = this.type(p.type);
    this.checkConfig(type, p.config);
    this.d.resetAccess?.(p.id, "all"); // never inherit what an earlier source of this name was granted
    const s = this.save({ id: p.id, type: p.type, title: (p.title ?? p.id).slice(0, 120), state: "configured", config: p.config, policy: { masked: [], shown: [], hidden: [] }, failures: 0, retryAt: 0 });
    this.audit("source.add", s.id, { type: s.type });
    return s;
  }

  /** A new configuration forgets the credentials, so they can never follow a source to another host. */
  async reconfigure(id: string, config: Record<string, unknown>): Promise<SourceRecord> {
    const s = this.get(id);
    this.checkConfig(this.type(s.type), config);
    this.d.resetAccess?.(id, "values"); // first: the grant was for the old data
    await this.forgetSecrets(s);
    this.audit("source.reconfigure", id);
    const { lastError: _e, ...rest } = s;
    return this.save({ ...rest, config, state: "configured", failures: 0, retryAt: 0 });
  }

  private ref(id: string, slot: string): string {
    return `source.${id}.${slot}`;
  }

  async setSecret(id: string, slot: string, value: string): Promise<void> {
    const s = this.get(id);
    if (!this.type(s.type).manifest.secretSlots.includes(slot)) throw new ConnectorError("invalid", "this source has no such secret");
    // A header value: no line breaks or other control characters.
    if (value.length < 4 || value.length > 4096 || /[^\x20-\x7e]/.test(value)) throw new ConnectorError("invalid", "secret must be 4 to 4096 printable characters");
    await this.d.secrets.set(this.ref(id, slot), value);
    this.audit("source.secret", id, { slot });
  }

  private async forgetSecrets(s: SourceRecord): Promise<void> {
    for (const slot of this.types.get(s.type)?.manifest.secretSlots ?? []) await this.d.secrets.delete(this.ref(s.id, slot));
  }

  private context(s: SourceRecord): ConnectorContext {
    const c = s.config;
    return {
      secret: async (slot) => {
        const v = this.type(s.type).manifest.secretSlots.includes(slot) ? await this.d.secrets.get(this.ref(s.id, slot)) : undefined;
        if (!v) throw new ConnectorError("unavailable", "the source credential is not set on this computer");
        return v;
      },
      fetch: async (url, init) => {
        if (typeof c.url !== "string") throw new ConnectorError("forbidden", "this source has no network access");
        if (init?.method && init.method !== "GET") throw new ConnectorError("forbidden", "sources are read with GET only");
        const res = await guardedGet({
          url: c.url, allowPrivate: c.allowPrivate === true, timeoutMs: typeof c.timeoutMs === "number" ? c.timeoutMs : 10_000,
          maxBytes: 5 * 1024 * 1024, ...(this.d.resolve ? { resolve: this.d.resolve } : {}),
        }, url, init?.headers);
        return { status: res.status, text: async () => res.body.toString("utf8") };
      },
      readFile: async (path, maxBytes) => {
        if (typeof c.project !== "string" || path !== c.path) throw new ConnectorError("forbidden", "this source may read only its configured file");
        return guardedRead(this.d.guard, c.project, path, maxBytes);
      },
    };
  }

  private open(s: SourceRecord): Promise<TableInstance> {
    return this.type(s.type).open(s.config, this.context(s));
  }

  /** Error text never repeats source content: only our own messages pass. */
  private failure(s: SourceRecord, e: unknown): ConnectorError {
    const err = e instanceof ConnectorError ? e : new ConnectorError("unavailable", "the source could not be read");
    const failures = s.failures + 1;
    this.save({ ...s, state: s.state === "active" ? "degraded" : s.state, failures, retryAt: this.now() + Math.min(2 ** failures * 1000, 60_000), lastError: err.message });
    this.audit("source.error", s.id, { code: err.code });
    return err;
  }

  private recovered(s: SourceRecord, state: SourceRecord["state"]): SourceRecord {
    const { lastError: _e, ...rest } = s;
    return this.save({ ...rest, state, failures: 0, retryAt: 0 });
  }

  /** Contacts the source once. Success is the only way to `tested`. */
  async test(id: string): Promise<{ source: SourceRecord; datasets: Dataset[] }> {
    const s = this.get(id);
    try {
      const instance = await this.open(s);
      try {
        const datasets = await instance.describe();
        this.audit("source.test", id, { result: "ok" });
        const next = s.state === "active" || s.state === "degraded" ? "active" : s.state === "disabled" ? "disabled" : "tested";
        return { source: this.recovered(s, next), datasets };
      } finally {
        await instance.close();
      }
    } catch (e) {
      throw this.failure(s, e);
    }
  }

  enable(id: string): SourceRecord {
    const s = this.get(id);
    if (s.state === "active" || s.state === "degraded") return s;
    if (s.state !== "tested" && s.state !== "disabled") throw new ConnectorError("invalid", "test the source before enabling it");
    this.audit("source.enable", id);
    return this.save({ ...s, state: "active", failures: 0, retryAt: 0 });
  }

  disable(id: string): SourceRecord {
    const s = this.get(id);
    this.d.resetAccess?.(id, "values"); // enabling again does not bring a grant back
    this.audit("source.disable", id);
    return this.save({ ...s, state: "disabled" });
  }

  /** Removal deletes the source's credentials too. The caller drops its grants. */
  async remove(id: string): Promise<void> {
    const s = this.get(id);
    this.d.resetAccess?.(id, "all"); // first, so a failure part-way leaves less access, not more
    await this.forgetSecrets(s);
    this.d.store.delete("source", id);
    this.audit("source.remove", id);
  }

  setPolicy(id: string, policy: Partial<FieldPolicy>): SourceRecord {
    const s = this.get(id);
    const merged = { ...s.policy, ...policy };
    for (const list of [merged.masked, merged.shown, merged.hidden]) {
      if (!Array.isArray(list) || list.length > 100 || !list.every((f) => typeof f === "string" && /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(f))) throw new ConnectorError("invalid", "field names only");
    }
    this.audit("source.policy", id);
    return this.save({ ...s, policy: merged });
  }

  private async load(s: SourceRecord): Promise<Table> {
    if (s.state !== "active" && s.state !== "degraded") throw new ConnectorError("unavailable", "the source is not enabled");
    if (this.now() < s.retryAt) throw new ConnectorError("unavailable", s.lastError ?? "waiting before the next attempt");
    // Identical requests that arrive together contact the source once.
    let running = this.inflight.get(s.id);
    if (!running) {
      running = (async () => {
        try {
          const instance = await this.open(s);
          try {
            const table = await instance.table("data");
            if (s.failures > 0 || s.state === "degraded") this.recovered(this.get(s.id), "active");
            return table;
          } finally {
            await instance.close();
          }
        } catch (e) {
          throw this.failure(this.get(s.id), e);
        } finally {
          this.inflight.delete(s.id);
        }
      })();
      this.inflight.set(s.id, running);
    }
    return running;
  }

  private parse(query: unknown): QueryDoc {
    const v = validateDocument("query", JSON.stringify(query) ?? "", this.d.contracts);
    if (!v.ok) throw new ConnectorError("invalid", `invalid query: ${v.reason} at ${v.path}`);
    const q = v.value as unknown as QueryDoc;
    if (q.dataset !== "data") throw new ConnectorError("not_found", "unknown dataset");
    return q;
  }

  private isMasked(s: SourceRecord, field: string): boolean {
    return s.policy.masked.includes(field) || (SECRET_NAME_RE.test(field) && !s.policy.shown.includes(field));
  }

  /** The source's own credential must not come back in data, whatever the source echoes. */
  private async scrubbers(s: SourceRecord): Promise<string[]> {
    const out: string[] = [];
    for (const slot of this.type(s.type).manifest.secretSlots) {
      const v = await this.d.secrets.get(this.ref(s.id, slot));
      if (v) out.push(v, ...v.split(" ").filter((p) => p.length >= 8));
    }
    return out;
  }

  private async run(s: SourceRecord, q: QueryDoc, table: Table, minGroup?: number): Promise<QueryResult> {
    const secrets = await this.scrubbers(s);
    // Masking happens before filtering and aggregation, so a masked value cannot be probed for.
    const rows = table.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
      if (v === null) return [k, v];
      if (this.isMasked(s, k)) return [k, REDACTED];
      return [k, typeof v === "string" ? secrets.reduce((t, x) => t.split(x).join(REDACTED), v) : v];
    })));
    const fields = table.fields.map((f) => (this.isMasked(s, f.name) ? { ...f, type: "string" as const } : f));
    return runQuery({ fields, rows }, q, { nowMs: this.now(), ...(minGroup !== undefined ? { minGroup } : {}) });
  }

  /**
   * For the owner (the CLI now, paired devices in P5). Ordinary values are returned exactly: pattern
   * redaction would corrupt ids and hashes on a dashboard (gap G7). Secret-named fields are masked.
   */
  async query(id: string, query: unknown): Promise<QueryResult> {
    const s = this.get(id);
    const q = this.parse(query);
    return this.run(s, q, await this.load(s));
  }

  /** What an MCP client is told exists. Hidden sources are not listed. */
  listForAi(level: (id: string) => AiAccessLevel): { id: string; title: string; type: string; state: string }[] {
    return this.list().filter((s) => level(s.id) !== "hidden").map((s) => ({ id: s.id, title: redactString(s.title), type: s.type, state: s.state }));
  }

  /**
   * Reads, then looks again: a grant revoked, or a source disabled, removed or changed while the
   * source was being read, means nothing is returned. `level` is therefore asked twice.
   */
  private async loadForAi(id: string, level: () => AiAccessLevel, allowed: (l: AiAccessLevel) => void): Promise<{ s: SourceRecord; table: Table; level: AiAccessLevel }> {
    const before = this.get(id);
    allowed(level());
    const table = await this.load(before);
    const s = this.get(id);
    const now = level();
    allowed(now);
    if (s.state !== "active" && s.state !== "degraded") throw new ConnectorError("unavailable", "the source is not enabled");
    if (JSON.stringify(s.config) !== JSON.stringify(before.config)) throw new ConnectorError("unavailable", "the source changed while it was read");
    return { s, table, level: now };
  }

  /** What an MCP client may learn: names and types at most. */
  async describeForAi(id: string, level: () => AiAccessLevel): Promise<{ id: string; title: string; type: string; state: string; datasets: Dataset[] }> {
    const { s, table } = await this.loadForAi(id, level, (l) => {
      if (l === "hidden") throw new ConnectorError("not_found", "unknown source");
    });
    const fields = table.fields.filter((f) => !s.policy.hidden.includes(f.name)).map((f) => ({ name: redactString(f.name), type: f.type }));
    return { id: s.id, title: redactString(s.title), type: s.type, state: s.state, datasets: [{ id: "data", title: "Data", fields }] };
  }

  /** Values for an MCP client, only with a grant; always pattern-redacted on the way out. */
  async queryForAi(id: string, level: () => AiAccessLevel, query: unknown): Promise<QueryResult> {
    const q = this.parse(query);
    const single = !q.aggregates?.length;
    const { s, table, level: granted } = await this.loadForAi(id, level, (l) => {
      if (l === "hidden") throw new ConnectorError("not_found", "unknown source");
      if (l === "schema" || (l === "aggregates" && single)) throw new ConnectorError("forbidden", "permission_required: this client may not read these values");
    });
    // Hidden fields do not exist for this client, so naming one is "unknown field".
    const visible: Table = { fields: table.fields.filter((f) => !s.policy.hidden.includes(f.name)), rows: table.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !s.policy.hidden.includes(k)))) };
    // The number of suppressed groups would tell whether a small group exists, so it stays here.
    const { suppressed: _n, ...result } = await this.run(s, q, visible, granted === "aggregates" ? MIN_GROUP : undefined);
    for (const row of result.rows) for (const [k, v] of Object.entries(row)) if (typeof v === "string") row[k] = redactString(v);
    return result;
  }
}
