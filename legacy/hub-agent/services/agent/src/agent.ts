import {
  generateIdentity, identityFromSecretJson, identityToSecretJson, newMessageId, schemaViolation,
  type Contracts, type HubClientOptions, type HubClientState, type Identity, type Schema,
} from "@nexus/protocol";
import { AuditLog } from "./audit.js";
import type { HookMonitor } from "./claude/hooks.js";
import type { ProfileManager } from "./claude/profiles.js";
import type { QueryFn } from "./claude/sdk-runner.js";
import type { TaskManager } from "./claude/tasks.js";
import type { ClaudeActivity } from "./modules/claude-activity.js";
import type { AgentConfig } from "./config.js";
import { ConnectorRegistry, NO_PARAMS } from "./connectors/registry.js";
import { loadContracts } from "./contracts.js";
import type { SourceType } from "./core/connectors.js";
import { Documents } from "./core/documents.js";
import type { Resolver } from "./core/net.js";
import { SourceService } from "./core/sources.js";
import { CoreStore } from "./core/store.js";
import type { ConnectorFactory } from "./connectors/types.js";
import { CommandPolicy } from "./exec/commands.js";
import { AgentLink, type PendingPairing } from "./link.js";
import { consoleLogger, type Logger } from "./log.js";
import { isElevated } from "./privilege.js";
import { loadOrCreateKey, StateCipher } from "./security/at-rest.js";
import { safeText } from "./security/redact.js";
import { RpcError, RpcRouter, type MethodDef } from "./rpc.js";
import { AdminAuth, SCRYPT_PARAMS } from "./security/admin.js";
import { ApprovalManager } from "./security/approvals.js";
import { CommandGate } from "./security/command-gate.js";
import { addRevocations, readRevocations } from "./security/revocations.js";
import { Grants, GrantError } from "./security/grants.js";
import { authorizeToolCall, type McpVerdict } from "./security/mcp-gate.js";
import { McpTokens, type PublicMcpToken } from "./security/mcp-tokens.js";
import { ProjectGuard } from "./security/paths.js";
import { isRole, type Role } from "./security/roles.js";
import type { SecretStore } from "./secrets.js";
import { StateStore, type DeviceRecord } from "./state.js";

export const AGENT_VERSION = "0.1.0";

export interface AgentOptions {
  config: AgentConfig;
  identity: Identity;
  secrets: SecretStore;
  /** null = keep state/audit in memory (tests). */
  statePath: string | null;
  auditPath: string | null;
  log?: Logger;
  nowMs?: () => number;
  /** Injects the Agent SDK `query` (tests use a fake at this boundary). */
  sdkQuery?: () => Promise<QueryFn>;
  createSocket?: HubClientOptions["createSocket"];
  reconnect?: boolean;
  backoff?: { minMs: number; maxMs: number };
  /** false: `start` does not wait for the Hub, so the Core works locally while the Hub is unreachable. */
  awaitHub?: boolean;
  /** Running elevated is refused unless this is true. */
  allowElevated?: boolean;
  /** Tests lower the passphrase hashing cost. */
  scryptParams?: typeof SCRYPT_PARAMS;
  elevatedCheck?: () => boolean;
  connectorFactories?: ConnectorFactory[];
  /** The Core's database; omitted or null keeps it in memory (tests). */
  corePath?: string | null;
  /** Extra built-in source types (tests add a fake one) and DNS resolution for them. */
  sourceTypes?: SourceType[];
  resolve?: Resolver;
  onPairingPending?: (p: PendingPairing) => void;
  /** Called when a remote or local shutdown completes (CLI exits the process). */
  onShutdown?: (reason: string) => void;
}

export class ElevatedError extends Error {
  readonly code = "elevated";
}

const SECRET_IDENTITY = "identity";

export async function loadOrCreateIdentity(secrets: SecretStore): Promise<Identity> {
  const raw = await secrets.get(SECRET_IDENTITY);
  if (raw) return identityFromSecretJson(JSON.parse(raw));
  const id = generateIdentity();
  await secrets.set(SECRET_IDENTITY, JSON.stringify(identityToSecretJson(id)));
  return id;
}

