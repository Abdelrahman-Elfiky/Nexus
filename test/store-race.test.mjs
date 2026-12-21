// M7: two real Node.js processes writing one store. These use only the Store methods that existed before the repair, so they
// can be run against the old code, where they fail.
import assert from "node:assert/strict";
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

test("race: under continuous writes no acknowledged disconnect is lost, and the store always reads", async () => {
  const dir = folder(), s = new Store(`${dir}/store.json`);
  s.change((d) => { d.revoked["already|client_test"] = true; d.pad = "p".repeat(20000); });
  const reader = start(["read", dir]), writer = start(["churn", dir]), admin = start(["revoke-many", dir]);
  await sleep(500); writeFileSync(`${dir}/start`, "");
  const [w, a] = await Promise.all([result(writer), result(admin)]);
  writeFileSync(`${dir}/stop`, "");
  const r = await result(reader);
  assert.deepEqual(w.errors, {});
  assert.deepEqual(a, { acknowledged: 300, lost: 0, errors: {} });
  assert.deepEqual([r.forgot, r.errors], [0, {}]);
  assert.ok(r.reads > 0);
  assert.equal(s.isRevoked("u299", "client_test"), true);
});
