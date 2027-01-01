// REAL processes (a real supervisor, a real child, real sockets, real kills): not mocks. Uses a fake backend that behaves like Nexus's health endpoint.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const origin = "https://stable-test.example.ts.net";
const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };
const up = async (port) => { try { const r = await fetch(`http://127.0.0.1:${port}/x`, { signal: AbortSignal.timeout(2000) }); return r.status === 200; } catch { return false; } };

async function withSupervisor(mode, body) {
  const dir = mkdtempSync(`${tmpdir()}/nx-sup-`), port = await freePort();
  const log = `${dir}/b.log`;
  const sup = spawn(process.execPath, [`${ROOT}scripts/nexus-supervisor.mjs`], { env: { ...process.env, NEXUS_SUP_PORT: String(port), NEXUS_SUP_LOG: log, NEXUS_SUP_STATE: `${dir}/state`, NEXUS_SUP_CMD: `${ROOT}test/fixtures/fake-backend.mjs`, NEXUS_SUP_ORIGIN: origin, NEXUS_SUP_NOFUNNEL: "1", NEXUS_SUP_TICK_MS: "500", MODE: mode, FAKE_FLAG: `${dir}/flag` }, stdio: "ignore" });
  try { await body({ port, log, dir, sup }); } finally { sup.kill(); await sleep(300); rmSync(dir, { recursive: true, force: true }); }
}
const text = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");

test("REAL: a backend that crashes is restarted by the supervisor and answers again", async () => {
  await withSupervisor("crash-once", async ({ port, log }) => {
    assert.ok(await until(() => text(log).includes("backend exited")), "the crash was noticed");
    assert.ok(await until(() => (text(log).match(/started backend/g) ?? []).length >= 2 && up(port), 40000), "a second backend started and answers");
  });
});

test("REAL: a backend that is killed from outside (task manager, crash, OOM) is restarted", async () => {
  await withSupervisor("ok", async ({ port, log }) => {
    assert.ok(await until(() => up(port)));
    const pid = Number(/started backend pid (\d+)/.exec(text(log))[1]);
    execFileSync("taskkill", ["/PID", String(pid), "/F"]);
    assert.ok(await until(() => (text(log).match(/started backend/g) ?? []).length >= 2 && up(port), 40000));
  });
});

test("REAL: a backend that stays alive but stops answering is detected as hung and replaced", async () => {
  await withSupervisor("hang-once", async ({ port, log }) => {
    assert.ok(await until(() => text(log).includes("hung"), 40000), "the hang was diagnosed in the log");
    assert.ok(await until(() => (text(log).match(/started backend/g) ?? []).length >= 2 && up(port), 40000));
  });
});

test("REAL: a second supervisor does not start a second backend", async () => {
  await withSupervisor("ok", async ({ port, log, dir }) => {
    assert.ok(await until(() => up(port)));
    const second = spawn(process.execPath, [`${ROOT}scripts/nexus-supervisor.mjs`], { env: { ...process.env, NEXUS_SUP_PORT: String(port), NEXUS_SUP_LOG: log, NEXUS_SUP_STATE: `${dir}/state`, NEXUS_SUP_CMD: `${ROOT}test/fixtures/fake-backend.mjs`, NEXUS_SUP_ORIGIN: origin, NEXUS_SUP_NOFUNNEL: "1" }, stdio: "ignore" });
    const code = await new Promise((r) => second.on("exit", r));
    assert.equal(code, 0, "it stepped aside");
    assert.equal((text(log).match(/started backend/g) ?? []).length, 1);
  });
});

test("REAL: a port taken by a foreign process is reported and never killed", async () => {
  const port = await freePort();
  const foreign = createServer((s) => s.on("error", () => {})).listen(port, "127.0.0.1"); // accepts connections, never speaks HTTP; the probing supervisor may reset them, which must not fail the test
  const dir = mkdtempSync(`${tmpdir()}/nx-sup-`), log = `${dir}/b.log`;
  const sup = spawn(process.execPath, [`${ROOT}scripts/nexus-supervisor.mjs`], { env: { ...process.env, NEXUS_SUP_PORT: String(port), NEXUS_SUP_LOG: log, NEXUS_SUP_STATE: `${dir}/state`, NEXUS_SUP_CMD: `${ROOT}test/fixtures/fake-backend.mjs`, NEXUS_SUP_ORIGIN: origin, NEXUS_SUP_NOFUNNEL: "1", NEXUS_SUP_TICK_MS: "400" }, stdio: "ignore" });
  try {
    assert.ok(await until(() => text(log).includes("taken by a process that does not answer as Nexus")));
    assert.equal((text(log).match(/started backend/g) ?? []).length, 0);
  } finally { sup.kill(); foreign.close(); await sleep(300); rmSync(dir, { recursive: true, force: true }); }
});

test("REAL: the control file makes the running supervisor restart its backend (the way recovery is exercised under the registered task)", async () => {
  await withSupervisor("ok", async ({ port, log, dir }) => {
    assert.ok(await until(() => up(port)));
    writeFileSync(`${dir}/state/restart-backend`, "1");
    assert.ok(await until(() => text(log).includes("restart requested") && (text(log).match(/started backend/g) ?? []).length >= 2 && up(port), 40000));
    assert.equal(existsSync(`${dir}/state/restart-backend`), false, "the request was consumed");
  });
});
