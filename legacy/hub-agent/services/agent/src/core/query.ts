/**
 * The query engine: structured data in, bounded rows out. No SQL, no expressions, no script.
 * The query has already passed `validateDocument("query", …)`; this checks it against the real fields.
 */
import type { Field, FieldType } from "@nexus/protocol";
import { ConnectorError } from "../connectors/types.js";
import type { Cell, Row, Table } from "./tabular.js";

export interface QueryDoc {
  dataset: string;
  select: string[];
  filter?: { field: string; op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte" | "in" | "contains"; value: unknown }[];
  groupBy?: string[];
  aggregates?: { field: string; fn: "sum" | "avg" | "min" | "max" | "count"; as: string }[];
  sort?: { field: string; dir: "asc" | "desc" }[];
  range?: { field: string; preset: "24h" | "7d" | "30d" | "90d" | "1y" | "all" };
  limit?: number;
}

export interface QueryResult {
  fields: Field[];
  rows: Row[];
  truncated: boolean;
  /** Groups left out because they were too small to show (aggregate access only). */
  suppressed?: number;
}

export const QUERY_LIMITS = { defaultRows: 100, maxRows: 1000, maxBytes: 256 * 1024 } as const;
const PRESET_DAYS = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 } as const;

const bad = (m: string) => new ConnectorError("invalid", m);
const NUMERIC = new Set<FieldType>(["integer", "number"]);

function comparable(v: Cell, type: FieldType): number | string | undefined {
  if (v === null) return undefined;
  if (type === "datetime") return Date.parse(String(v));
  return typeof v === "boolean" ? Number(v) : v;
}
const order = (a: number | string, b: number | string): number => (a < b ? -1 : a > b ? 1 : 0);

function matches(v: Cell, type: FieldType, op: string, wanted: unknown): boolean {
  const same = (x: unknown) => (type === "datetime" && typeof x === "string" && v !== null ? Date.parse(String(v)) === Date.parse(x) : v === x);
  switch (op) {
    case "eq": return same(wanted);
    case "neq": return !same(wanted);
    case "in": return (wanted as unknown[]).some(same);
    case "contains": return typeof v === "string" && typeof wanted === "string" && v.includes(wanted);
    default: {
      const a = comparable(v, type);
      const b = type === "datetime" && typeof wanted === "string" ? Date.parse(wanted) : wanted;
      if (a === undefined || typeof a !== typeof b || Number.isNaN(b)) return false;
      const c = order(a, b as number | string);
      return op === "lt" ? c < 0 : op === "lte" ? c <= 0 : op === "gt" ? c > 0 : c >= 0;
    }
  }
}

function aggregate(fn: string, type: FieldType, values: Cell[]): Cell {
  const present = values.filter((v) => v !== null);
  if (fn === "count") return present.length;
  if (present.length === 0) return null;
  if (fn === "sum" || fn === "avg") {
    const sum = (present as number[]).reduce((a, b) => a + b, 0);
    return fn === "sum" ? sum : sum / present.length;
  }
  return present.reduce((best, v) => {
    const c = order(comparable(v, type)!, comparable(best, type)!);
    return (fn === "min" ? c < 0 : c > 0) ? v : best;
  });
}

export interface RunOptions {
  nowMs: number;
  /** Aggregate-only access: no single rows, no min/max, and no group smaller than this. */
  minGroup?: number;
}

