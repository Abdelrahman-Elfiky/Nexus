/**
 * FROZEN, OPTIONAL module "claude-activity" (architecture-v2 §12): Claude task control, profiles and
 * Claude Code session monitoring from the earlier product. Off by default, loaded only when
 * `modules.claudeActivity` is true. It owns its connector and data; the Core does not depend on it,
 * it has no MCP tools and it can receive no MCP grants. No new features go here.
 */
import { HookMonitor } from "../claude/hooks.js";
import { ProfileManager } from "../claude/profiles.js";
import type { QueryFn } from "../claude/sdk-runner.js";
import { TaskManager } from "../claude/tasks.js";
import type { AgentConfig } from "../config.js";
import type { Connector, ConnectorFactory } from "../connectors/types.js";
import type { MethodDef } from "../rpc.js";
import type { StateCipher } from "../security/at-rest.js";
import type { ProjectGuard } from "../security/paths.js";
import type { Role } from "../security/roles.js";
import type { SecretStore } from "../secrets.js";
import type { StateStore } from "../state.js";

export interface ActivityHost {
  config: AgentConfig;
  guard: ProjectGuard;
  state: StateStore;
  secrets: SecretStore;
  sdkQuery?: (() => Promise<QueryFn>) | undefined;
  now: () => number;
  broadcast(topic: string, data: unknown, minRole: Role, durable: boolean): void;
}

export function createClaudeActivity(host: ActivityHost) {
  const listeners = { tasks: new Set<() => void>(), sessions: new Set<() => void>() };
  const emit = (kind: keyof typeof listeners) => { for (const fn of listeners[kind]) { try { fn(); } catch { /* a viewer's problem */ } } };
  const listen = (kind: keyof typeof listeners, fn: () => void) => {
    listeners[kind].add(fn);
    return () => listeners[kind].delete(fn);
  };
  const profiles = new ProfileManager(host.config.profiles, host.secrets, host.sdkQuery);
  const tasks = new TaskManager(profiles, host.guard, host.state, (topic, data, durable) => {
    host.broadcast(topic, data, topic === "task.permission" ? "operator" : "viewer", durable);
    emit("tasks");
  }, host.config.limits, host.now);
  const hooks = new HookMonitor(host.guard, (topic, data, durable) => {
    host.broadcast(topic, data, "viewer", durable);
    emit("sessions");
  }, host.now);
  const tasksView = () => ({ stats: tasks.stats(), recent: tasks.list({ limit: 10 }) });

  const overview: ConnectorFactory = {
    type: "claude-overview",
    create(spec): Connector {
      return {
        id: spec.id, type: "claude-overview", title: spec.title ?? "Claude", readRole: "viewer",
        description: "Tasks started through Nexus and Claude Code sessions observed via hooks",
        dashboards: () => [{
          nds: 1, id: `${spec.id}.overview`, title: spec.title ?? "Claude", refresh: { mode: "push" }, layout: { type: "grid", columns: 4 },
          widgets: [
            { id: "running", type: "metric", title: "Running", bind: "$.tasks.stats.running" },
            { id: "queued", type: "metric", title: "Queued", bind: "$.tasks.stats.queued" },
            { id: "cost", type: "metric", title: "Cost today", bind: "$.tasks.stats.costUsdToday", format: "currency:USD" },
            { id: "usage", type: "table", title: "Cost by profile (30 days)", bind: "$.usage.byProfile", span: 4 },
            { id: "sessions", type: "list", title: "Claude Code sessions", bind: "$.sessions", span: 4 },
            { id: "recent", type: "tasks", title: "Recent tasks", bind: "$.tasks.recent", span: 4 },
            { id: "stop", type: "action", title: "Cancel all tasks", action: "cancelAll", confirm: true },
          ],
        }],
        read: async () => ({ tasks: tasksView(), sessions: hooks.list().slice(0, 20), usage: tasks.usage(30) }),
        actions: [{
          name: "cancelAll", title: "Cancel all tasks", minRole: "operator", destructive: true,
          summarize: () => "Cancel every queued and running task on this agent",
          run: async () => ({ cancelled: tasks.cancelAll() }),
        }],
        subscribe(push) {
          const send = () => push({ tasks: tasksView(), sessions: hooks.list().slice(0, 20), usage: tasks.usage(30) });
          const a = listen("tasks", send);
          const b = listen("sessions", send);
          return () => { a(); b(); };
        },
      };
    },
  };

  const methods: Omit<MethodDef, "class" | "params">[] = [
    { name: "profile.list", minRole: "viewer", handler: () => profiles.list() },
    { name: "task.list", minRole: "viewer", handler: (p) => tasks.list({ status: p.status, limit: p.limit }) },
    { name: "task.get", minRole: "viewer", handler: (p) => tasks.get(p.id) },
    { name: "session.list", minRole: "viewer", handler: () => hooks.list() },
    { name: "usage.summary", minRole: "viewer", handler: (p) => tasks.usage(p.days) },
    { name: "task.permission.list", minRole: "operator", handler: () => tasks.pendingPermissions() },
    { name: "task.start", minRole: "operator", handler: (p, ctx) => tasks.start({ profile: p.profile, project: p.project, prompt: p.prompt, title: p.title }, ctx.device.id, ctx.expiresAt) },
    { name: "task.cancel", minRole: "operator", handler: (p) => tasks.cancel(p.id) },
    { name: "task.permission.respond", minRole: "operator", handler: (p, ctx) => tasks.respondPermission(p.id, p.allow, ctx.device.id) },
  ];

  return {
    profiles, tasks, hooks, methods, connector: overview,
    restore: (cipher: StateCipher) => tasks.restore(cipher),
    resume: () => tasks.resume(),
    shutdown: () => tasks.shutdown(),
  };
}

export type ClaudeActivity = ReturnType<typeof createClaudeActivity>;
