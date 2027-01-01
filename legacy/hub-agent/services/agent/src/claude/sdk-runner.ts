import type { TaskContext, TaskOutcome, TaskRunner } from "./runner.js";

/**
 * Claude Agent SDK runner (official `@anthropic-ai/claude-agent-sdk`, `query()` API).
 *
 * The SDK is deliberately NOT declared as a dependency (not even an optional peer: pnpm installs
 * those): it ships a platform-specific Claude Code binary (≈315 MB on Windows x64), so it is installed
 * by hand only on agents that run real tasks. It is loaded lazily; without it
 * the task fails with a clear `sdk_missing` error.
 *
 * The types below are the subset of the SDK's documented types this runner uses
 * (code.claude.com/docs/en/agent-sdk/typescript: Options, CanUseTool, PermissionResult,
 * SDKSystemMessage, SDKAssistantMessage, SDKResultMessage).
 */

export type PermissionResult =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message: string; interrupt?: boolean };

export interface PreToolUseResult {
  hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "allow" | "deny"; permissionDecisionReason?: string };
}
export type PreToolUseHook = (input: { tool_name?: string; tool_input?: unknown }, toolUseID: string | undefined, context: { signal: AbortSignal }) => Promise<PreToolUseResult>;

export interface SdkOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  model?: string;
  permissionMode: "default";
  settingSources: [];
  /** No session transcripts (which contain prompts and file contents) are written to disk. */
  persistSession: false;
  /** Only MCP servers passed here are used (none). */
  strictMcpConfig: true;
  /** Runs for every tool call, including those the SDK would approve on its own. */
  hooks: { PreToolUse: { hooks: PreToolUseHook[]; timeout: number; onFailure: "block" }[] };
  maxTurns?: number;
  disallowedTools?: string[];
  abortController: AbortController;
  canUseTool: (toolName: string, input: Record<string, unknown>, options: { signal: AbortSignal; toolUseID?: string }) => Promise<PermissionResult>;
}

export type SdkMessage =
  | { type: "system"; subtype: "init"; session_id: string; model?: string }
  | { type: "assistant"; session_id: string; message: { content?: { type: string; name?: string }[] } }
  | {
      type: "result";
      subtype: string;
      session_id: string;
      is_error: boolean;
      num_turns: number;
      result?: string;
      errors?: string[];
      total_cost_usd: number;
      usage?: { input_tokens?: number; output_tokens?: number };
    }
  | { type: string; [k: string]: unknown };

export type QueryFn = (args: { prompt: string; options: SdkOptions }) => AsyncIterable<SdkMessage>;

export class SdkMissingError extends Error {
  readonly code = "sdk_missing";
}

const SDK_MODULE = "@anthropic-ai/claude-agent-sdk";

export async function loadSdkQuery(): Promise<QueryFn> {
  try {
    const mod = (await import(SDK_MODULE)) as { query?: QueryFn };
    if (typeof mod.query !== "function") throw new Error("query() not exported");
    return mod.query;
  } catch (e) {
    throw new SdkMissingError(`Claude Agent SDK is not installed on this agent (${(e as Error).message.split("\n")[0]}). Install @anthropic-ai/claude-agent-sdk to run real tasks.`);
  }
}

export class SdkTaskRunner implements TaskRunner {
  readonly kind = "claude-agent-sdk";

  constructor(private readonly loadQuery: () => Promise<QueryFn> = loadSdkQuery) {}

  async run(ctx: TaskContext): Promise<TaskOutcome> {
    let query: QueryFn;
    try {
      query = await this.loadQuery();
    } catch (e) {
      return { status: "failed", error: (e as Error).message };
    }
    // Cancelled while we were getting here (loading the key/SDK): never start the model.
    if (ctx.signal.aborted) return { status: "cancelled" };
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    // One decision per tool call: the hook decides; canUseTool (if the SDK still calls it) reuses it.
    const decisions = new Map<string, Promise<{ allow: boolean; message?: string }>>();
    const decide = (id: string | undefined, tool: string, input: Record<string, unknown>) => {
      const known = id ? decisions.get(id) : undefined;
      if (known) return known;
      const d = ctx.requestPermission(tool, input);
      if (id) decisions.set(id, d);
      return d;
    };
    // Must never throw or hang: the SDK's default for a failing hook is to let the call go on.
    const preToolUse: PreToolUseHook = async (input, toolUseID) => {
      let d: { allow: boolean; message?: string };
      try {
        const args = input.tool_input;
        if (!input.tool_name || !args || typeof args !== "object") throw new Error("unrecognised tool call");
        d = await decide(toolUseID, input.tool_name, args as Record<string, unknown>);
      } catch {
        d = { allow: false, message: "Nexus policy check failed" };
      }
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d.allow ? "allow" : "deny", ...(d.allow ? {} : { permissionDecisionReason: d.message ?? "Denied by Nexus policy" }) } };
    };
    const options: SdkOptions = {
      cwd: ctx.cwd,
      // Replaces (not merges with) process.env in the SDK: only allow-listed vars + the credential.
      env: { ...ctx.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      permissionMode: "default",
      // Do not load user/project/local settings files: the agent's policy is the only policy.
      settingSources: [],
      persistSession: false,
      strictMcpConfig: true,
      // The hook waits for the remote answer, so its timeout must outlast the permission timeout.
      hooks: { PreToolUse: [{ hooks: [preToolUse], timeout: (ctx.profile.permissionTimeoutSec ?? 120) + 30, onFailure: "block" }] },
      abortController,
      canUseTool: async (toolName, input, o) => {
        const d = await decide(o.toolUseID, toolName, input);
        return d.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: d.message ?? "Denied by Nexus policy" };
      },
      ...(ctx.profile.model ? { model: ctx.profile.model } : {}),
      ...(ctx.profile.maxTurns ? { maxTurns: ctx.profile.maxTurns } : {}),
      ...(ctx.profile.denyTools?.length ? { disallowedTools: ctx.profile.denyTools } : {}),
    };
    ctx.assertLive(); // after loading the SDK, right before the model is called
    let turns = 0;
    try {
      for await (const msg of query({ prompt: ctx.prompt, options })) {
        if (msg.type === "system" && (msg as { subtype?: string }).subtype === "init") {
          ctx.onSession?.(String((msg as { session_id: string }).session_id));
        } else if (msg.type === "assistant") {
          turns++;
          const content = (msg as { message?: { content?: { type: string; name?: string }[] } }).message?.content ?? [];
          const tool = content.find((b) => b.type === "tool_use")?.name;
          ctx.progress(tool ? { tool, turns } : { turns });
        } else if (msg.type === "result") {
          const r = msg as Extract<SdkMessage, { type: "result"; subtype: string; num_turns: number }>;
          const usage = { inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0 };
          if (r.subtype === "success" && !r.is_error) {
            return { status: "completed", summary: r.result ?? "", costUsd: r.total_cost_usd, turns: r.num_turns, usage };
          }
          if (ctx.signal.aborted) return { status: "cancelled", costUsd: r.total_cost_usd, turns: r.num_turns, usage };
          return { status: "failed", error: `${r.subtype}${r.errors?.length ? `: ${r.errors[0]}` : ""}`, costUsd: r.total_cost_usd, turns: r.num_turns, usage };
        }
      }
      return ctx.signal.aborted ? { status: "cancelled", turns } : { status: "failed", error: "SDK stream ended without a result", turns };
    } catch (e) {
      if (ctx.signal.aborted) return { status: "cancelled", turns };
      return { status: "failed", error: (e as Error).message, turns };
    } finally {
      ctx.signal.removeEventListener("abort", onAbort);
    }
  }
}
