// The REAL Claude Code client connects to the server using a locally signed test token (no sign-in, no model,
// no Clerk). Proves only that the client and this MCP server speak to each other. Run: node test/claude-handshake.mjs
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../src/config.mjs";
import { sign, start } from "./helpers.mjs";

const appData = `${process.env.LOCALAPPDATA}\\Claude-Data`;
const found = [];
const walk = (d, depth) => { for (const n of readdirSync(d)) { const p = join(d, n); if (n === "claude.exe") found.push(p); else if (depth < 4 && statSync(p).isDirectory() && (depth !== 1 || n === "claude-code")) walk(p, depth + 1); } };
walk(appData, 0);
const exe = found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

const s = await start(18904);
const profile = `${ROOT}.state/handshake-profile`;
mkdirSync(profile, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/i.test(k)));
env.CLAUDE_CONFIG_DIR = profile;
const run = (args) => new Promise((r) => execFile(exe, args, { env, cwd: profile, timeout: 90000 }, (e, o, x) => r((o + x).trim())));
try {
  const seen = [];
  await run(["mcp", "add", "--transport", "http", "--scope", "user", "handshake", s.resource, "--header", `Authorization: Bearer ${sign(s.resource)}`]);
  const list = await run(["mcp", "list"]);
  console.log(list.split("\n").filter((l) => l.startsWith("handshake")).join("\n").replace(/Bearer \S+/g, "Bearer <redacted>"));
  console.log("version:", await run(["--version"]));
  console.log("seeded on first authenticated request:", s.store.list().length === 1);
  process.exitCode = /Connected/.test(list) ? 0 : 1;
} finally {
  await s.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(s.dir, { recursive: true, force: true });
}
