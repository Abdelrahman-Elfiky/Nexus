import { spawn } from "node:child_process";
import { basename } from "node:path";
import type { CommandSpec } from "../config.js";
import type { ProjectGuard } from "../security/paths.js";
import { redactString } from "../security/redact.js";
import { minimalEnv } from "../util/env.js";

/**
 * Command execution policy (agent-security.md §5). There is no remote shell:
 *  * only commands declared in the local agent config can run, by id;
 *  * argv is fixed; callers may append at most `maxArgs` arguments, each fully matching `argPattern`
 *    and never starting with "-" (no option injection);
 *  * shells/interpreters never accept caller arguments;
 *  * no shell is involved (`shell: false`), cwd is the project root, the environment is an allow-list,
 *    there is a timeout and an output cap; output leaves the machine only as a redacted tail and only
 *    for projects with excerpts enabled.
 */

const SHELLS = /^(cmd|powershell|pwsh|bash|sh|zsh|fish|dash|ksh|csh|tcsh|wsl|python\d*(\.\d+)?|py|node|ruby|perl|php|osascript|deno|bun)(\.exe)?$/i;
const MAX_OUTPUT = 256 * 1024;

export class CommandError extends Error {
  constructor(readonly code: "not_found" | "invalid" | "forbidden", message: string) {
    super(message);
  }
}

export interface CommandResult {
  command: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  outputBytes: number;
  /** Redacted last part of combined output — only when the project allows excerpts. */
  tail?: string;
}

export class CommandPolicy {
  private readonly specs = new Map<string, CommandSpec>();

  constructor(specs: CommandSpec[], private readonly guard: ProjectGuard) {
    for (const s of specs) this.specs.set(s.id, s);
  }

  get(id: unknown): CommandSpec {
    const s = typeof id === "string" ? this.specs.get(id) : undefined;
    if (!s) throw new CommandError("not_found", "unknown command");
    return s;
  }

  list(): CommandSpec[] {
    return [...this.specs.values()];
  }

  /** Validates caller-supplied extra args against the declaration. Returns the final argv. */
  buildArgv(spec: CommandSpec, args: unknown): string[] {
    const extra = args === undefined ? [] : args;
    if (!Array.isArray(extra) || !extra.every((a) => typeof a === "string")) throw new CommandError("invalid", "args must be an array of strings");
    const max = spec.maxArgs ?? 0;
    if (extra.length > max) throw new CommandError("forbidden", `this command accepts at most ${max} extra argument(s)`);
    if (extra.length > 0) {
      if (SHELLS.test(basename(spec.argv[0]!))) throw new CommandError("forbidden", "shells and interpreters do not accept caller arguments");
      const re = new RegExp(`^(?:${spec.argPattern})$`);
      for (const a of extra) {
        if (a.length === 0 || a.length > 256 || a.startsWith("-") || /[\u0000-\u001f]/.test(a) || !re.test(a)) {
          throw new CommandError("forbidden", "argument rejected by the command policy");
        }
      }
    }
    return [...spec.argv, ...(extra as string[])];
  }

  run(spec: CommandSpec, argv: string[], signal?: AbortSignal): Promise<CommandResult> {
    const project = this.guard.get(spec.project);
    const started = Date.now();
    return new Promise((resolve) => {
      const child = spawn(argv[0]!, argv.slice(1), {
        cwd: project.root,
        shell: false,
        windowsHide: true,
        env: minimalEnv(),
        timeout: (spec.timeoutSec ?? 120) * 1000,
        stdio: ["ignore", "pipe", "pipe"],
        ...(signal ? { signal } : {}),
      });
      const chunks: Buffer[] = [];
      let size = 0;
      let total = 0;
      const onData = (b: Buffer) => {
        total += b.length;
        chunks.push(b);
        size += b.length;
        while (size > MAX_OUTPUT && chunks.length > 1) size -= chunks.shift()!.length;
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      let timedOut = false;
      const finish = (exitCode: number | null, sig: string | null) => {
        const out = Buffer.concat(chunks).toString("utf8");
        const res: CommandResult = { command: spec.id, exitCode, signal: sig, timedOut, durationMs: Date.now() - started, outputBytes: total };
        if (project.excerpts) res.tail = redactString(out.slice(-2000));
        resolve(res);
      };
      child.on("error", (e: NodeJS.ErrnoException) => {
        if (e.code === "ETIMEDOUT" || e.name === "AbortError") timedOut = e.code === "ETIMEDOUT";
        onData(Buffer.from(`\n[agent] failed to start or aborted: ${e.code ?? e.name}`));
      });
      child.on("close", (code, sig) => {
        if (sig === "SIGTERM" && Date.now() - started >= (spec.timeoutSec ?? 120) * 1000) timedOut = true;
        finish(code, sig);
      });
    });
  }
}
