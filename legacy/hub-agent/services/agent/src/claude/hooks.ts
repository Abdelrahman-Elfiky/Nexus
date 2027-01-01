import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectGuard } from "../security/paths.js";
import { safeText } from "../security/redact.js";
import { writeJsonAtomic } from "../util/fsx.js";

/**
 * Claude Code hook ingestion (docs/claude-integration.md §4).
 *
 * Observes Claude Code sessions the user runs themselves. Claude Code runs our hook command
 * (`nexus-hook`), which forwards a reduced payload to the agent over 127.0.0.1. Only sessions whose
 * working directory is inside a registered project are tracked; everything else is dropped.
 * Prompts, tool inputs/outputs and transcript paths never leave the machine.
 */

export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Notification", "Stop", "SessionEnd"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
const TOOL_EVENTS = new Set<HookEvent>(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);

/** The fields the relay forwards (it drops everything else before sending). */
export const RELAY_FIELDS = ["hook_event_name", "session_id", "cwd", "tool_name", "message", "source", "reason", "notification_type"] as const;

export interface MonitoredSession {
  key: string;
  project: string;
  projectLabel: string;
  status: "active" | "waiting" | "idle" | "ended";
  startedAt: number;
  lastEventAt: number;
  lastTool?: string;
  toolCalls: number;
  toolFailures: number;
  lastNotification?: string;
}

export type HookSink = (topic: "session.update" | "session.notification", data: unknown, durable: boolean) => void;

export class HookMonitor {
  private readonly sessions = new Map<string, MonitoredSession>();

  constructor(private readonly guard: ProjectGuard, private readonly emit: HookSink, private readonly nowMs: () => number = Date.now) {}

  ingest(raw: unknown): { accepted: boolean; reason?: string } {
    if (!raw || typeof raw !== "object") return { accepted: false, reason: "not an object" };
    const p = raw as Record<string, unknown>;
    const ev = p.hook_event_name;
    if (typeof ev !== "string" || !(HOOK_EVENTS as readonly string[]).includes(ev)) return { accepted: false, reason: "unsupported event" };
    if (typeof p.session_id !== "string" || typeof p.cwd !== "string") return { accepted: false, reason: "missing session_id/cwd" };
    const project = this.guard.projectForPath(p.cwd);
    if (!project) return { accepted: false, reason: "not an authorized project" };
    // Session ids are hashed: the app can correlate events but cannot look the session up elsewhere.
    const key = createHash("sha256").update(`nexus-hook|${p.session_id}`).digest("base64url").slice(0, 16);
    const now = this.nowMs();
    let s = this.sessions.get(key);
    if (!s) {
      s = { key, project: project.id, projectLabel: project.label, status: "active", startedAt: now, lastEventAt: now, toolCalls: 0, toolFailures: 0 };
      this.sessions.set(key, s);
    }
    s.lastEventAt = now;
    const tool = typeof p.tool_name === "string" && TOOL_EVENTS.has(ev as HookEvent) ? safeText(p.tool_name, 64) : undefined;
    switch (ev as HookEvent) {
      case "SessionStart":
      case "UserPromptSubmit":
        s.status = "active";
        break;
      case "PreToolUse":
        s.status = "active";
        if (tool) s.lastTool = tool;
        break;
      case "PostToolUse":
        s.toolCalls++;
        break;
      case "PostToolUseFailure":
        s.toolFailures++;
        break;
      case "Notification":
        s.status = "waiting";
        s.lastNotification = typeof p.message === "string" ? safeText(p.message, 140) : "Claude Code needs attention";
        this.emit("session.notification", { key, project: s.project, projectLabel: s.projectLabel, message: s.lastNotification }, true);
        break;
      case "Stop":
        s.status = "idle";
        break;
      case "SessionEnd":
        s.status = "ended";
        break;
    }
    this.emit("session.update", { ...s }, ev === "SessionEnd" || ev === "Stop");
    this.prune();
    return { accepted: true };
  }

  list(): MonitoredSession[] {
    return [...this.sessions.values()].sort((a, b) => b.lastEventAt - a.lastEventAt);
  }

  private prune(): void {
    if (this.sessions.size <= 200) return;
    const ended = this.list().filter((s) => s.status === "ended").reverse();
    for (const s of ended) {
      if (this.sessions.size <= 200) break;
      this.sessions.delete(s.key);
    }
  }
}

// ---- Installing / removing hooks (explicit local command, per project) -----------------------

const MARKER = "hook-relay";

interface HookHandler { type: "command"; command: string; timeout?: number }
interface MatcherGroup { matcher?: string; hooks: HookHandler[] }
type HooksSection = Record<string, MatcherGroup[]>;

/** Path of the per-project, not-committed Claude Code settings file we write to. */
export function projectSettingsPath(projectRoot: string): string {
  return join(projectRoot, ".claude", "settings.local.json");
}

/**
 * Adds our hook handlers to `<project>/.claude/settings.local.json`, keeping every other setting and
 * hook as it is. Idempotent. `command` must contain "hook-relay" (the relay script path).
 */
export function installHooks(projectRoot: string, command: string): { path: string; added: number } {
  if (!command.includes(MARKER)) throw new Error("hook command must reference the hook-relay script");
  const path = projectSettingsPath(projectRoot);
  const settings = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  const hooks = (settings.hooks ?? {}) as HooksSection;
  let added = 0;
  for (const ev of HOOK_EVENTS) {
    const groups = (hooks[ev] ?? []).filter((g) => !g.hooks.some((h) => h.command.includes(MARKER)));
    groups.push({ ...(TOOL_EVENTS.has(ev) ? { matcher: "*" } : {}), hooks: [{ type: "command", command, timeout: 5 }] });
    hooks[ev] = groups;
    added++;
  }
  settings.hooks = hooks;
  writeJsonAtomic(path, settings);
  return { path, added };
}

export function uninstallHooks(projectRoot: string): { path: string; removed: number } {
  const path = projectSettingsPath(projectRoot);
  if (!existsSync(path)) return { path, removed: 0 };
  const settings = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const hooks = (settings.hooks ?? {}) as HooksSection;
  let removed = 0;
  for (const ev of Object.keys(hooks)) {
    const before = hooks[ev]!.length;
    const kept = hooks[ev]!.filter((g) => !g.hooks.some((h) => h.command.includes(MARKER)));
    removed += before - kept.length;
    if (kept.length) hooks[ev] = kept;
    else delete hooks[ev];
  }
  if (Object.keys(hooks).length) settings.hooks = hooks;
  else delete settings.hooks;
  writeJsonAtomic(path, settings);
  return { path, removed };
}