export async function deleteIdentity(secrets: SecretStore): Promise<void> {
  await secrets.delete(SECRET_IDENTITY);
}

/** Closed parameter schemas of the remote methods. */
const obj = (properties: Record<string, Schema> = {}, required: string[] = []): Schema => ({ type: "object", additionalProperties: false, properties, required });
const text = (maxLength = 256): Schema => ({ type: "string", minLength: 1, maxLength });
const int: Schema = { type: "integer", minimum: 0, maximum: 1_000_000 };
const NONE = obj();
const BY_ID = obj({ id: text() }, ["id"]);
export const METHODS: Record<string, { class: "read" | "change" | "sensitive"; params: Schema }> = {
  "agent.info": { class: "read", params: NONE },
  "profile.list": { class: "read", params: NONE },
  "project.list": { class: "read", params: NONE },
  "project.listDir": { class: "read", params: obj({ project: text(), path: { type: "string", maxLength: 1024 } }, ["project"]) },
  "task.list": { class: "read", params: obj({ status: text(32), limit: int }) },
  "task.get": { class: "read", params: BY_ID },
  "session.list": { class: "read", params: NONE },
  "command.list": { class: "read", params: NONE },
  "connector.list": { class: "read", params: NONE },
  "connector.read": { class: "read", params: obj({ id: text(), query: { type: "object" } }, ["id"]) },
  "usage.summary": { class: "read", params: obj({ days: int }) },
  "task.permission.list": { class: "read", params: NONE },
  "task.start": { class: "change", params: obj({ profile: text(), project: text(), prompt: text(32_000), title: { type: "string", maxLength: 120 } }, ["profile", "project", "prompt"]) },
  "task.cancel": { class: "change", params: BY_ID },
  "task.permission.respond": { class: "sensitive", params: obj({ id: text(), allow: { type: "boolean" } }, ["id", "allow"]) },
  "project.readExcerpt": { class: "read", params: obj({ project: text(), path: text(1024), maxBytes: int }, ["project", "path"]) },
  "command.run": { class: "sensitive", params: obj({ id: text(), args: { type: "array", items: { type: "string", maxLength: 1024 }, maxItems: 32 } }, ["id"]) },
  "connector.action": { class: "sensitive", params: obj({ id: text(), action: text(), params: { type: "object" } }, ["id", "action"]) },
  "device.list": { class: "read", params: NONE },
  "grant.list": { class: "read", params: NONE },
  "grant.set": { class: "sensitive", params: obj({ principal: text(64), source: text(64), level: { type: "string", enum: ["hidden", "schema", "aggregates", "rows"] }, expiresInSec: { type: "integer", minimum: 60, maximum: 2_592_000 } }, ["principal", "source", "level"]) },
  "approval.decide": { class: "sensitive", params: obj({ id: text(64), approve: { type: "boolean" } }, ["id", "approve"]) },
  "approval.list": { class: "read", params: NONE },
  "device.revoke": { class: "sensitive", params: BY_ID },
  "device.setRole": { class: "sensitive", params: obj({ id: text(), role: { type: "string", enum: ["viewer", "operator", "admin"] } }, ["id", "role"]) },
  "agent.shutdown": { class: "sensitive", params: NONE },
};

type CoreKind = "agent";

/** Connector types that belong to frozen modules: invisible to MCP and to grants. */
const FROZEN_CONNECTORS = new Set(["claude-overview"]);

export class Agent {
  readonly config: AgentConfig;
  readonly state: StateStore;
  readonly audit: AuditLog;
  readonly guard: ProjectGuard;
  readonly approvals: ApprovalManager;
  readonly admin: AdminAuth;
  readonly mcpTokens: McpTokens;
  readonly grants: Grants;
  private readonly contracts: Contracts = loadContracts();
  /** Set only when the frozen claude-activity module is enabled. */
  activity: ClaudeActivity | undefined;
  private readonly gate: CommandGate;
  private store: CoreStore | undefined;
  private sourceService: SourceService | undefined;
  private documentStore: Documents | undefined;
  readonly commands: CommandPolicy;
  readonly connectors: ConnectorRegistry;
  readonly router: RpcRouter;
  readonly link: AgentLink;
  readonly log: Logger;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly listeners = new Map<CoreKind, Set<() => void>>();
  private stopped = false;

