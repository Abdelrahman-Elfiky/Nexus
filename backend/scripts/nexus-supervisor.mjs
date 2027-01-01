// The ONE long-running Nexus host process. Started at Windows BOOT by the scheduled task "NexusBackend" (scripts/install-boot-service.ps1), as SYSTEM, no login needed.
// It: starts the backend, restarts it after any exit or when it stops answering, owns the (rotated) log, keeps the Tailscale service and Funnel up, and
// writes a one-line diagnosis whenever connectivity changes. It never touches data/, secrets or Clerk, and never kills a process it did not start.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { logLine, nextPause, decide, judgeHealth, keyExpiryDays } from "../src/supervisor-core.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const env = process.env;
const PORT = Number(env.NEXUS_SUP_PORT ?? 8787);
const LOG = env.NEXUS_SUP_LOG ?? `${ROOT}.state/backend.log`;
mkdirSync(`${ROOT}.state`, { recursive: true });
const STATE = env.NEXUS_SUP_STATE ?? `${ROOT}.state`;
const CMD = env.NEXUS_SUP_CMD ?? `${ROOT}src/server.mjs`;
const TICK = Number(env.NEXUS_SUP_TICK_MS ?? 15000);
const TS = "C:/Program Files/Tailscale/tailscale.exe";
const useFunnel = env.NEXUS_SUP_NOFUNNEL !== "1";
const say = (m) => logLine(LOG, `${new Date().toISOString()} supervisor ${m}`);

const origin = (env.NEXUS_SUP_ORIGIN ?? (existsSync(`${STATE}/public-origin.txt`) ? readFileSync(`${STATE}/public-origin.txt`, "utf8").trim() : "")).replace(/\/$/, "");
if (!/^https:\/\/[^/]+$/.test(origin) || /trycloudflare\.com$/.test(origin)) { console.error("public origin must be the stable https origin"); process.exit(2); }

// One supervisor only: a live pid in the lock file means we step aside.
mkdirSync(STATE, { recursive: true });
const lock = `${STATE}/supervisor.lock`;
// A pid in the lock only counts if that process is STILL a Nexus supervisor: after a reboot the number may belong to anything else.
const alive = (pid) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return /nexus-supervisor|nexus-sup/.test(execFileSync("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: "utf8", timeout: 15000, windowsHide: true })); }
  catch { return true; } // cannot tell: assume it is, never run two
};
if (existsSync(lock)) { const old = Number(readFileSync(lock, "utf8")); if (old && old !== process.pid && alive(old)) { console.error(`another supervisor runs (pid ${old})`); process.exit(0); } }
writeFileSync(lock, String(process.pid));

const portBusy = () => new Promise((r) => { const s = createConnection({ port: PORT, host: "127.0.0.1" }, () => { s.destroy(); r(true); }); s.on("error", () => r(false)); s.setTimeout(2000, () => { s.destroy(); r(false); }); });
async function health() {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/.well-known/oauth-protected-resource/mcp`, { signal: AbortSignal.timeout(5000) }); return judgeHealth(r.status, r.ok ? await r.json().catch(() => null) : null, origin); }
  catch (e) { return { ok: false, why: `no answer (${e.cause?.code ?? e.name})` }; }
}
async function publicState() {
  try { const r = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`, { signal: AbortSignal.timeout(8000) }); return r.status === 200 ? "up" : `http ${r.status}`; }
  catch (e) { return `unreachable (${e.cause?.code ?? e.name}: ${/ENOTFOUND|EAI_AGAIN/.test(e.cause?.code ?? "") ? "DNS or internet down on this PC" : "tunnel or internet"})`; }
}
const run = (file, args) => { try { return execFileSync(file, args, { encoding: "utf8", timeout: 20000, windowsHide: true }); } catch (e) { return String(e.stdout ?? "") + String(e.message ?? ""); } };
function ensureFunnel() {
  if (!useFunnel) return;
  if (!/RUNNING/.test(run("sc", ["query", "Tailscale"]))) { say("Tailscale service not running: starting it"); run("sc", ["start", "Tailscale"]); return; }
  const on = () => /Funnel on/i.test(run(TS, ["funnel", "status"]));
  if (!on()) { // a slow CLI answer is not an outage: look twice before changing anything
    if (on()) return;
    say("Funnel is off: enabling it for the backend port"); run(TS, ["funnel", "--bg", String(PORT)]);
  }
  if (Date.now() - lastKeyCheck > 6 * 3600 * 1000) { // the node key expires (180 days by default); say so long before the address dies
    lastKeyCheck = Date.now();
    try { const d = keyExpiryDays(JSON.parse(run(TS, ["status", "--json"]))); if (d !== null && d < 30) say(`WARNING: the Tailscale node key expires in ${d} days; sign in again or disable key expiry for this machine in the Tailscale admin console`); } catch { /* unreadable status: nothing to say */ }
  }
}

