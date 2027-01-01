#!/usr/bin/env node
/**
 * nexus-hook — the command Claude Code runs for each hook event (installed with
 * `nexus-agent hooks install <project>`). Reads the hook JSON from stdin, keeps only the fields the
 * agent uses (no prompt, no tool input/output, no transcript path) and posts them to the local agent.
 * It never blocks or slows Claude Code: always exits 0, gives up after 2 seconds.
 */
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { RELAY_FIELDS } from "./claude/hooks.js";
import { defaultHome, homePaths } from "./home.js";

function argHome(): string {
  const i = process.argv.indexOf("--home");
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : defaultHome();
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of process.stdin) {
    size += (c as Buffer).length;
    if (size > 1024 * 1024) return;
    chunks.push(c as Buffer);
  }
  const raw = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  const reduced: Record<string, unknown> = {};
  for (const k of RELAY_FIELDS) if (raw[k] !== undefined) reduced[k] = raw[k];
  const paths = homePaths(argHome());
  const { port } = JSON.parse(readFileSync(paths.runtime, "utf8")) as { port: number };
  const token = readFileSync(paths.hookToken, "utf8").trim();
  const body = JSON.stringify(reduced);
  await new Promise<void>((resolve) => {
    const req = request({ host: "127.0.0.1", port, path: "/hook", method: "POST", timeout: 2000,
      headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => { res.resume(); res.on("end", resolve); });
    req.on("error", () => resolve());
    req.on("timeout", () => { req.destroy(); resolve(); });
    req.end(body);
  });
}

main().catch(() => undefined).finally(() => process.exit(0));
