import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { checkDashboard, sampleDashboard } from "../src/dashboards.mjs";
import { rpc, sign, start, directTool, asBrowser } from "./helpers.mjs";

const tool = (...a) => directTool(s, undefined)(...a);

let s, alice, bob;
before(async () => { s = await start(18902); alice = sign(s.resource); bob = sign(s.resource, { user: "user_bob", org: "org_b" }); });
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });
const api = (token, path = "/api/dashboards") => fetch(new URL(path, s.resource), { headers: token ? { authorization: `Bearer ${asBrowser(s.resource, token)}` } : {} });
const doc = (title) => sampleDashboard("x", title, "text");

test("without a token: 401 with the discovery challenge", async () => {
  const r = await rpc(s.resource, null, "tools/list");
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate"), /resource_metadata="http:\/\/localhost:18902\/\.well-known\/oauth-protected-resource\/mcp"/);
  const meta = await (await fetch(new URL("/.well-known/oauth-protected-resource/mcp", s.resource))).json();
  assert.equal(meta.resource, s.resource);
  assert.equal(meta.authorization_servers.length, 1);
  assert.equal((await api(null)).status, 401);
});
test("MCP handshake and tool list", async () => {
  const init = await rpc(s.resource, alice, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  assert.equal(init.body.result.protocolVersion, "2025-11-25");
  const list = await rpc(s.resource, alice, "tools/list");
  // MCP offers the consented navigation-metadata tools, the static schema and the pending-only proposal. The four document writes and every
  // approving action do not exist over MCP.
  assert.deepEqual(list.body.result.tools.map((t) => t.name).sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
});
test("create, update and read back through the API and the file", async () => {
  const made = await tool(s.resource, alice, "create_dashboard", { definition: doc("Created") });
  assert.equal(made.value.revision, 1, made.error);
  const changed = await tool(s.resource, alice, "update_dashboard", { dashboardId: made.value.id, revision: 1, definition: doc("Changed") });
  assert.equal(changed.value.revision, 2, changed.error);
  assert.equal((await (await api(alice, `/api/dashboards/${made.value.id}`)).json()).title, "Changed");
  assert.equal(JSON.parse(readFileSync(s.store.path, "utf8")).dashboards[made.value.id].definition.title, "Changed");
  const stale = await tool(s.resource, alice, "update_dashboard", { dashboardId: made.value.id, revision: 1, definition: doc("Stale") });
  assert.match(stale.error, /conflict/);
});
test("the Nexus validator refuses invalid documents", async () => {
  assert.equal(checkDashboard(doc("ok")).ok, true);
  for (const bad of [{}, { ...doc("x"), script: "alert(1)" }, { ...doc("x"), widgets: [{ id: "a", type: "html", html: "<b>" }] }])
    assert.ok((await tool(s.resource, alice, "create_dashboard", { definition: bad })).error);
});
test("another tenant's dashboard cannot be read, listed or changed", async () => {
  const mine = (await tool(s.resource, alice, "list_dashboards")).value[0].id;
  const steal = await tool(s.resource, bob, "get_dashboard", { dashboardId: mine });
  const missing = await tool(s.resource, bob, "get_dashboard", { dashboardId: "d_none" });
  assert.equal(steal.value, undefined);
  assert.equal(steal.error, missing.error);
  assert.ok((await tool(s.resource, bob, "update_dashboard", { dashboardId: mine, revision: 1, definition: doc("stolen") })).error);
  assert.equal((await api(bob, `/api/dashboards/${mine}`)).status, 404);
  assert.ok(!(await tool(s.resource, bob, "list_dashboards")).value.some((d) => d.id === mine));
  assert.ok((await tool(s.resource, bob, "list_dashboards", { userId: "user_alice" })).error, "identity cannot be passed as an argument");
});
test("same organization, different user: still private", async () => {
  s.members.add("user_bob|org_a");
  const mine = (await tool(s.resource, alice, "list_dashboards")).value[0].id;
  assert.ok((await tool(s.resource, sign(s.resource, { user: "user_bob", org: "org_a" }), "get_dashboard", { dashboardId: mine })).error);
  s.members.delete("user_bob|org_a");
});
test("authentication is not authorization", async () => {
  // A perfectly valid token for an organization the user does not belong to.
  assert.equal((await api(sign(s.resource, { user: "user_alice", org: "org_b" }))).status, 403);
  assert.equal((await api(sign(s.resource, { claims: { org_id: undefined } }))).status, 403);
  s.members.delete("user_alice|org_a");
  assert.equal((await api(alice)).status, 403, "removed from the organization: refused although the token is still valid");
  s.members.add("user_alice|org_a");
});
test("scopes, roles and disconnect", async () => {
  const readOnly = sign(s.resource, { scope: "nexus:dashboards.read user:org:read" });
  const r = await rpc(s.resource, sign(s.resource, { scope: "user:org:read" }), "tools/call", { name: "destination_list", arguments: {} });
  assert.equal(r.status, 403);
  assert.match(r.headers.get("www-authenticate"), /insufficient_scope/);
  assert.equal((await api(sign(s.resource, { scope: "user:org:read" }))).status, 403);
  s.store.setRole("user_alice", "org_a", "viewer");
  assert.match((await tool(s.resource, alice, "create_dashboard", { definition: doc("no") })).error, /forbidden/);
  assert.ok((await tool(s.resource, alice, "list_dashboards")).value);
  s.store.setRole("user_alice", "org_a", "editor");
  s.store.setRevoked("user_alice", "client_test", true);
  assert.equal((await rpc(s.resource, alice, "tools/list")).status, 403);
  s.store.setRevoked("user_alice", "client_test", false);
  s.store.setRevoked("user_alice", "nexus-web", true);
  assert.equal((await api(alice)).status, 403);
  s.store.setRevoked("user_alice", "nexus-web", false);
  assert.equal((await api(alice)).status, 200);
  assert.equal((await fetch(new URL("/api/dashboards", s.resource), { headers: { authorization: `Bearer ${alice}` } })).status, 403, "an OAuth token reads nothing over /api");
});
test("unknown tools, browsers and wrong Host are refused; logs hold no tokens", async () => {
  assert.ok((await tool(s.resource, alice, "run_command", { cmd: "whoami" })).error);
  assert.equal((await fetch(s.resource, { method: "POST", headers: { origin: "https://evil.example", authorization: `Bearer ${alice}` }, body: "{}" })).status, 403);
  const http = await import("node:http");
  const status = await new Promise((done) => http.request({ host: "127.0.0.1", port: 18902, path: "/mcp", headers: { host: "evil.example" } }, (res) => done(res.statusCode)).end());
  assert.equal(status, 421);
  await api("junk.token.value");
  const logs = s.logs.join("\n");
  assert.ok(logs.length > 0);
  assert.ok(!logs.includes(alice) && !logs.includes(bob) && !/eyJ/.test(logs) && !/sk_test_/.test(logs));
});

import { resourceUrl } from "../src/config.mjs";
test("the public MCP resource must be a plain https origin on a public host; unset means local only", () => {
  assert.equal(resourceUrl(8787, undefined), "http://localhost:8787/mcp");
  assert.equal(resourceUrl(8787, "https://abc-def.trycloudflare.com"), "https://abc-def.trycloudflare.com/mcp");
  for (const bad of ["http://abc.example.com", "https://localhost", "https://127.0.0.1", "https://abc.example.com/x", "https://u:p@abc.example.com", "https://abc.example.com/?q=1"]) assert.throws(() => resourceUrl(8787, bad), bad);
});
