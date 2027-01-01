import { randomBytes } from "node:crypto";
import { isAbsolute, relative } from "node:path";
import type { ProfileSpec } from "../config.js";
import { StateCipher } from "../security/at-rest.js";
import type { ProjectGuard } from "../security/paths.js";
import { redactValue, safeText, scrubPaths } from "../security/redact.js";
import { homedir } from "node:os";
import type { StateStore } from "../state.js";
import type { ProfileManager } from "./profiles.js";

export type TaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
const TERMINAL: TaskStatus[] = ["completed", "failed", "cancelled", "interrupted"];

/** In memory. On disk, everything derived from user or model text is encrypted (see `persist`). */
interface TaskRecord {
  id: string;
  profile: string;
  project: string;
  title: string;
  /** Held only while the task is queued or about to run. */
  prompt?: string;
  status: TaskStatus;
  requestedBy: string;
  /** Unix seconds: the task may not START at or after this (the requesting command's expiry). */
  startBy?: number;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  turns?: number;
  costUsd?: number;
  usage?: { inputTokens: number; outputTokens: number };
  summary?: string;
  error?: string;
  progress?: string;
  waitingPermission?: boolean;
  mock?: boolean;
}

interface SealedText {
  title: string;
  prompt?: string;
  summary?: string;
  error?: string;
}

type StoredTask = Omit<TaskRecord, "title" | "prompt" | "summary" | "error" | "progress" | "waitingPermission"> & { sealed: string };

/** Binds a sealed blob to its task, profile, project and queued-ness, so a tampered state file cannot redirect a prompt. */
const aad = (t: { id: string; profile: string; project: string; status: TaskStatus }) =>
  JSON.stringify([t.id, t.profile, t.project, t.status === "queued" ? "queued" : "history"]);

export interface PendingPermissionView {
  id: string;
  taskId: string;
  tool: string;
  summary: string;
  expiresAt: number;
}

