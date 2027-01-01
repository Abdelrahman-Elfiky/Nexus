// Runtime control for the Windows PC that hosts Nexus. READ-ONLY by default.
//   node scripts/nexus-ctl.mjs status [--app-origin <origin>] [--connector-origin <origin>] [--tunnel-log <file>]
//   node scripts/nexus-ctl.mjs start-backend --origin <https origin>   starts the backend ONLY if nothing listens on its port and no node server runs; never touches data
// It never starts a tunnel and never changes an origin: a new tunnel address is a decision for a person (see RUNBOOK-RUNTIME.md).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, openSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createConnection } from "node:net";
import { lookup } from "node:dns/promises";
import { assessRuntime } from "../src/runtime-health.mjs";

const args = process.argv.slice(2), cmd = args[0];
const opt = (n, d = null) => { const i = args.indexOf(`--${n}`); return i > 0 ? args[i + 1] : d; };
const cfg = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8"));
const port = cfg.port ?? 8787;
const tasks = (image) => { try { return execFileSync("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).split("\n").filter((l) => l.startsWith('"')).map((l) => l.split('","')[1]).filter((p) => Number(p) !== process.pid); } catch { return []; } };
const portOpen = () => new Promise((res) => { const s = createConnection({ port, host: "127.0.0.1" }, () => { s.destroy(); res(true); }); s.on("error", () => res(false)); s.setTimeout(2000, () => { s.destroy(); res(false); }); });
const getJson = async (url) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); return { status: r.status, body: r.ok ? await r.json().catch(() => null) : null }; } catch { return { status: null, body: null }; } };

if (cmd === "status") {
  const logFile = opt("tunnel-log", fileURLToPath(new URL("../.state/tunnel.log", import.meta.url)));
  const urls = existsSync(logFile) ? [...readFileSync(logFile, "utf8").matchAll(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)].map((m) => m[0]) : [];
  const local = await getJson(`http://127.0.0.1:${port}/.well-known/oauth-protected-resource/mcp`);
  // A stable origin (Tailscale Funnel) recorded by the migration wins over any old Quick Tunnel log.
  const stableFile = new URL("../.state/public-origin.txt", import.meta.url);
  const stable = existsSync(stableFile) ? readFileSync(stableFile, "utf8").trim() : null;
  const funnelUp = (() => { try { return /Funnel on/i.test(execFileSync("C:/Program Files/Tailscale/tailscale.exe", ["funnel", "status"], { encoding: "utf8", timeout: 8000 })); } catch { return false; } })();
  const tunnelOrigin = stable ?? urls.at(-1) ?? null;
  let publicDns = false, pub = { status: null };
  if (tunnelOrigin) { try { await lookup(new URL(tunnelOrigin).hostname); publicDns = true; pub = await getJson(`${tunnelOrigin}/.well-known/oauth-protected-resource/mcp`); } catch {} }
  const facts = { backendLocal: local.status === 200, backendProcess: tasks("node.exe").length > 0, tunnelProcess: stable ? funnelUp : tasks("cloudflared.exe").length > 0, backendResource: local.body?.resource ?? null, tunnelOrigin, publicDns, publicStatus: pub.status, appOrigin: opt("app-origin"), connectorOrigin: opt("connector-origin") };
  const r = assessRuntime(facts);
  console.log(JSON.stringify({ ...r, facts: { ...facts } }, null, 2));
  process.exit(r.ok ? 0 : 1);
} else if (cmd === "start-backend") {
  const origin = opt("origin");
  if (!/^https:\/\/[^/]+$/.test(origin ?? "")) { console.error("--origin must be the CURRENT public https origin (see: status). Refusing to guess."); process.exit(2); }
  if (await portOpen()) { console.error(`Port ${port} already answers: a backend is running. Nothing started.`); process.exit(3); }
  if (tasks("node.exe").length) { console.error("A node process exists but the port is closed: it may be starting or stuck. Inspect it first. Nothing started."); process.exit(4); }
  const logPath = opt("log", fileURLToPath(new URL("../.state/backend.log", import.meta.url)));
  mkdirSync(new URL("../.state/", import.meta.url), { recursive: true });
  const out = openSync(logPath, "a");
  const child = spawn(process.execPath, ["src/server.mjs"], { cwd: new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), env: { ...process.env, NEXUS_PUBLIC_ORIGIN: origin }, detached: true, stdio: ["ignore", out, out], windowsHide: true });
  child.unref();
  console.log(`backend started (pid ${child.pid}) with origin ${origin}; check: node scripts/nexus-ctl.mjs status`);
} else { console.error("usage: status | start-backend --origin <origin>"); process.exit(2); }
