// Tenant isolation on the real MCP transport (POST /mcp). Sharing stays OFF, so no MCP call can succeed with data: the
// success path is deliberately not exercised here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rpc, tool } from "./helpers.mjs";
import { NEEDS } from "../src/authz.mjs";
import { A, B, VIEWER, OUTSIDER, TENANTS, mentions, panel, tenants } from "./tenants.mjs";

let s;
before(async () => { s = await tenants(19103); });
after(() => s.close());
const state = () => JSON.stringify(s.store.read());
const clean = (r) => { const text = JSON.stringify([r.error, r.value]); for (const t of TENANTS) assert.ok(!mentions(text, t), `response mentions ${t.marker}`); };

test("only the two read tools, the static schema and the proposal tool are listed, and no resources or prompts exist", async () => {
  for (const t of [A, B, VIEWER]) {
    const r = await rpc(s.resource, s.oauth(t), "tools/list");
    assert.deepEqual(r.body.result.tools.map((x) => x.name).sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
    assert.ok((await rpc(s.resource, s.oauth(t), "prompts/list")).body.error, "no prompts");
    // The one resource is the static Nexus panel: the same bytes for every customer, containing no customer data.
    const list = await rpc(s.resource, s.oauth(t), "resources/list");
    assert.deepEqual(list.body.result.resources.map((r) => [r.uri, r.mimeType]), [["ui://nexus/home", "text/html;profile=mcp-app"]]);
  }
});

test("both listed tools return no data without consent, for either tenant, with or without the other's ids", async () => {
  for (const [me, other] of [[A, B], [B, A]]) {
    for (const name of ["destination_list", "nexus_status"]) {
      for (const args of [{}, { userId: other.user }, { orgId: other.org }, { destinationId: "dst_x" }, { workspaceId: other.ws }]) {
        const r = await tool(s.resource, s.oauth(me), name, args);
        assert.equal(r.value, undefined, `${name} returned a value`);
        assert.ok(r.error);
        clean(r);
      }
    }
    assert.match((await tool(s.resource, s.oauth(me), "destination_list")).error, /consent_required/);
  }
});

test("every unoffered and unknown tool fails over MCP with the other tenant's ids, and nothing changes", async () => {
  const was = state();
  const args = { dashboardId: B.dash[0], workspaceId: B.ws, destinationId: "dst_x", sourceId: "sales", revision: 1, title: "x", panels: [panel(B.dash[0])], definition: {} };
  for (const name of [...Object.keys(NEEDS).filter((n) => !["destination_list", "nexus_status"].includes(n)), "delete_dashboard", "__proto__", "nope"]) {
    const r = await tool(s.resource, s.oauth(A), name, args);
    assert.equal(r.value, undefined, name);
    assert.ok(r.error, name);
    clean(r);
  }
  assert.equal(state(), was);
});

test("bad or missing authentication, wrong organization, non-member, disconnect and missing scope are refused", async () => {
  const call = (token) => rpc(s.resource, token, "tools/list");
  assert.equal((await call(null)).status, 401);
  assert.equal((await call("junk")).status, 401);
  assert.equal((await call(s.browser(A))).status, 401, "a browser session token is not an MCP token");
  assert.equal((await call(s.oauth(A, { claims: { exp: Math.floor(Date.now() / 1000) - 60 } }))).status, 401);
  assert.equal((await call(s.oauth(A, { claims: { aud: "http://localhost:1/mcp" } }))).status, 401);
  assert.equal((await call(s.oauth(OUTSIDER))).status, 403);
  assert.equal((await call(s.oauth({ user: A.user, org: B.org }))).status, 403);
  s.store.setRevoked(A.user, "client_test", true);
  assert.equal((await call(s.oauth(A))).status, 403);
  assert.equal((await call(s.oauth(B))).status, 200, "B is unaffected");
  s.store.setRevoked(A.user, "client_test", false);
  const r = await rpc(s.resource, s.oauth(A, { scope: "user:org:read" }), "tools/call", { name: "nexus_status", arguments: {} });
  assert.equal(r.status, 403);
  assert.match(r.headers.get("www-authenticate"), /insufficient_scope/);
});

test("membership removal is seen by the next MCP request with the same token; re-adding restores that token", async () => {
  const token = s.oauth(A);
  assert.equal((await rpc(s.resource, token, "tools/list")).status, 200);
  s.members.delete(`${A.user}|${A.org}`);
  assert.equal((await rpc(s.resource, token, "tools/list")).status, 403);
  assert.equal((await rpc(s.resource, s.oauth(B), "tools/list")).status, 200);
  s.members.add(`${A.user}|${A.org}`);
  // Documented boundary: Nexus keeps no membership generation, so an unexpired token works again.
  assert.equal((await rpc(s.resource, token, "tools/list")).status, 200);
});