let lastKeyCheck = 0; let wake = () => {}; let waitUntil = 0, child = null, pause = 2000, startedAt = 0, fails = 0, lastPublic = "", stopping = false;
function start() {
  child = spawn(process.execPath, [CMD], { cwd: ROOT, env: { ...env, NEXUS_PUBLIC_ORIGIN: origin }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  startedAt = Date.now(); fails = 0;
  say(`started backend pid ${child.pid}`);
  const pipe = (d) => logLine(LOG, String(d).replace(/\n$/, ""));
  child.stdout.on("data", pipe); child.stderr.on("data", pipe);
  child.on("exit", (code, sig) => { say(`backend exited (${code ?? sig}) after ${Math.round((Date.now() - startedAt) / 1000)}s`); pause = nextPause(pause, Date.now() - startedAt); waitUntil = Date.now() + pause; child = null; wake(); });
}
const shutdown = () => { stopping = true; if (child) child.kill(); rmSync(lock, { force: true }); process.exit(0); };
process.on("SIGTERM", shutdown); process.on("SIGINT", shutdown);
process.on("uncaughtException", (e) => { say(`supervisor error: ${e?.message ?? e}; exiting so the task restarts it`); process.exit(1); });
process.on("unhandledRejection", (e) => { say(`supervisor rejection: ${e?.message ?? e}`); });
const control = `${STATE}/restart-backend`; // creating this file asks the RUNNING supervisor to restart its backend (a file in .state, no network surface)
say(`supervisor up (pid ${process.pid}), origin ${origin}`);

let tick = 0;
for (;;) {
  if (stopping) break;
  if (existsSync(control)) { rmSync(control, { force: true }); if (child) { say("restart requested through the control file"); child.kill(); await new Promise((r) => setTimeout(r, 2500)); } }
  const h = await health();
  const act = decide({ healthy: h.ok, childAlive: child !== null, portBusy: child ? true : await portBusy(), fails });
  if (act === "ok") fails = 0;
  else if (act === "wait") { fails++; say(`backend not answering (${h.why}); ${fails}/3`); }
  else if (act === "kill-and-restart") { say(`backend hung (${h.why}); restarting`); child.kill(); await new Promise((r) => setTimeout(r, 3000)); }
  else if (act === "foreign-process") { if (tick % 8 === 0) say(`port ${PORT} is taken by a process that does not answer as Nexus (${h.why}); not touching it`); }
  else if (act === "start" && Date.now() >= waitUntil) start();
  if (tick % 4 === 0) { // roughly once a minute
    ensureFunnel();
    const p = await publicState();
    if (p !== lastPublic) { say(`public address ${origin}: ${p}`); lastPublic = p; }
  }
  tick++;
  await new Promise((r) => { const t = setTimeout(r, TICK); wake = () => { clearTimeout(t); setTimeout(r, Math.max(0, waitUntil - Date.now()) + 200); }; });
}
