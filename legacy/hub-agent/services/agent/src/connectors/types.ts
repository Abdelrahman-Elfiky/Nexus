import type { Schema } from "@nexus/protocol";
import type { ConnectorSpec } from "../config.js";
import type { ApprovalMode } from "../security/approvals.js";
import type { ProjectGuard } from "../security/paths.js";
import type { Role } from "../security/roles.js";
import type { SecretStore } from "../secrets.js";

/**
 * Dashboard connector architecture.
 *
 * A connector is a data source + actions that the agent exposes to paired devices. It declares:
 *  * metadata and NDS dashboards (declarative layout the app renders — no remote code);
 *  * data access (`read`), already transformed into a small mobile-friendly JSON shape;
 *  * actions with their own role, destructive flag and approval mode;
 *  * permissions: the minimum role to read its data;
 *  * event subscriptions (`subscribe`) that push updated data while devices are connected.
 * The registry applies redaction, size limits and role checks centrally, so a connector cannot
 * accidentally bypass them. New types are added with `ConnectorRegistry.register(factory)`.
 */

export interface NdsWidget {
  id: string;
  type: "metric" | "status" | "text" | "markdown" | "list" | "table" | "progress" | "timeseries" | "bar" | "log" | "tasks" | "action" | "form";
  title?: string;
  bind?: string;
  span?: number;
  format?: string;
  action?: string;
  confirm?: boolean;
  props?: Record<string, unknown>;
}

export interface NdsDashboard {
  nds: 1;
  id: string;
  title: string;
  refresh?: { mode: "push" | "poll"; intervalSec?: number };
  layout?: { type: "grid" | "list"; columns?: number };
  widgets: NdsWidget[];
}

export interface ConnectorMetadata {
  id: string;
  type: string;
  title: string;
  description?: string;
  dashboards: NdsDashboard[];
  actions: { name: string; title: string; minRole: Role; destructive: boolean }[];
  readRole: Role;
}

export interface ConnectorAction {
  name: string;
  title: string;
  minRole: Role;
  destructive?: boolean;
  approval?: ApprovalMode;
  /** Closed schema of the parameters. Without one, the action accepts no parameters at all. */
  paramsSchema?: Schema;
  /** Validates and normalises parameters; throw to reject. */
  validate?(params: Record<string, unknown>): Record<string, unknown>;
  summarize?(params: Record<string, unknown>): string;
  /** An action that waits for anything before its side effect MUST call `ctx.assertLive()` after waiting. */
  run(params: Record<string, unknown>, ctx: { device: string; assertLive(): void }): Promise<unknown>;
}

export interface Connector {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly description?: string;
  readonly readRole: Role;
  readonly actions: ConnectorAction[];
  dashboards(): NdsDashboard[];
  /** Closed schema of `read`'s query. Without one, `read` accepts no query. */
  readonly querySchema?: Schema;
  read(query: Record<string, unknown>): Promise<unknown>;
  /** Push updated data. Returns an unsubscribe function. */
  subscribe?(push: (data: unknown) => void): () => void;
  close?(): void;
}

/** Services the agent hands to connectors. Connectors never get the identity, hub link or raw state. */
export interface ConnectorContext {
  guard: ProjectGuard;
  secrets: SecretStore;
  nowMs: () => number;
  /** Read-only views provided by the agent core. */
  views: { agent(): Record<string, unknown> };
  /** Subscribe to core changes. */
  onCoreChange(kind: "agent", fn: () => void): () => void;
}

export interface ConnectorFactory {
  readonly type: string;
  create(spec: ConnectorSpec, ctx: ConnectorContext): Connector;
}

export class ConnectorError extends Error {
  constructor(readonly code: "not_found" | "invalid" | "forbidden" | "unavailable" | "too_large", message: string) {
    super(message);
  }
}