  constructor(private readonly o: AgentOptions) {
    this.config = o.config;
    this.now = o.nowMs ?? Date.now;
    this.startedAt = this.now();
    this.log = o.log ?? consoleLogger();
    this.state = new StateStore(o.statePath);
    this.audit = new AuditLog(o.auditPath, this.now);
    this.guard = new ProjectGuard(o.config.projects);
    this.approvals = new ApprovalManager(this.now);
    this.admin = new AdminAuth(o.secrets, this.state, this.now, o.scryptParams);
    this.mcpTokens = new McpTokens(this.state, this.now);
    this.grants = new Grants(this.state, {
      principal: (id) => this.mcpTokens.list().some((t) => t.id === id && t.expiresAt > Math.floor(this.now() / 1000)),
      source: (id) => (this.sourceService?.has(id) ?? false) || this.connectors.list().some((c) => c.id === id && !FROZEN_CONNECTORS.has(c.type)),
    }, this.now);
    this.commands = new CommandPolicy(o.config.commands, this.guard);
    this.router = new RpcRouter(this.approvals, this.audit, o.config.policy, (id) => (this.state.isRevoked(id) ? undefined : this.state.device(id)), (this.gate = new CommandGate(this.state, this.now)),
      (id) => !this.state.isRevoked(id) && this.state.device(id)?.role === "admin");
    this.link = new AgentLink({
      identity: o.identity, agentName: o.config.name, hubUrl: o.config.hub.url, hubName: o.config.hub.name,
      state: this.state, router: this.router, audit: this.audit, log: this.log, nowMs: this.now,
      ...(o.createSocket ? { createSocket: o.createSocket } : {}),
      ...(o.reconnect !== undefined ? { reconnect: o.reconnect } : {}),
      ...(o.backoff ? { backoff: o.backoff } : {}),
      onStateChange: (s: HubClientState) => { this.log.info("hub", `state ${s}`); this.changed("agent"); },
      onPairingPending: (p) => o.onPairingPending?.(p),
    });
    this.connectors = new ConnectorRegistry({
      guard: this.guard, secrets: o.secrets, nowMs: this.now,
      views: { agent: () => this.status() },
      onCoreChange: (kind, fn) => {
        const set = this.listeners.get(kind as CoreKind) ?? new Set();
        set.add(fn);
        this.listeners.set(kind as CoreKind, set);
        return () => set.delete(fn);
      },
    });
    for (const f of o.connectorFactories ?? []) this.connectors.register(f);
  }

  private requireActivity(): ClaudeActivity {
    if (!this.activity) throw new RpcError("unavailable", "the claude-activity module is not enabled");
    return this.activity;
  }

  get tasks(): TaskManager {
    return this.requireActivity().tasks;
  }

  get hooks(): HookMonitor {
    return this.requireActivity().hooks;
  }

  get profiles(): ProfileManager {
    return this.requireActivity().profiles;
  }

  /** Data sources (architecture-v2 §4). Available once started. */
  get sources(): SourceService {
    if (!this.sourceService) throw new RpcError("unavailable", "the Core is not started");
    return this.sourceService;
  }

  /** Dashboard and workspace definitions. Available once started. */
  get documents(): Documents {
    if (!this.documentStore) throw new RpcError("unavailable", "the Core is not started");
    return this.documentStore;
  }

  get id(): string {
    return this.o.identity.id;
  }

