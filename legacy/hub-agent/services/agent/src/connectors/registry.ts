import { assertSupportedSchema, schemaViolation, type Schema } from "@nexus/protocol";
import type { ConnectorSpec } from "../config.js";
import { redactValue } from "../security/redact.js";
import { builtinFactories } from "./builtin.js";
import { ConnectorError, type Connector, type ConnectorContext, type ConnectorFactory, type ConnectorMetadata } from "./types.js";

const MAX_DATA_BYTES = 64 * 1024;

/** What an action or query accepts when its connector declares nothing. */
export const NO_PARAMS: Schema = { type: "object", additionalProperties: false };

export class ConnectorRegistry {
  private readonly factories = new Map<string, ConnectorFactory>();
  private readonly connectors = new Map<string, Connector>();
  private readonly unsubs: (() => void)[] = [];

  constructor(private readonly ctx: ConnectorContext, factories: ConnectorFactory[] = builtinFactories()) {
    for (const f of factories) this.register(f);
  }

  register(f: ConnectorFactory): void {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(f.type)) throw new Error(`bad connector type ${f.type}`);
    this.factories.set(f.type, f);
  }

  load(specs: ConnectorSpec[]): void {
    for (const s of specs) {
      const f = this.factories.get(s.type);
      if (!f) throw new Error(`unknown connector type "${s.type}" (connector ${s.id})`);
      const c = f.create(s, this.ctx);
      for (const schema of [c.querySchema, ...c.actions.map((a) => a.paramsSchema)]) {
        if (!schema) continue;
        assertSupportedSchema(schema);
        if (schema.type !== "object" || schema.additionalProperties !== false) throw new Error(`connector ${s.id}: parameter schemas must be closed objects`);
      }
      this.connectors.set(s.id, c);
    }
  }

  get(id: unknown): Connector {
    const c = typeof id === "string" ? this.connectors.get(id) : undefined;
    if (!c) throw new ConnectorError("not_found", "unknown connector");
    return c;
  }

  list(): Connector[] {
    return [...this.connectors.values()];
  }

  metadata(c: Connector): ConnectorMetadata {
    return redactValue({
      id: c.id, type: c.type, title: c.title, readRole: c.readRole,
      ...(c.description ? { description: c.description } : {}),
      dashboards: c.dashboards(),
      actions: c.actions.map((a) => ({ name: a.name, title: a.title, minRole: a.minRole, destructive: !!a.destructive })),
    });
  }

  /** Reads and enforces the outbound rules: redaction + size cap. */
  async read(id: unknown, query: Record<string, unknown>): Promise<unknown> {
    const c = this.get(id);
    if (schemaViolation(query, c.querySchema ?? NO_PARAMS)) throw new ConnectorError("invalid", "this connector does not accept that query");
    return sanitize(await c.read(query));
  }

  /** Wires every connector's subscription into one sink (e.g. "connector.data" events). */
  startSubscriptions(sink: (connectorId: string, data: unknown) => void): void {
    for (const c of this.connectors.values()) {
      if (!c.subscribe) continue;
      this.unsubs.push(c.subscribe((d) => {
        try {
          sink(c.id, sanitize(d));
        } catch {
          // oversize updates are dropped; the app can still read() a snapshot
        }
      }));
    }
  }

  close(): void {
    for (const u of this.unsubs.splice(0)) u();
    for (const c of this.connectors.values()) c.close?.();
  }
}

export function sanitize(data: unknown): unknown {
  const red = redactValue(data);
  const size = Buffer.byteLength(JSON.stringify(red) ?? "null");
  if (size > MAX_DATA_BYTES) throw new ConnectorError("too_large", `connector data is ${size} bytes (limit ${MAX_DATA_BYTES})`);
  return red;
}

export { pickPath, transform } from "./transform.js";
