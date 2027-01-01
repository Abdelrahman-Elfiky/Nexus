// Starts test/store-child.mjs processes. Temporary folders under .state (not in Git).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./store-child.mjs", import.meta.url));
const STATE = fileURLToPath(new URL("../.state/", import.meta.url));
export const folder = () => { mkdirSync(STATE, { recursive: true }); return mkdtempSync(`${STATE}test-store-`); };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const running = new Set();
/** For a test's cleanup: a failed assertion must not leave a child waiting for ever. */
export const stopChildren = () => { for (const p of running) p.kill("SIGKILL"); };

/** `done` resolves with the exit code and output. `exited()` says whether it has finished yet. */
export function start(args, script = CHILD) {
  const p = spawn(process.execPath, ["--no-warnings", script, ...args]);
  running.add(p); p.on("close", () => running.delete(p));
  let out = "", err = "", code;
  p.stdout.on("data", (c) => { out += c; }); p.stderr.on("data", (c) => { err += c; });
  const done = new Promise((resolve) => p.on("close", (c) => { code = c ?? -1; resolve({ code, out: out.trim(), err: err.trim() }); }));
  return { done, exited: () => code !== undefined, kill: () => { p.kill("SIGKILL"); return done; } };
}
/** The JSON a child prints when it has finished successfully. */
export async function result(child) {
  const r = await child.done;
  if (r.code !== 0) throw new Error(`child failed (${r.code}): ${r.err.slice(0, 500)}`);
  return r.out ? JSON.parse(r.out) : {};
}
export async function appears(path, child) {
  for (let i = 0; i < 2000 && !existsSync(path); i++) { if (child?.exited()) break; await sleep(5); }
  if (!existsSync(path)) throw new Error(`never appeared: ${path} ${(await child?.done)?.err ?? ""}`);
}