  async start(): Promise<void> {
    const elevated = (this.o.elevatedCheck ?? isElevated)();
    this.elevated = elevated;
    if (elevated && !this.o.allowElevated) {
      throw new ElevatedError("refusing to run with administrator/root rights; run as a standard user (or pass --allow-elevated)");
    }
    if (elevated) this.log.warn("agent", "running ELEVATED by explicit override — every remote action runs with these rights");
    // Keys for data at rest come from the OS secret store, before anything is read or written.
    if (this.o.statePath) this.state.open((await loadOrCreateKey(this.o.secrets, "state-mac-key")).key);
    // Revocations are remembered apart from the state, so a reset or restored state cannot undo them.
    for (const x of await readRevocations(this.o.secrets)) if (!this.state.isRevoked(x.id) || this.state.device(x.id)) this.state.revokeDevice(x.id, x.at);
    await addRevocations(this.o.secrets, this.state.data.revoked);
    const auditKey = await loadOrCreateKey(this.o.secrets, "audit-key");
    const { incident } = this.audit.open(auditKey.key, !auditKey.created);
    if (incident) this.log.warn("audit", `INTEGRITY FAILURE in the previous audit log (${incident}); the old files were preserved if present`);
    const cipher = new StateCipher((await loadOrCreateKey(this.o.secrets, "state-key")).key);
    this.gate.useCipher(cipher);
    if (this.config.modules.claudeActivity) {
      // Loaded only on request: a default installation does not even import it.
      const { createClaudeActivity } = await import("./modules/claude-activity.js");
      this.activity = createClaudeActivity({
        config: this.config, guard: this.guard, state: this.state, secrets: this.o.secrets, sdkQuery: this.o.sdkQuery, now: this.now,
        broadcast: (topic, data, minRole, durable) => void this.link.broadcast(topic, data, minRole, durable),
      });
      this.activity.restore(cipher);
      this.connectors.register(this.activity.connector);
    }
    this.connectors.load(this.config.connectors.filter((c) => this.activity || !FROZEN_CONNECTORS.has(c.type)));
    this.store = new CoreStore(this.o.corePath ?? null, (await loadOrCreateKey(this.o.secrets, "store-mac-key")).key);
    this.sourceService = new SourceService({
      store: this.store, secrets: this.o.secrets, guard: this.guard, contracts: this.contracts, nowMs: this.now,
      audit: (action, detail) => void this.audit.append({ action, outcome: action === "source.error" ? "error" : "ok", detail }),
      reserved: (id) => this.config.connectors.some((c) => c.id === id),
      resetAccess: (source, what) => this.grants.dropSource(source, what === "values"),
      ...(this.o.sourceTypes ? { types: this.o.sourceTypes } : {}),
      ...(this.o.resolve ? { resolve: this.o.resolve } : {}),
    });
    this.documentStore = new Documents(this.store, this.contracts);
    this.documentStore.list("dashboard"); // a database changed outside Nexus stops the start
    this.documentStore.list("workspace");
    this.sourceService.list();
    this.registerMethods();
    this.audit.append({ action: "agent.start", outcome: "info", detail: { version: AGENT_VERSION, elevated } });
    this.connectors.startSubscriptions((id, data) => {
      const c = this.connectors.get(id);
      void this.link.broadcast("connector.data", { connector: id, data }, c.readRole, false);
    });
    await this.admin.load();
    const hub = this.link.start().then(() => this.activity?.resume());
    if (this.o.awaitHub !== false) await hub;
    else hub.catch((e: Error) => this.log.error("hub", `not connected: ${e.message}`));
  }

