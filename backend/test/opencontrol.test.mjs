// OFFLINE: the Destinations page "Open" control. It only navigates to #/v/<id>; the viewer then uses the existing
// ticket flow. Tokens are signed with a local test key; nothing fetches a destination address.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { sign, start, rpc, directTool } from "./helpers.mjs";

import { SessionHub } from "../src/sessions.mjs";
const tool = (...a) => directTool(s, new SessionHub())(...a);
import { openHref } from "../web/destinations.js";

let s, origin, alice, bob;
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const src = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), "utf8");

before(async () => {
  s = await start(18914);
  origin = new URL(s.resource).origin;
  alice = session({ user: "user_alice", org: "org_a" });
  s.members.add("user_bob|org_b");
  bob = session({ user: "user_bob", org: "org_b" });
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("Open only ever builds a #/v/<id> route from a well-formed id, never an address", () => {
  assert.equal(openHref("dst_0123456789abcdef"), "#/v/dst_0123456789abcdef");
  for (const bad of ["", null, undefined, 5, "a/b", "a b", "javascript:alert(1)", "https://evil.example", "../x", "a".repeat(65), "x#y", "x?y"]) assert.equal(openHref(bad), null, String(bad));
});

test("the Destinations page has an Open link per row, and the page never loads a site itself", () => {
  const page = src("destinations.js");
  assert.match(page, /"aria-label": `Open \$\{d\.name\}`/);
  assert.match(page, /openHref\(d\.id\)/);
  assert.ok(!/<iframe|"iframe"|createElement\("iframe"\)|\.src\s*=|fetch\(/.test(page), "no frame and no network call in the list page");
  assert.ok(!/d\.url/.test(page.split("openHref")[1]?.split("\n")[0] ?? ""), "the Open link does not use the stored address");
  assert.ok(!/Opening a destination inside Nexus is not available/.test(page), "stale text removed");
});

test("the Open route goes through the existing viewer: one rendering path, ticket from the server", () => {
  const viewer = src("viewer.js"), app = src("app.js");
  assert.match(viewer, /\/api\/destinations\/\$\{[^}]+\}\/view/, "the viewer asks the server for a ticket");
  assert.ok(viewer.includes("^\\/view\\/[A-Za-z0-9_-]{22,64}$"), "and accepts only a /view/<ticket> path back");
  assert.match(app, /mountFrame\(/);
  assert.equal((src("destinations.js").match(/mountFrame|\/view\//g) ?? []).length, 0, "no second rendering mechanism in the list page");
  assert.match(viewer, /Please sign in again\./, "an expired session is explained");
  assert.match(viewer, /error", why\)|set\("error"/, "a failed ticket request ends in the error state");
});

test("an authorized user opens their own destination; another user cannot", async () => {
  const mine = await (await api(alice, "POST", "/api/destinations", { name: "Sales", url: "https://sales.example.com/" })).json();
  const ok = await api(alice, "POST", `/api/destinations/${mine.id}/view`);
  assert.equal(ok.status, 200);
  const { src: path } = await ok.json();
  assert.match(path, /^\/view\/[A-Za-z0-9_-]{22,64}$/);
  const page = await fetch(new URL(path, s.resource));
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-src https:\/\/sales\.example\.com;/);
  assert.equal((await api(bob, "POST", `/api/destinations/${mine.id}/view`)).status, 404, "another user in another organization");
  assert.equal((await fetch(new URL(path, s.resource))).status, 404, "the ticket was single use");
});

test("a failed or expired ticket is handled safely", async () => {
  const mine = await (await api(alice, "POST", "/api/destinations", { name: "Docs", url: "https://docs.example.com/" })).json();
  assert.equal((await fetch(new URL("/view/AAAAAAAAAAAAAAAAAAAAAA", s.resource))).status, 404, "unknown ticket");
  assert.equal((await fetch(new URL("/view/not-a-ticket", s.resource))).status, 404, "malformed ticket");
  assert.equal((await api("garbage", "POST", `/api/destinations/${mine.id}/view`)).status, 401, "bad session");
  assert.equal((await api(alice, "POST", "/api/destinations/dst_0000000000000000/view")).status, 404, "deleted or unknown destination");
  await api(alice, "DELETE", `/api/destinations/${mine.id}`);
  const t = await api(alice, "POST", `/api/destinations/${mine.id}/view`);
  assert.equal(t.status, 404, "after deletion no ticket");
  const text = await t.text();
  assert.ok(!text.includes("docs.example.com"), "errors reveal nothing about the address");
});

test("navigation handlers are independent of the viewer: they still need a connected tab; MCP offers no navigation action", async () => {
  const oauth = sign(s.resource, { user: "user_alice", org: "org_a" });
  const list = await rpc(s.resource, oauth, "tools/list");
  const names = list.body.result.tools.map((t) => t.name);
  assert.deepEqual(names.sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"], "navigation actions are not offered to an outside program");
  const dest = await (await api(alice, "POST", "/api/destinations", { name: "Board", url: "https://board.example.com/" })).json();
  const r = await tool(s.resource, oauth, "destination_open", { destinationId: dest.id });
  assert.match(JSON.stringify(r), /no_active_session/, "with no tab linked nothing moves");
});
