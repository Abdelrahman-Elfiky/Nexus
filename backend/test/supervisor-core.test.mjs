import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { rotateIfNeeded, logLine, nextPause, decide, judgeHealth } from "../src/supervisor-core.mjs";

test("log rotation keeps a bounded number of files and drops the oldest", () => {
  const f = `${mkdtempSync(`${tmpdir()}/nx-rot-`)}/b.log`;
  for (let i = 1; i <= 8; i++) { writeFileSync(f, `gen${i}${"x".repeat(50)}`); rotateIfNeeded(f, 10, 3); }
  assert.equal(existsSync(`${f}.1`) && existsSync(`${f}.2`) && existsSync(`${f}.3`), true);
  assert.equal(existsSync(`${f}.4`), false);
  assert.match(readFileSync(`${f}.1`, "utf8"), /gen8/);
  logLine(f, "after"); assert.equal(readFileSync(f, "utf8"), "after\n");
});
test("restart pause grows, caps at 60 s and resets after a healthy run", () => {
  assert.equal(nextPause(2000, 1000), 4000); assert.equal(nextPause(40000, 1000), 60000); assert.equal(nextPause(60000, 1000), 60000); assert.equal(nextPause(60000, 90000), 2000);
});
test("decisions: healthy is left alone; a live but silent child is restarted only after 3 misses; a foreign owner of the port is never killed", () => {
  assert.equal(decide({ healthy: true, childAlive: true, portBusy: true, fails: 0 }), "ok");
  assert.equal(decide({ healthy: false, childAlive: true, portBusy: true, fails: 0 }), "wait");
  assert.equal(decide({ healthy: false, childAlive: true, portBusy: true, fails: 2 }), "kill-and-restart");
  assert.equal(decide({ healthy: false, childAlive: false, portBusy: true, fails: 0 }), "foreign-process");
  assert.equal(decide({ healthy: false, childAlive: false, portBusy: false, fails: 0 }), "start");
});
test("health must be Nexus advertising THIS stable origin", () => {
  const o = "https://x.ts.net";
  assert.equal(judgeHealth(200, { resource: `${o}/mcp` }, o).ok, true);
  assert.equal(judgeHealth(200, { resource: "https://old.trycloudflare.com/mcp" }, o).ok, false);
  assert.equal(judgeHealth(503, null, o).ok, false);
});
test("node-key expiry is read in whole days; unknown or garbage is null", async () => {
  const { keyExpiryDays } = await import("../src/supervisor-core.mjs");
  const now = Date.parse("2027-06-01T00:00:00Z");
  assert.equal(keyExpiryDays({ Self: { KeyExpiry: "2027-06-28T11:12:13Z" } }, now), 27);
  assert.equal(keyExpiryDays({ Self: {} }, now), null); assert.equal(keyExpiryDays(null, now), null); assert.equal(keyExpiryDays({ Self: { KeyExpiry: "x" } }, now), null);
});