  /** Graceful stop: deny pending permissions, cancel tasks, close the hub connection. */
  async shutdown(reason: string): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.audit.append({ action: "agent.shutdown", outcome: "info", detail: { reason } });
    await this.activity?.shutdown();
    this.connectors.close();
    this.store?.close();
    this.sourceService = this.documentStore = this.store = undefined;
    this.link.stop();
    this.o.onShutdown?.(reason);
  }

  /**
   * Agent revocation: retire this agent's identity at the hub (grants, mailbox and offers deleted
   * there), forget all paired devices locally and stop. A new identity is needed to pair again.
   */
  async retire(): Promise<void> {
    this.audit.append({ action: "agent.retire", outcome: "info" });
    try {
      if (this.link.state === "ready") await this.link.retire();
    } finally {
      for (const d of [...this.state.data.devices]) this.state.revokeDevice(d.id, Math.floor(this.now() / 1000));
      await addRevocations(this.o.secrets, this.state.data.revoked);
      await this.shutdown("retired");
    }
  }

  private elevated = false;

  status(): Record<string, unknown> {
    return {
      id: this.id, elevated: this.elevated, name: this.config.name, version: AGENT_VERSION, platform: process.platform,
      hub: this.link.state === "ready" ? "connected" : this.link.state,
      uptimeSec: Math.floor((this.now() - this.startedAt) / 1000),
      devices: this.state.data.devices.length, liveSessions: this.link.liveSessions().length,
      auditHead: this.audit.head,
    };
  }

  devices(): DeviceRecord[] {
    return [...this.state.data.devices];
  }

  async revokeDevice(id: string): Promise<boolean> {
    // Written first: if anything fails later, the key stays revoked.
    if (this.state.device(id)) await addRevocations(this.o.secrets, [{ id, at: Math.floor(this.now() / 1000) }]);
    const rec = await this.link.revoke(id);
    this.approvals.dropDevice(id);
    this.changed("agent");
    return !!rec;
  }

  private changed(kind: CoreKind): void {
    for (const fn of this.listeners.get(kind) ?? []) {
      try {
        fn();
      } catch (e) {
        this.log.debug("agent", `listener failed: ${(e as Error).message}`);
      }
    }
  }

  // ---------------------------------------------------------------- MCP

  /** Permission and input checks for one MCP tool call. Executes nothing (phase P3). */
  authorizeMcp(token: PublicMcpToken, tool: unknown, inputJson: string): McpVerdict {
    const principal = `mcp:${token.id}`;
    const verdict = authorizeToolCall(token, tool, inputJson, this.contracts, (source, action) => {
      if (this.isFrozen(source)) return undefined;
      const a = this.safeAction({ id: source, action });
      return a ? a.paramsSchema ?? NO_PARAMS : undefined;
    }, (source) => (this.isFrozen(source) ? "hidden" : this.grants.level(token.id, source)));
    this.audit.append({ action: "mcp.call", outcome: verdict.ok ? "info" : "denied", detail: { token: token.id, principal, ...(verdict.ok ? { tool: verdict.tool } : { error: verdict.error }) } });
    return verdict;
  }

  /**
   * The three read tools, for a call `authorizeMcp` accepted. Only when the owner turned `aiRead` on.
   * Permission is asked again from the token store and the grants while and after the source is read.
   */
  async readForMcp(token: PublicMcpToken, tool: string, input: Record<string, unknown>): Promise<unknown> {
    const alive = () => this.mcpTokens.list().some((t) => t.id === token.id && t.expiresAt > Math.floor(this.now() / 1000));
    const level = (source: string) => () => (alive() ? this.grants.level(token.id, source) : "hidden" as const);
    const source = String(input.sourceId);
    let result: unknown;
    if (tool === "source_list") result = { sources: this.sources.listForAi((id) => level(id)()) };
    else if (tool === "source_describe") result = await this.sources.describeForAi(source, level(source));
    else result = await this.sources.queryForAi(source, level(source), input.query);
    this.audit.append({ action: "mcp.read", outcome: "ok", detail: { token: token.id, tool, ...(input.sourceId ? { source } : {}) } });
    return result;
  }

  /**
   * An MCP client asking for a source action only creates a request. A person decides it, on a paired
   * admin device or on this machine; the client has no way to reach either. Nothing runs yet (P3).
   */
  requestMcpAction(token: PublicMcpToken, input: Record<string, unknown>): { approvalId: string; expiresAt: number } {
    const now = Math.floor(this.now() / 1000);
    const summary = safeText(`MCP client "${token.name}" asks to run ${String(input.sourceId)}/${String(input.actionId)} with ${JSON.stringify(input.params ?? {})}`, 200);
    const a = this.approvals.request(
      { commandId: newMessageId(), principal: `mcp:${token.id}`, method: "action_request", params: input, exp: now + 120 },
      summary, "paired",
    );
    this.audit.append({ action: "approval.requested", outcome: "info", detail: { approval: a.id, token: token.id, command: a.commandId } });
    return { approvalId: a.id, expiresAt: Math.floor(a.expiresAt / 1000) };
  }

  /** Revoking a token also ends everything granted or pending in its name. */
  revokeMcpToken(id: string): boolean {
    const revoked = this.mcpTokens.revoke(id);
    this.grants.dropPrincipal(id);
    this.approvals.dropDevice(`mcp:${id}`);
    return revoked;
  }

  private isFrozen(source: string): boolean {
    return this.connectors.list().some((c) => c.id === source && FROZEN_CONNECTORS.has(c.type));
  }

  setGrant(p: Parameters<Grants["set"]>[0], by: string): ReturnType<Grants["set"]> {
    const g = this.grants.set(p);
    this.audit.append({ action: "grant.set", outcome: "ok", detail: { by, principal: g.principal, source: g.source, level: g.level } });
    return g;
  }

  // ---------------------------------------------------------------- remote API

  private registerMethods(): void {
    const r = {
      register: (d: Omit<MethodDef, "class" | "params">) => this.router.register({ ...METHODS[d.name]!, ...d }),
      names: () => this.router.names(),
    };
    const str = (p: Record<string, unknown>, k: string) => {
      const v = p[k];
      if (typeof v !== "string" || v.length === 0 || v.length > 256) throw new RpcError("invalid", `${k} must be a non-empty string`);
      return v;
    };

    // viewer -------------------------------------------------------------
    r.register({ name: "agent.info", minRole: "viewer", handler: (_p, ctx) => ({ id: this.id, ...this.status(), role: ctx.device.role, methods: r.names() }) });
    r.register({ name: "project.list", minRole: "viewer", handler: () => this.guard.list().map((p) => ({ id: p.id, label: p.label, excerpts: !!p.excerpts })) });
    r.register({ name: "project.listDir", minRole: "viewer", handler: (p) => this.guard.listDir(p.project, p.path ?? "") });
    r.register({
      name: "connector.list", minRole: "viewer",
      handler: (_p, ctx) => this.connectors.list().filter((c) => roleOk(ctx.device.role, c.readRole)).map((c) => this.connectors.metadata(c)),
    });
    r.register({
      name: "connector.read",
      minRole: (p) => this.connectorReadRole(p.id),
      handler: (p) => this.connectors.read(p.id, (p.query as Record<string, unknown>) ?? {}),
    });

    // operator -----------------------------------------------------------
    r.register({
      name: "project.readExcerpt", minRole: "operator",
      handler: (p) => this.guard.readExcerpt(p.project, p.path, typeof p.maxBytes === "number" ? p.maxBytes : 4096),
    });
    r.register({
      name: "connector.action",
      check: (p) => {
        const a = this.safeAction(p);
        return a ? schemaViolation(p.params ?? {}, a.paramsSchema ?? NO_PARAMS) : undefined;
      },
      minRole: (p) => this.safeAction(p)?.minRole ?? "admin",
      destructive: (p) => !!this.safeAction(p)?.destructive,
      approval: (p) => this.safeAction(p)?.approval,
      summarize: (p) => { const a = this.safeAction(p); return a?.summarize?.((p.params as Record<string, unknown>) ?? {}) ?? `${String(p.id)}: ${a?.title ?? String(p.action)}`; },
      handler: async (p, ctx) => {
        const c = this.connectors.get(p.id);
        const a = c.actions.find((x) => x.name === p.action);
        if (!a) throw new RpcError("not_found", "unknown action");
        const raw = (p.params && typeof p.params === "object" && !Array.isArray(p.params) ? p.params : {}) as Record<string, unknown>;
        const params = a.validate ? a.validate(raw) : raw;
        ctx.assertLive();
        return a.run(params, { device: ctx.device.id, assertLive: ctx.assertLive });
      },
    });

    for (const m of this.activity?.methods ?? []) r.register(m);
    if (this.config.modules.commandExecution) {
      r.register({
        name: "command.list", minRole: "viewer",
        handler: () => this.commands.list().map((c) => ({ id: c.id, label: c.label, project: c.project, destructive: !!c.destructive, minRole: c.minRole ?? (c.destructive ? "admin" : "operator"), maxArgs: c.maxArgs ?? 0 })),
      });
      r.register({
        name: "command.run",
        minRole: (p) => { const c = this.safeCommand(p.id); return c?.minRole ?? (c?.destructive ? "admin" : "operator"); },
        destructive: (p) => !!this.safeCommand(p.id)?.destructive,
        approval: (p) => this.safeCommand(p.id)?.approval,
        summarize: (p) => { const c = this.safeCommand(p.id); return c ? `Run "${c.label}" in project ${c.project}${Array.isArray(p.args) && p.args.length ? ` with ${p.args.join(" ")}` : ""}` : "Run command"; },
        handler: async (p, ctx) => {
          const spec = this.commands.get(p.id);
          const argv = this.commands.buildArgv(spec, p.args);
          ctx.assertLive();
          return this.commands.run(spec, argv);
        },
      });
    }

    // admin --------------------------------------------------------------
    r.register({ name: "device.list", minRole: "admin", handler: () => this.devices().map(({ spk: _s, kpk: _k, ...d }) => d) });
    r.register({ name: "approval.list", minRole: "admin", handler: () => this.approvals.list() });
    r.register({
      name: "approval.decide", minRole: "admin",
      handler: (p, ctx) => {
        ctx.assertLive();
        try {
          const a = this.approvals.decide(str(p, "id"), p.approve === true, { kind: "device", id: ctx.device.id });
          this.audit.append({ device: ctx.device.id, action: "approval.decide", outcome: "ok", detail: { approval: a.id, approve: p.approve === true, command: a.commandId } });
          return a;
        } catch (e) {
          throw new RpcError("forbidden", (e as Error).message);
        }
      },
    });
    r.register({ name: "grant.list", minRole: "admin", handler: () => ({ clients: this.mcpTokens.list().map((t) => ({ id: t.id, name: t.name, role: t.role })), grants: this.grants.list() }) });
    r.register({
      name: "grant.set", minRole: "admin", destructive: true,
      summarize: (p) => `Let MCP client "${this.mcpTokens.list().find((t) => t.id === p.principal)?.name ?? "unknown"}" see ${String(p.level)} of source ${String(p.source)} for ${p.expiresInSec ? `${String(p.expiresInSec)} s` : "the default time"}`,
      handler: (p, ctx) => {
        ctx.assertLive();
        try {
          return this.setGrant({ principal: p.principal, source: p.source, level: p.level, expiresInSec: p.expiresInSec }, ctx.device.id);
        } catch (e) {
          if (e instanceof GrantError) throw new RpcError(e.code, e.message);
          throw e;
        }
      },
    });
    r.register({
      name: "device.revoke", minRole: "admin", destructive: true,
      summarize: (p) => `Revoke device ${String(p.id).slice(0, 8)}… (${this.state.device(String(p.id))?.name ?? "unknown"})`,
      handler: async (p, ctx) => {
        ctx.assertLive();
        return { revoked: await this.revokeDevice(str(p, "id")) };
      },
    });
    r.register({
      name: "device.setRole", minRole: "admin", destructive: true,
      summarize: (p) => `Change role of ${this.state.device(String(p.id))?.name ?? "device"} to ${String(p.role)}`,
      handler: (p) => {
        const d = this.state.device(str(p, "id"));
        if (!d) throw new RpcError("not_found", "unknown device");
        if (!isRole(p.role)) throw new RpcError("invalid", "role must be viewer, operator or admin");
        this.state.upsertDevice({ ...d, role: p.role });
        return { id: d.id, role: p.role };
      },
    });
    r.register({
      name: "agent.shutdown", minRole: "admin", destructive: true,
      summarize: () => `Shut down agent "${this.config.name}" (tasks are cancelled)`,
      handler: (_p, ctx) => {
        // The short delay lets the reply leave first; expiry is still honoured when it fires.
        setTimeout(() => {
          try {
            ctx.assertLive();
          } catch {
            return;
          }
          void this.shutdown("remote request");
        }, 50);
        return { shuttingDown: true };
      },
    });
  }

  private connectorReadRole(id: unknown): Role {
    try {
      return this.connectors.get(id).readRole;
    } catch {
      return "viewer"; // handler then reports not_found
    }
  }

  private safeCommand(id: unknown) {
    try {
      return this.commands.get(id);
    } catch {
      return undefined;
    }
  }

  private safeAction(p: Record<string, unknown>) {
    try {
      return this.connectors.get(p.id).actions.find((a) => a.name === p.action);
    } catch {
      return undefined;
    }
  }
}

function roleOk(have: Role, need: Role): boolean {
  const rank = { viewer: 1, operator: 2, admin: 3 } as const;
  return rank[have] >= rank[need];
}
