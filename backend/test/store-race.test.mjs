// M7: two real Node.js processes writing one store. These use only the Store methods that existed before the repair, so they
// can be run against the old code, where they fail.
import assert from "node:assert/strict";
// These test the JSON file itself (damaged text, temp-file rename, file-level races). Under NEXUS_STORE_FORCE=sqlite there is no such file; test/store-sqlite.test.mjs holds the equivalent SQLite tests.
const JSON_ONLY = process.env.NEXUS_STORE_FORCE === "sqlite" ? "JSON-file mechanics; SQLite equivalents are in store-sqlite.test.mjs" : false;
import { writeFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { Store } from "../src/store.mjs";
import { appears, folder, result, sleep, start, stopChildren } from "./store-process.mjs";

afterEach(stopChildren);

for (const [name, op, holds, read, expected] of /** @type {any[]} */ ([
  ["a disconnect", "disconnect", false, (s) => s.isRevoked("synthetic-user", "client_test"), true],
  ["a reconnect", "reconnect", true, (s) => s.isRevoked("synthetic-user", "client_test"), false],
  ["a demotion", "demote", false, (s) => s.role("synthetic-user", "synthetic-org"), "viewer"],
])) {
  test(`race: ${name} made while another process is mid-write survives that write`, async () => {
    const dir = folder(), s = new Store(`${dir}/store.json`);
    s.setRole("synthetic-user", "synthetic-org", "editor");
    if (holds) s.setRevoked("synthetic-user", "client_test", true);
    const writer = start(["hold", dir]);
    await appears(`${dir}/entered`, writer);
    const admin = start([op, dir]);
    await sleep(700); // long enough for an unlocked write to have finished
    writeFileSync(`${dir}/go`, "");
    await result(writer); await result(admin);
    assert.equal(read(s), expected);
    assert.equal(s.read().seeded.held, true, "the other process's write is there too");
  });
}

test("race: under continuous writes no acknowledged disconnect is lost, and the store always reads", { skip: JSON_ONLY }, async () => {
  const dir = folder(), s = new Store(`${dir}/store.json`);
  s.change((d) => { d.revoked["already|client_test"] = true; d.pad = "p".repeat(20000); });
  const reader = start(["read", dir]), writer = start(["churn", dir]), admin = start(["revoke-many", dir]);
  await sleep(500); writeFileSync(`${dir}/start`, "");
  const [w, a] = await Promise.all([result(writer), result(admin)]);
  writeFileSync(`${dir}/stop`, "");
  const r = await result(reader);
  // The property is SAFETY: nothing acknowledged is ever lost, and the store always reads. Availability is not promised while the machine is saturated: a write that
  // cannot get the lock in time (or cannot rename over the store because the system holds it) is REFUSED, which is the designed fail-closed answer, never half-done.
  // Seen on a loaded Windows machine: 299 of 300 acknowledged, one refused, none lost. So refusals are allowed here, but only these, and each is counted.
  const REFUSALS = new Set(["lock_timeout", "EPERM", "EACCES", "EBUSY"]);
  const refused = (e) => Object.entries(e).reduce((n, [k, c]) => { assert.ok(REFUSALS.has(k), `unexpected failure kind: ${k}`); return n + c; }, 0);
  refused(w.errors);
  assert.equal(a.lost, 0, "an acknowledged disconnect was lost");
  assert.equal(a.acknowledged + refused(a.errors), 300, "every attempt was either acknowledged or refused");
  assert.equal(r.forgot, 0, "a read saw the disconnect missing");
  refused(r.errors);
  assert.ok(r.reads > 0);
  assert.equal(s.isRevoked("u299", "client_test"), true);
});