export interface UsageTotals {
  tasks: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

const USAGE_DAYS = 90;

/** What leaves the machine: no prompt, redacted short texts. */
export type PublicTask = Omit<TaskRecord, "prompt" | "startBy">;

export class TaskError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

interface PendingPermission {
  id: string;
  taskId: string;
  tool: string;
  summary: string;
  expiresAt: number;
  resolve: (d: { allow: boolean; message?: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type TaskEventSink = (topic: "task.status" | "task.progress" | "task.permission" | "task.permission.resolved", data: unknown, durable: boolean) => void;

const MAX_HISTORY = 200;
const PATH_KEYS = ["file_path", "path", "notebook_path", "directory", "cwd"];
const ALWAYS_ASK = ["Bash", "Grep"];

export class TaskManager {
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly running = new Map<string, AbortController>();
  private readonly permissions = new Map<string, PendingPermission>();
  private queue: string[] = [];
  private closed = false;
  private cipher = StateCipher.ephemeral();
  private loaded = false;

  constructor(
    private readonly profiles: ProfileManager,
    private readonly guard: ProjectGuard,
    private readonly state: StateStore,
    private readonly emit: TaskEventSink,
    private readonly limits: { maxConcurrentTasks: number; maxQueuedTasks: number },
    private readonly nowMs: () => number = Date.now,
  ) {
  }

  /**
   * Installs the at-rest key and loads saved tasks. Offline recovery: tasks that were running when the
   * agent stopped cannot be resumed (the model session died with the process) → "interrupted".
   * Queued tasks are started again, but only if their prompt decrypts and authenticates.
   */
  restore(cipher: StateCipher): void {
    this.cipher = cipher;
    if (!this.loaded) {
      for (const raw of this.state.data.tasks as (StoredTask & { title?: string; prompt?: string })[]) this.load(raw);
      this.loaded = true;
    }
    this.persist();
  }

  private load(raw: StoredTask & { title?: string; summary?: string; error?: string; prompt?: string }): void {
    const { sealed, prompt: _plain, ...meta } = raw;
    let text: SealedText;
    let unusable: string | undefined;
    if (typeof sealed === "string") {
      try {
        text = this.cipher.open<SealedText>(sealed, aad(meta));
      } catch {
        text = { title: "(unreadable task)" };
        unusable = "stored task could not be decrypted (wrong key or modified state file)";
      }
    } else {
      // Unencrypted record from an older build: keep the history, but never execute a plaintext prompt.
      text = { title: raw.title ?? "Task", ...(raw.summary ? { summary: raw.summary } : {}), ...(raw.error ? { error: raw.error } : {}) };
      unusable = "queued in the old unencrypted format; send it again";
    }
    const t: TaskRecord = { ...meta, ...text };
    if (t.status === "running") {
      t.status = "interrupted";
      t.endedAt = this.nowMs();
      t.error = "agent stopped while the task was running";
    }
    // Nothing queued before a restart runs afterwards: the request that asked for it has long expired.
    if (t.status === "queued") {
      t.status = "failed";
      t.endedAt = this.nowMs();
      t.error = unusable ?? "expired: the agent restarted before this task began; send it again";
    }
    delete t.prompt;
    this.tasks.set(t.id, t);
  }

  /** Starts queued work (call after the agent is wired up). */
  resume(): void {
    this.pump();
  }

  start(p: { profile: unknown; project: unknown; prompt: unknown; title?: unknown }, requestedBy: string, startBy: number): PublicTask {
    if (this.closed) throw new TaskError("unavailable", "agent is shutting down");
    const profile = this.profiles.get(p.profile);
    if (!profile) throw new TaskError("not_found", "unknown profile");
    const project = this.guard.get(p.project);
    if (!profile.projects.includes(project.id)) throw new TaskError("forbidden", "this profile is not allowed to work in this project");
    if (typeof p.prompt !== "string" || p.prompt.trim().length === 0 || p.prompt.length > 32_000) throw new TaskError("invalid", "prompt must be 1–32000 characters");
    if (p.title !== undefined && (typeof p.title !== "string" || p.title.length > 120)) throw new TaskError("invalid", "title too long");
    if (this.queue.length >= this.limits.maxQueuedTasks) throw new TaskError("busy", "task queue is full");
    const t: TaskRecord = {
      id: `tsk_${randomBytes(9).toString("base64url")}`,
      profile: profile.id, project: project.id,
      // The prompt itself never leaves the agent, not even as a derived title: without an explicit title
      // from the requesting app, paired viewers only see a neutral label.
      title: safeText(typeof p.title === "string" && p.title ? p.title : `Task in ${project.label}`, 80),
      prompt: p.prompt, status: "queued", requestedBy, startBy, createdAt: this.nowMs(),
      ...(profile.provider === "mock" ? { mock: true } : {}),
    };
    this.tasks.set(t.id, t);
    this.queue.push(t.id);
    this.changed(t);
    this.pump();
    return this.toPublic(this.tasks.get(t.id)!);
  }

  cancel(id: unknown): PublicTask {
    const t = typeof id === "string" ? this.tasks.get(id) : undefined;
    if (!t) throw new TaskError("not_found", "unknown task");
    if (t.status === "queued") {
      this.queue = this.queue.filter((x) => x !== t.id);
      this.finish(t, { status: "cancelled" });
    } else if (t.status === "running") {
      this.running.get(t.id)?.abort();
      // A task waiting for a permission answer must not hang until the prompt times out.
      for (const p of [...this.permissions.values()]) if (p.taskId === t.id) this.resolvePermission(p, { allow: false, message: "task cancelled" }, "agent");
    }
    return this.toPublic(t);
  }

  cancelAll(): number {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.status === "queued" || t.status === "running") {
        this.cancel(t.id);
        n++;
      }
    }
    return n;
  }

  get(id: unknown): PublicTask {
    const t = typeof id === "string" ? this.tasks.get(id) : undefined;
    if (!t) throw new TaskError("not_found", "unknown task");
    return this.toPublic(t);
  }

  list(filter: { status?: unknown; limit?: unknown } = {}): PublicTask[] {
    const limit = typeof filter.limit === "number" ? Math.min(Math.max(1, filter.limit), MAX_HISTORY) : 50;
    return [...this.tasks.values()]
      .filter((t) => (typeof filter.status === "string" ? t.status === filter.status : true))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((t) => this.toPublic(t));
  }

  /** Open permission prompts, so an app that reconnects can still answer them. */
  pendingPermissions(): PendingPermissionView[] {
    return [...this.permissions.values()].map((p) => ({ id: p.id, taskId: p.taskId, tool: p.tool, summary: p.summary, expiresAt: Math.floor(p.expiresAt / 1000) }));
  }

  /** Cost and tokens per profile over the last `days` local days (survives history pruning). */
  usage(days: unknown = 1): { days: number; total: UsageTotals; byProfile: Record<string, UsageTotals> } {
    const n = typeof days === "number" && Number.isInteger(days) ? Math.min(Math.max(1, days), USAGE_DAYS) : 1;
    const from = this.day(this.nowMs() - (n - 1) * 86_400_000);
    const zero = (): UsageTotals => ({ tasks: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 });
    const total = zero();
    const byProfile: Record<string, UsageTotals> = {};
    for (const [day, profiles] of Object.entries(this.state.data.usage ?? {})) {
      if (day < from) continue;
      for (const [id, u] of Object.entries(profiles)) {
        for (const into of [total, (byProfile[id] ??= zero())]) {
          into.tasks += u.tasks;
          into.costUsd = Math.round((into.costUsd + u.costUsd) * 1e6) / 1e6;
          into.inputTokens += u.inputTokens;
          into.outputTokens += u.outputTokens;
        }
      }
    }
    return { days: n, total, byProfile };
  }

  private day(ms: number): string {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  private record(t: TaskRecord): void {
    const ledger = (this.state.data.usage ??= {});
    const u = ((ledger[this.day(this.nowMs())] ??= {})[t.profile] ??= { tasks: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 });
    u.tasks++;
    u.costUsd += t.costUsd ?? 0;
    u.inputTokens += t.usage?.inputTokens ?? 0;
    u.outputTokens += t.usage?.outputTokens ?? 0;
    for (const day of Object.keys(ledger).sort().slice(0, -USAGE_DAYS)) delete ledger[day];
  }

  stats(): { running: number; queued: number; costUsdToday: number; completedToday: number; failedToday: number } {
    const dayStart = new Date(this.nowMs()).setHours(0, 0, 0, 0);
    let running = 0, queued = 0, completed = 0, failed = 0;
    for (const t of this.tasks.values()) {
      if (t.status === "running") running++;
      if (t.status === "queued") queued++;
      if ((t.endedAt ?? 0) >= dayStart) {
        if (t.status === "completed") completed++;
        if (t.status === "failed") failed++;
      }
    }
    return { running, queued, costUsdToday: Math.round(this.usage(1).total.costUsd * 10000) / 10000, completedToday: completed, failedToday: failed };
  }

  /** Answer to a remote tool-permission prompt. */
  respondPermission(permId: unknown, allow: unknown, device: string): { ok: true } {
    const p = typeof permId === "string" ? this.permissions.get(permId) : undefined;
    if (!p) throw new TaskError("not_found", "no such pending permission (expired or already answered)");
    if (typeof allow !== "boolean") throw new TaskError("invalid", "allow must be boolean");
    // Separation of authority: whoever asked for the work cannot also allow what it then wants to do.
    if (allow && this.tasks.get(p.taskId)?.requestedBy === device) throw new TaskError("forbidden", "the device that started a task cannot allow its tool requests; use another device");
    this.resolvePermission(p, allow ? { allow: true } : { allow: false, message: "Denied from Nexus app" }, device);
    return { ok: true };
  }

  /** Stop accepting work, cancel everything, deny pending permissions. */
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const p of [...this.permissions.values()]) this.resolvePermission(p, { allow: false, message: "agent shutting down" }, "agent");
    for (const c of this.running.values()) c.abort();
    const deadline = this.nowMs() + 5000;
    while (this.running.size > 0 && this.nowMs() < deadline) await new Promise((r) => setTimeout(r, 20));
  }

