import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Agent home directory. One home = one agent instance (identity, config, state, secrets). Several
 * instances on one machine (e.g. two users, or two hubs) simply use different homes.
 */
export function defaultHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NEXUS_AGENT_HOME) return env.NEXUS_AGENT_HOME;
  if (process.platform === "win32") return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Nexus", "agent");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Nexus", "agent");
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "nexus-agent");
}

export function homePaths(home: string) {
  return {
    home,
    config: join(home, "agent.json"),
    state: join(home, "state.json"),
    /** Sources, dashboards and workspaces. */
    core: join(home, "core.db"),
    audit: join(home, "audit.log"),
    secrets: join(home, "secrets"),
    /** Written while the agent runs: local API port + pid. */
    runtime: join(home, "runtime.json"),
    /** Bearer token for the local control API (admin operations from this machine). */
    controlToken: join(home, "control.token"),
    /** Separate, lower-privilege token used only by the Claude Code hook relay. */
    hookToken: join(home, "hook.token"),
  };
}
export type HomePaths = ReturnType<typeof homePaths>;