export function runQuery(table: Table, q: QueryDoc, opts: RunOptions): QueryResult {
  const types = new Map(table.fields.map((f) => [f.name, f.type]));
  const typeOf = (name: string): FieldType => {
    const t = types.get(name);
    if (!t) throw bad("the query names a field this dataset does not have");
    return t;
  };
  for (const f of q.select) typeOf(f);
  const selected = new Set(q.select);
  const listed = (name: string) => {
    if (!selected.has(name)) throw bad("every field used must be listed in select");
    return typeOf(name);
  };
  const groupBy = q.groupBy ?? [];
  const aggregates = q.aggregates ?? [];
  const grouped = groupBy.length > 0 || aggregates.length > 0;
  if (opts.minGroup !== undefined) {
    if (aggregates.length === 0) throw new ConnectorError("forbidden", "this access level allows aggregates only");
    if (aggregates.some((a) => a.fn === "min" || a.fn === "max")) throw new ConnectorError("forbidden", "min and max show single values; not allowed at this access level");
  }
  for (const a of aggregates) {
    const t = listed(a.field);
    if ((a.fn === "sum" || a.fn === "avg") && !NUMERIC.has(t)) throw bad("sum and avg need a number field");
    if ((a.fn === "min" || a.fn === "max") && !NUMERIC.has(t) && t !== "datetime") throw bad("min and max need a number or datetime field");
  }

  let rows = table.rows;
  const range = q.range;
  if (range && range.preset !== "all") {
    if (listed(range.field) !== "datetime") throw bad("a time range needs a datetime field");
    const from = opts.nowMs - PRESET_DAYS[range.preset] * 86_400_000;
    rows = rows.filter((r) => { const t = Date.parse(String(r[range.field])); return t >= from && t <= opts.nowMs; });
  }
  for (const f of q.filter ?? []) {
    const t = listed(f.field);
    rows = rows.filter((r) => matches(r[f.field] ?? null, t, f.op, f.value));
  }

  let fields: Field[];
  let out: Row[];
  let suppressed = 0;
  if (grouped) {
    const groups = new Map<string, Row[]>();
    for (const g of groupBy) listed(g);
    if (groupBy.length === 0) groups.set("[]", rows);
    else {
      for (const r of rows) {
        const key = JSON.stringify(groupBy.map((g) => r[g] ?? null));
        const at = groups.get(key);
        if (at) at.push(r);
        else groups.set(key, [r]);
      }
    }
    fields = [
      ...groupBy.map((name) => ({ name, type: typeOf(name) })),
      ...aggregates.map((a): Field => ({ name: a.as, type: a.fn === "count" ? "integer" : a.fn === "min" || a.fn === "max" ? typeOf(a.field) : "number" })),
    ];
    out = [];
    for (const members of groups.values()) {
      if (opts.minGroup !== undefined && members.length < opts.minGroup) { suppressed++; continue; }
      const row: Row = {};
      for (const g of groupBy) row[g] = members[0]![g] ?? null;
      for (const a of aggregates) {
        const values = members.map((r) => r[a.field] ?? null);
        const present = values.filter((v) => v !== null).length;
        row[a.as] = opts.minGroup !== undefined && present < opts.minGroup ? null : aggregate(a.fn, typeOf(a.field), values);
      }
      out.push(row);
    }
  } else {
    fields = q.select.map((name) => ({ name, type: typeOf(name) }));
    out = rows.map((r) => Object.fromEntries(q.select.map((name) => [name, r[name] ?? null])));
  }

  const sort = (q.sort ?? []).map((s) => {
    const f = fields.find((x) => x.name === s.field);
    if (!f) throw bad("sort names a column the result does not have");
    return { ...s, type: f.type };
  });
  if (sort.length > 0) {
    out.sort((a, b) => {
      for (const s of sort) {
        const x = comparable(a[s.field] ?? null, s.type);
        const y = comparable(b[s.field] ?? null, s.type);
        if (x === y) continue;
        if (x === undefined) return 1; // empty values last in either direction
        if (y === undefined) return -1;
        return s.dir === "asc" ? order(x, y) : order(y, x);
      }
      return 0;
    });
  }

  const limit = Math.min(q.limit ?? QUERY_LIMITS.defaultRows, QUERY_LIMITS.maxRows);
  let truncated = out.length > limit;
  const kept: Row[] = [];
  let bytes = 0;
  for (const r of out.slice(0, limit)) {
    bytes += Buffer.byteLength(JSON.stringify(r));
    if (bytes > QUERY_LIMITS.maxBytes) { truncated = true; break; }
    kept.push(r);
  }
  return { fields, rows: kept, truncated, ...(opts.minGroup !== undefined ? { suppressed } : {}) };
}