  /** Why a waiting task may no longer begin, if it may not. */
  private stale(t: TaskRecord): string | undefined {
    if (t.startBy !== undefined && Math.floor(this.nowMs() / 1000) >= t.startBy) return "expired: the request ran out before this task could begin; send it again";
    if (this.state.isRevoked(t.requestedBy)) return "the device that asked for this task was revoked";
    return undefined;
  }

  private expireQueued(): void {
    for (const id of [...this.queue]) {
      const t = this.tasks.get(id)!;
      const why = this.stale(t);
      if (!why) continue;
      this.queue = this.queue.filter((x) => x !== id);
      this.finish(t, { status: "failed", error: why });
    }
  }

  private pump(): void {
    if (this.closed) return;
    this.expireQueued();
    while (this.running.size < this.limits.maxConcurrentTasks) {
      const idx = this.queue.findIndex((id) => {
        const t = this.tasks.get(id)!;
        const prof = this.profiles.get(t.profile);
        const perProfile = [...this.running.keys()].filter((r) => this.tasks.get(r)!.profile === t.profile).length;
        return !prof?.maxConcurrent || perProfile < prof.maxConcurrent;
      });
      if (idx < 0) return;
      const id = this.queue.splice(idx, 1)[0]!;
      void this.execute(this.tasks.get(id)!);
    }
  }

