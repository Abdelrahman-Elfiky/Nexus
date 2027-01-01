import type { ProfileSpec } from "../config.js";

/** What a runner needs to execute one task. Built by the TaskManager; credentials only inside `env`. */
export interface TaskContext {
  taskId: string;
  prompt: string;
  /** Canonical project root — the task's working directory. */
  cwd: string;
  profile: ProfileSpec;
  /** Child-process environment: allow-listed variables + the profile credential. Never logged or sent. */
  env: Record<string, string>;
  /** Throws if the request has expired. MUST be called right before the work really starts. */
  assertLive(): void;
  signal: AbortSignal;
  /** Policy + remote approval for a tool call. Resolves to deny on timeout. */
  requestPermission(tool: string, input: Record<string, unknown>): Promise<{ allow: boolean; message?: string }>;
  progress(p: { text?: string; tool?: string; turns?: number }): void;
  onSession?(sessionId: string): void;
}

export interface TaskOutcome {
  status: "completed" | "failed" | "cancelled";
  /** Short, redacted final summary (≤ 280 chars, applied by the TaskManager). */
  summary?: string;
  error?: string;
  costUsd?: number;
  turns?: number;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface TaskRunner {
  readonly kind: string;
  run(ctx: TaskContext): Promise<TaskOutcome>;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
  });

/**
 * MOCK RUNNER — not Claude. Used by tests and by profiles with `provider: "mock"` for demos without
 * an API key. It walks through scripted steps, optionally asks for one tool permission, and returns a
 * fixed result. Events and the result say "mock" so nobody mistakes it for real model output.
 */
export class MockTaskRunner implements TaskRunner {
  readonly kind = "mock";

  async run(ctx: TaskContext): Promise<TaskOutcome> {
    ctx.assertLive();
    const m = ctx.profile.mock ?? {};
    const steps = m.steps ?? 2;
    try {
      for (let i = 1; i <= steps; i++) {
        await sleep(m.stepMs ?? 20, ctx.signal);
        ctx.progress({ text: `mock step ${i}/${steps}`, turns: i });
        if (i === 1 && m.tool) {
          const d = await ctx.requestPermission(m.tool.name, m.tool.input);
          if (!d.allow) return { status: "failed", error: `mock: tool ${m.tool.name} denied (${d.message ?? "no reason"})`, turns: i, costUsd: 0 };
          ctx.progress({ tool: m.tool.name, turns: i });
        }
      }
    } catch {
      return { status: "cancelled", turns: 0, costUsd: 0 };
    }
    if (m.fail) return { status: "failed", error: "mock: scripted failure", turns: steps, costUsd: 0 };
    return { status: "completed", summary: `mock result (no model was called; prompt length ${ctx.prompt.length})`, turns: steps, costUsd: 0, usage: { inputTokens: 0, outputTokens: 0 } };
  }
}
