import { isRole, type Role } from "./security/roles.js";
import type { ApprovalMode } from "./security/approvals.js";
import type { ProjectSpec } from "./security/paths.js";
import { isAllowedHubUrl } from "@nexus/protocol";

/**
 * Agent configuration (agent.json in the agent home). Edited locally (CLI or text editor) — there is
 * no remote method that changes projects, profiles, commands or connectors.
 */

export type ProviderType = "anthropic" | "bedrock" | "vertex" | "mock";

export interface ProfileSpec {
  id: string;
  label: string;
  provider: ProviderType;
  /** Secret reference in the agent's secret store (API key for "anthropic"). */
  credentialRef?: string;
  model?: string;
  /** Project ids this profile may run tasks in. */
  projects: string[];
  /** Claude Code tools auto-approved by policy (still confined to the project). Others need a remote decision. */
  autoApproveTools?: string[];
  /** Tools never allowed. */
  denyTools?: string[];
  maxTurns?: number;
  maxConcurrent?: number;
  permissionTimeoutSec?: number;
  /** Mock provider only: scripted behaviour for tests/demos. */
  mock?: { steps?: number; stepMs?: number; fail?: boolean; tool?: { name: string; input: Record<string, unknown> } };
}

export interface CommandSpec {
  id: string;
  label: string;
  project: string;
  argv: string[];
  destructive?: boolean;
  minRole?: Role;
  approval?: ApprovalMode;
  timeoutSec?: number;
  /** Extra positional arguments a caller may append; each must fully match `argPattern`. */
  maxArgs?: number;
  argPattern?: string;
}

export interface ConnectorSpec {
  id: string;
  type: string;
  title?: string;
  options?: Record<string, unknown>;
}

export interface AgentConfig {
  v: 1;
  name: string;
  hub: { url: string; name: string };
  projects: ProjectSpec[];
  profiles: ProfileSpec[];
  commands: CommandSpec[];
  connectors: ConnectorSpec[];
  limits: { maxConcurrentTasks: number; maxQueuedTasks: number };
  /** Frozen, optional modules from the earlier agent-monitoring product. Both are off unless enabled. */
  modules: { claudeActivity: boolean; commandExecution: boolean };
  /** Lets MCP tokens read sources through the local API, within their grants. Off unless the owner turns it on. */
  aiRead: boolean;
  /** Local control API (127.0.0.1 only). 0 = random free port (written to the home's runtime file). */
  local: { port: number };
  policy: {
    /** How destructive actions are approved by default. */
    destructiveApproval: ApprovalMode;
    /** Methods that always need approval on the agent machine. */
    localApprovalMethods: string[];
    /** Role given to newly paired devices when the pairing command does not say otherwise. */
    defaultRole: Role;
  };
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function defaultConfig(name: string, hubUrl: string, hubName: string): AgentConfig {
  return {
    v: 1, name, hub: { url: hubUrl, name: hubName },
    projects: [], profiles: [], commands: [],
    connectors: [{ id: "agent", type: "agent-status" }],
    modules: { claudeActivity: false, commandExecution: false },
    limits: { maxConcurrentTasks: 4, maxQueuedTasks: 50 },
    aiRead: false,
    local: { port: 0 },
    policy: { destructiveApproval: "paired", localApprovalMethods: ["agent.shutdown", "device.revoke"], defaultRole: "operator" },
  };
}

function fail(msg: string): never {
  throw new Error(`invalid agent config: ${msg}`);
}

export function validateConfig(raw: unknown): AgentConfig {
  const c = raw as AgentConfig;
  if (!c || c.v !== 1) fail("v must be 1");
  if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 64) fail("name");
  if (!c.hub || typeof c.hub.url !== "string" || !isAllowedHubUrl(c.hub.url)) fail("hub.url must be wss:// (or ws:// on loopback)");
  if (typeof c.hub.name !== "string" || c.hub.name.length === 0) fail("hub.name");
  const ids = (xs: { id: string }[], what: string) => {
    const seen = new Set<string>();
    for (const x of xs) {
      if (!ID_RE.test(x.id)) fail(`${what} id ${JSON.stringify(x.id)}`);
      if (seen.has(x.id)) fail(`duplicate ${what} id ${x.id}`);
      seen.add(x.id);
    }
    return seen;
  };
  for (const k of ["projects", "profiles", "commands", "connectors"] as const) if (!Array.isArray(c[k])) fail(`${k} must be an array`);
  const projects = ids(c.projects, "project");
  ids(c.profiles, "profile");
  ids(c.commands, "command");
  ids(c.connectors, "connector");
  for (const p of c.profiles) {
    if (!["anthropic", "bedrock", "vertex", "mock"].includes(p.provider)) fail(`profile ${p.id} provider`);
    if (p.provider === "anthropic" && !p.credentialRef) fail(`profile ${p.id} needs credentialRef`);
    for (const pr of p.projects ?? []) if (!projects.has(pr)) fail(`profile ${p.id} references unknown project ${pr}`);
  }
  for (const cmd of c.commands) {
    if (!projects.has(cmd.project)) fail(`command ${cmd.id} references unknown project`);
    if (!Array.isArray(cmd.argv) || cmd.argv.length === 0 || !cmd.argv.every((a) => typeof a === "string")) fail(`command ${cmd.id} argv`);
    if (cmd.minRole !== undefined && !isRole(cmd.minRole)) fail(`command ${cmd.id} minRole`);
    if ((cmd.maxArgs ?? 0) > 0 && !cmd.argPattern) fail(`command ${cmd.id}: maxArgs needs argPattern`);
  }
  if (!c.limits) c.limits = { maxConcurrentTasks: 4, maxQueuedTasks: 50 };
  if (!c.local) c.local = { port: 0 };
  c.aiRead ??= false;
  if (typeof c.aiRead !== "boolean") fail("aiRead");
  c.modules ??= { claudeActivity: false, commandExecution: false };
  if (typeof c.modules.claudeActivity !== "boolean" || typeof c.modules.commandExecution !== "boolean") fail("modules");
  if (!c.policy) c.policy = { destructiveApproval: "paired", localApprovalMethods: [], defaultRole: "operator" };
  if (!isRole(c.policy.defaultRole)) fail("policy.defaultRole");
  const modes = c as unknown as { policy: { destructiveApproval: string }; commands: { approval?: string }[] };
  if (modes.policy.destructiveApproval === "device") modes.policy.destructiveApproval = "paired";
  for (const x of modes.commands) if (x.approval === "device") x.approval = "paired";
  if (!["paired", "local"].includes(modes.policy.destructiveApproval)) fail("policy.destructiveApproval");
  return c;
}