  private async execute(t: TaskRecord): Promise<void> {
    const profile = this.profiles.get(t.profile);
    const ac = new AbortController();
    this.running.set(t.id, ac);
    t.status = "running";
    t.startedAt = this.nowMs();
    const assertLive = () => {
      const why = this.stale(t);
      if (why) throw new TaskError("expired", why);
    };
    const prompt = t.prompt ?? "";
    delete t.prompt; // not needed again: a running task is never resumed after a restart
    this.changed(t);
    try {
      if (!profile) throw new TaskError("not_found", "profile was removed");
      const project = this.guard.get(t.project);
      const env = await this.profiles.envFor(profile);
      assertLive(); // reading the credential can take a while
      const outcome = await this.profiles.runnerFor(profile).run({
        assertLive,
        taskId: t.id, prompt, cwd: project.root, profile, env, signal: ac.signal,
        requestPermission: (tool, input) => this.permission(t, profile, project.root, tool, input),
        progress: (p) => {
          if (p.turns !== undefined) t.turns = p.turns;
          t.progress = this.outbound(p.tool ? `using ${p.tool}` : p.text ?? "working", t.project, 120);
          this.emit("task.progress", { id: t.id, turns: t.turns, text: t.progress }, false);
        },
      });
      this.finish(t, ac.signal.aborted && outcome.status !== "completed" ? { ...outcome, status: "cancelled" } : outcome);
    } catch (e) {
      this.finish(t, { status: "failed", error: (e as Error).message });
    } finally {
      this.running.delete(t.id);
      for (const p of [...this.permissions.values()]) if (p.taskId === t.id) this.resolvePermission(p, { allow: false, message: "task ended" }, "agent");
      this.pump();
    }
  }

  private finish(t: TaskRecord, o: { status: TaskStatus; summary?: string; error?: string; costUsd?: number; turns?: number; usage?: { inputTokens: number; outputTokens: number } }): void {
    t.status = o.status;
    t.endedAt = this.nowMs();
    delete t.waitingPermission;
    delete t.prompt;
    if (o.summary !== undefined) t.summary = this.outbound(o.summary, t.project, 280);
    if (o.error !== undefined) t.error = this.outbound(o.error, t.project, 280);
    if (o.costUsd !== undefined) t.costUsd = o.costUsd;
    if (o.turns !== undefined) t.turns = o.turns;
    if (o.usage) t.usage = o.usage;
    if (t.startedAt !== undefined) this.record(t);
    this.changed(t);
  }

  /**
   * Tool permission decision, asked for EVERY tool call. Order: deny-list → path confinement (project
   * guard: real path, links, secret-file deny-list) → auto-approve list → ask the operator devices
   * (timeout = deny). Bash and Grep are always asked: their reach cannot be checked from the arguments.
   */
  private permission(t: TaskRecord, profile: ProfileSpec, root: string, tool: string, input: Record<string, unknown>): Promise<{ allow: boolean; message?: string }> {
    if (profile.denyTools?.includes(tool)) return Promise.resolve({ allow: false, message: `${tool} is disabled for this profile` });
    const outside = { allow: false, message: "path outside the project or a protected file is not allowed" };
    for (const k of PATH_KEYS) {
      const v = input[k];
      if (typeof v !== "string" || v.length === 0) continue;
      try {
        if (/(^|[\\/])\.\.([\\/]|$)/.test(v)) return Promise.resolve(outside);
        const rel = isAbsolute(v) ? relative(root, v) : v;
        if (isAbsolute(rel)) return Promise.resolve(outside);
        this.guard.resolve(t.project, rel);
      } catch {
        return Promise.resolve(outside);
      }
    }
    // File patterns must stay relative to the (already checked) search directory.
    for (const v of [tool === "Glob" ? input.pattern : undefined, input.glob]) {
      if (typeof v === "string" && (isAbsolute(v) || /^~|(^|[\\/{,])\.\.([\\/},]|$)/.test(v))) return Promise.resolve(outside);
    }
    if (ALWAYS_ASK.includes(tool)) return this.ask(t, profile, root, tool, input);
    if (profile.autoApproveTools?.includes(tool)) return Promise.resolve({ allow: true });
    return this.ask(t, profile, root, tool, input);
  }

