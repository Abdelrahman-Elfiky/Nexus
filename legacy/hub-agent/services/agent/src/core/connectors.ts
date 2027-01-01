/**
 * The release-1 source connector types: `file` (JSON/CSV) and `http-json`. A connector reaches files
 * and the network only through the context the Core gives it, bound to what the owner configured.
 */
import type { ConnectorContext, ConnectorInstance, ConnectorType, Dataset, Query, Rows } from "@nexus/protocol";
import { assertSupportedSchema, schemaViolation, type Schema } from "@nexus/protocol";
import { ConnectorError } from "../connectors/types.js";
import { parseCsvTable, parseJsonTable, type Table } from "./tabular.js";

export const SOURCE_LIMITS = { fileBytes: 5 * 1024 * 1024, responseBytes: 5 * 1024 * 1024 } as const;

/** Release 1 connectors serve whole tables; the Core does the querying. */
export interface TableInstance extends ConnectorInstance {
  table(dataset: string): Promise<Table>;
}
export interface SourceType extends ConnectorType {
  open(config: Record<string, unknown>, context: ConnectorContext): Promise<TableInstance>;
}

const text = (maxLength: number): Schema => ({ type: "string", minLength: 1, maxLength });
const object = (properties: Record<string, Schema>, required: string[]): Schema => ({ type: "object", additionalProperties: false, properties, required });

export function tableInstance(load: () => Promise<Table>): TableInstance {
  const only = (dataset: string) => {
    if (dataset !== "data") throw new ConnectorError("not_found", "unknown dataset");
  };
  return {
    async table(dataset) {
      only(dataset);
      return load();
    },
    async describe(): Promise<Dataset[]> {
      return [{ id: "data", title: "Data", fields: (await load()).fields }];
    },
    async query(q: Query): Promise<Rows> {
      only(q.dataset);
      const t = await load();
      return { rows: t.rows.slice(0, q.limit), fetchedAt: Date.now() };
    },
    async health() {
      try {
        await load();
        return { ok: true };
      } catch (e) {
        return { ok: false, code: e instanceof ConnectorError ? e.code : "unavailable" };
      }
    },
    async close() {},
  };
}

const fileType: SourceType = {
  manifest: {
    type: "file", version: "1",
    configSchema: object({ project: text(32), path: text(1024), format: { type: "string", enum: ["json", "csv"] }, records: text(200) }, ["project", "path", "format"]),
    secretSlots: [],
  },
  async open(config, ctx) {
    const c = config as { path: string; format: "json" | "csv"; records?: string };
    return tableInstance(async () => {
      const bytes = Buffer.from(await ctx.readFile(c.path, SOURCE_LIMITS.fileBytes));
      return c.format === "csv" ? parseCsvTable(bytes) : parseJsonTable(bytes, c.records);
    });
  },
};

const httpJsonType: SourceType = {
  manifest: {
    type: "http-json", version: "1",
    configSchema: object({
      url: text(2048), records: text(200), headerName: { type: "string", pattern: "^[A-Za-z0-9-]{1,64}$" },
      allowPrivate: { type: "boolean" }, timeoutMs: { type: "integer", minimum: 500, maximum: 30_000 },
    }, ["url"]),
    /** Sent as the value of `headerName`. */
    secretSlots: ["header"],
  },
  async open(config, ctx) {
    const c = config as { url: string; records?: string; headerName?: string };
    return tableInstance(async () => {
      const headers: Record<string, string> = { accept: "application/json" };
      if (c.headerName) headers[c.headerName] = await ctx.secret("header");
      const res = await ctx.fetch(c.url, { headers });
      if (res.status < 200 || res.status >= 300) throw new ConnectorError("unavailable", `source returned HTTP ${res.status}`);
      return parseJsonTable(Buffer.from(await res.text(), "utf8"), c.records);
    });
  },
};

export const SOURCE_TYPES: readonly SourceType[] = [fileType, httpJsonType];

export function checkSourceType(t: SourceType): void {
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(t.manifest.type)) throw new Error(`bad source type ${t.manifest.type}`);
  assertSupportedSchema(t.manifest.configSchema);
  for (const s of t.manifest.secretSlots) if (!/^[a-z][a-z0-9-]{0,15}$/.test(s)) throw new Error(`bad secret slot ${s}`);
}

export function configViolation(t: SourceType, config: unknown): string | undefined {
  return schemaViolation(config, t.manifest.configSchema);
}
