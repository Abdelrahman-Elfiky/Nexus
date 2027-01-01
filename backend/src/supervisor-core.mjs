// Pure and small-I/O helpers for the Nexus supervisor (scripts/nexus-supervisor.mjs). No secrets are read or logged here.
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from "node:fs";

/** Size-based rotation: log -> log.1 -> ... -> log.<keep>; the oldest is removed. Returns true when it rotated. */
export function rotateIfNeeded(path, maxBytes = 5 * 1024 * 1024, keep = 5) {
  if (!existsSync(path) || statSync(path).size < maxBytes) return false;
  rmSync(`${path}.${keep}`, { force: true });
  for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
  renameSync(path, `${path}.1`);
  return true;
}

/** Appends a line (rotating first). Never throws: a full disk must not kill the supervisor. */
export function logLine(path, text, opts) {
  try { rotateIfNeeded(path, opts?.maxBytes, opts?.keep); appendFileSync(path, text.endsWith("\n") ? text : `${text}\n`); } catch { /* nothing sensible left to do */ }
}

/** Restart delay: doubles from 2 s up to 60 s; a run that lasted a minute counts as healthy and resets it. */
export function nextPause(previous, ranMs) {
  if (ranMs >= 60000) return 2000;
  return Math.min(Math.max(previous, 1000) * 2, 60000);
}

/** What to do about the local backend, from facts only. `failsToRestart` consecutive failed health checks of a live child mean it is hung. */
export function decide({ healthy, childAlive, portBusy, fails, failsToRestart = 3 }) {
  if (healthy) return "ok";
  if (childAlive) return fails + 1 >= failsToRestart ? "kill-and-restart" : "wait";
  if (portBusy) return "foreign-process"; // something else owns the port and does not answer as Nexus: report, never kill what we did not start
  return "start";
}

/** The backend's own answer, judged: it must be Nexus, advertising THIS stable origin. */
export function judgeHealth(status, body, origin) {
  if (status !== 200) return { ok: false, why: `health answered ${status ?? "nothing"}` };
  if (body?.resource !== `${origin}/mcp`) return { ok: false, why: `resource is ${body?.resource ?? "missing"}, expected ${origin}/mcp` };
  return { ok: true, why: "ok" };
}

/** Days until the Tailscale node key expires (null if unknown). An expired key silently takes the public address down until someone signs in again. */
export function keyExpiryDays(statusJson, now = Date.now()) {
  const t = Date.parse(statusJson?.Self?.KeyExpiry ?? "");
  return Number.isFinite(t) ? Math.floor((t - now) / 86400000) : null;
}
