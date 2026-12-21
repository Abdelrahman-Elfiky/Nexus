import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { sampleDashboard } from "../src/dashboards.mjs";
import { rpc, sign, start } from "./helpers.mjs";

let s, id;
before(async () => {
  s = await start(18904);
  await fetch(new URL("/api/dashboards", s.resource), { headers: { authorization: `Bearer ${sign(s.resource)}` } });
  id = s.store.list()[0].id;
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

// Every way to read or write; returns the HTTP statuses and asserts nothing was changed or revealed.
async function refusedEverywhere(token) {
  const before = readFileSync(s.store.path, "utf8"), definition = sampleDashboard("x", "no", "no"), seen = [];
  /** @type {[string, object][]} */
  const calls = [["get_dashboard", { dashboardId: id }], ["list_dashboards", {}], ["create_dashboard", { definition }], ["update_dashboard", { dashboardId: id, revision: 1, definition }]];
  // Over MCP the document tools do not exist; a destination tool is included so that the scope refusal is exercised there too.
  for (const [name, args] of [...calls, ["destination_list", {}]]) {
    const r = await rpc(s.resource, token, "tools/call", { name, arguments: args });
    assert.ok(!JSON.stringify(r.body).includes("Sample sales") && !JSON.stringify(r.body).includes(id), name);
    if (name === "destination_list" || r.status !== 200) seen.push(r.status);
    else assert.ok(r.body.error || r.body.result?.isError, `${name} returns nothing over MCP`);
  }
  for (const path of ["/api/dashboards", `/api/dashboards/${id}`]) {
    const r = await fetch(new URL(path, s.resource), { headers: { authorization: `Bearer ${token}` } });
    const text = await r.text();
    assert.ok(!text.includes("Sample sales") && !text.includes(id), path);
    seen.push(r.status);
  }
  assert.equal(readFileSync(s.store.path, "utf8"), before);
  return [...new Set(seen)];
}

test("wrong audience and no audience: 401 everywhere", async () => {
  assert.deepEqual(await refusedEverywhere(sign(`${s.resource}-other`)), [401]);
  assert.deepEqual(await refusedEverywhere(sign(s.resource, { claims: { aud: undefined } })), [401]);
});
test("no dashboard scope: 403 everywhere, and a new user gets nothing written", async () => {
  assert.deepEqual(await refusedEverywhere(sign(s.resource, { scope: "user:org:read" })), [403]);
  assert.deepEqual(await refusedEverywhere(sign(s.resource, { user: "user_bob", org: "org_b", scope: "user:org:read" })), [403]);
});
test("write scope without read scope cannot read", async () => {
  const token = sign(s.resource, { scope: "nexus:dashboards.write user:org:read" });
  const r = await rpc(s.resource, token, "tools/call", { name: "destination_list", arguments: {} });
  assert.equal(r.status, 403);
  assert.equal((await fetch(new URL(`/api/dashboards/${id}`, s.resource), { headers: { authorization: `Bearer ${token}` } })).status, 403);
});