  private ask(t: TaskRecord, profile: ProfileSpec, root: string, tool: string, input: Record<string, unknown>): Promise<{ allow: boolean; message?: string }> {
    const timeoutMs = (profile.permissionTimeoutSec ?? 120) * 1000;
    return new Promise((resolve) => {
      const id = `prm_${randomBytes(9).toString("base64url")}`;
      const summary = scrubPaths(summarizeInput(input, root), this.pathLabels(t.project));
      const p: PendingPermission = {
        id, taskId: t.id, tool, summary, expiresAt: this.nowMs() + timeoutMs, resolve,
        timer: setTimeout(() => this.resolvePermission(p, { allow: false, message: "No answer in time — denied" }, "timeout"), timeoutMs),
      };
      this.permissions.set(id, p);
      t.waitingPermission = true;
      this.changed(t);
      this.emit("task.permission", { id, taskId: t.id, tool, summary, expiresAt: Math.floor(p.expiresAt / 1000) }, true);
    });
  }

  private resolvePermission(p: PendingPermission, d: { allow: boolean; message?: string }, by: string): void {
    if (!this.permissions.delete(p.id)) return;
    clearTimeout(p.timer);
    const t = this.tasks.get(p.taskId);
    if (t) {
      delete t.waitingPermission;
      if (t.status === "running") this.changed(t);
    }
    this.emit("task.permission.resolved", { id: p.id, taskId: p.taskId, allow: d.allow, by: by === "timeout" || by === "agent" ? by : "device" }, true);
    p.resolve(d);
  }

  private changed(t: TaskRecord): void {
    this.persist();
    this.emit("task.status", this.toPublic(t), TERMINAL.includes(t.status) || t.status === "queued");
  }

  private pathLabels(projectId: string): { path: string; label: string }[] {
    const labels: { path: string; label: string }[] = [];
    try {
      labels.push({ path: this.guard.get(projectId).root, label: "<project>" });
    } catch {
      // project removed while the task was running
    }
    labels.push({ path: homedir(), label: "~" });
    return labels;
  }

  /** Redact secrets, hide absolute paths, cap the length. */
  private outbound(text: string, projectId: string, max: number): string {
    return safeText(scrubPaths(text, this.pathLabels(projectId)), max);
  }

  private persist(): void {
    const all = [...this.tasks.values()].sort((a, b) => a.createdAt - b.createdAt);
    while (all.length > MAX_HISTORY) {
      const drop = all.findIndex((x) => TERMINAL.includes(x.status));
      if (drop < 0) break;
      this.tasks.delete(all[drop]!.id);
      all.splice(drop, 1);
    }
    if (!this.loaded && this.state.data.tasks.length > 0) return; // never overwrite saved tasks that have not been read yet
    this.state.data.tasks = all.map((t) => this.store(t));
    this.state.save();
  }

  private store(t: TaskRecord): StoredTask {
    const { title, prompt, summary, error, progress: _progress, waitingPermission: _waiting, ...meta } = t;
    const text: SealedText = {
      title,
      ...(t.status === "queued" && prompt !== undefined ? { prompt } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(error !== undefined ? { error } : {}),
    };
    return { ...meta, sealed: this.cipher.seal(text, aad(t)) };
  }

  private toPublic(t: TaskRecord): PublicTask {
    const { prompt: _p, startBy: _s, ...rest } = t;
    return { ...rest };
  }
}

/** Short, redacted description of a tool input for the permission prompt: never the full content. */
export function summarizeInput(input: Record<string, unknown>, root: string): string {
  const cmd = input.command;
  if (typeof cmd === "string") return safeText(cmd.split("\n")[0] ?? "", 160);
  for (const k of PATH_KEYS) {
    const v = input[k];
    // Project-relative: absolute machine paths (user names, folder layout) do not leave the agent.
    if (typeof v === "string") return safeText(`${k}: ${isAbsolute(v) ? relative(root, v).replace(/\\/g, "/") : v}`, 160);
  }
  const keys = Object.keys(redactValue(input)).slice(0, 6);
  return safeText(`fields: ${keys.join(", ")}`, 160);
}
