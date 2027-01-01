// The whole onboarding journey for TWO BRAND-NEW customers, with nobody preparing anything for them: no pre-made workspace, role, sharing, grant or source.
// Real HTTP, the real native phone sign-in verifier, the real provisioning code (against a stand-in for Clerk's organization API), real MCP tools, real approval route.
// SYNTHETIC: this proves Nexus's side. It is NOT a real Claude account, a real Clerk user, or Claude Desktop (see CLAUDE-SELF-SERVICE.md).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { createWorkspaces } from "../src/workspaces.mjs";
import { allowMcp, sign, start, tool } from "./helpers.mjs";
import { SHARING_ACK } from "../src/app.mjs";
import { DELETION_ACK, DELETION_PHRASE } from "../src/account-deletion.mjs";

const AUD = "nexus-mobile-native-app", CLAUDE_1 = "claude_new_1", CLAUDE_2 = "claude_new_2";
const N1 = { user: "user_NewCustomerOne1" }, N2 = { user: "user_NewCustomerTwo2" };
const orgs = [];
const api = {
  async listPersonal(u) { return orgs.filter((o) => o.mark === u).map((o) => ({ id: o.id, createdAt: o.at })); },
  async findAdoptable() { return null; },
  async tag() {},
  async create({ userId }) { const o = { id: `org_new${orgs.length + 1}`, mark: userId, at: orgs.length + 1 }; orgs.push(o); return o.id; },
  async remove() {},
};
let s;
const native = (t) => sign(AUD, { user: t.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: undefined, scope: undefined, client_id: undefined, sid: `sess_${t.user}` } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", "x-nexus-features": "bundle-review", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, text, json };
};
const dash = (id) => ({ nds: 2, id, revision: 1, title: id, data: { t: { source: "file-1", dataset: "data", select: ["a", "b"], aggregates: [{ field: "b", fn: "sum", as: "total" }] } }, widgets: [{ id: "m1", type: "metric", title: "T", data: "t", value: { field: "total", aggregate: "sum" }, format: "integer" }], layout: { wide: [["m1"]], compact: [["m1"]] } });
const CSV1 = "a,b\nx,1\ny,2\n";
const P = "/api/mobile/v1/proposals";

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "nx-onboard-"));
  const store = new Store(join(dir, "store.json"));
  const ws = createWorkspaces({ store, api });
  let members; // the stand-in for Clerk's membership answer: a person belongs to the workspace Nexus provisioned for them
  s = await start(19295, { store, nativeAudience: AUD, nativeWorkspace: async (u) => { const org = await ws(u); members?.add(`${u}|${org}`); return org; } });
  members = s.members; s.members.clear();
});
after(() => s.close());
const orgOf = (t) => s.store.workspaceOf(t.user);
const mcp = (t, client) => sign(s.resource, { user: t.user, org: orgOf(t), claims: { client_id: client } });

test("a new customer's first sign-in provisions their own workspace; nothing is shared with anyone, sharing is off", async () => {
  assert.equal(orgOf(N1) ?? undefined, undefined);
  const me1 = await call(native(N1), "GET", "/api/mobile/v1/me"), me2 = await call(native(N2), "GET", "/api/mobile/v1/me");
  assert.equal(me1.status, 200, me1.text); assert.equal(me2.status, 200, me2.text);
  assert.notEqual(me1.json.orgId, me2.json.orgId, "separate workspaces");
  assert.equal(me1.json.role, "editor");
  assert.equal(orgs.length, 2);
  for (const t of [N1, N2]) assert.equal((await call(native(t), "GET", "/api/mobile/v1/sharing")).json.enabled, false);
  for (const [t, c] of [[N1, CLAUDE_1], [N2, CLAUDE_2]]) assert.ok((await tool(s.resource, mcp(t, c), "nexus_status")).error, "no Claude access before the customer allows it");
});

test("each new customer connects their own Claude with nothing but app actions, proposes a CSV bundle, and approves it on their phone", async () => {
  for (const [t, c, id] of [[N1, CLAUDE_1, "onb-one"], [N2, CLAUDE_2, "onb-two"]]) {
    assert.equal((await call(native(t), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
    assert.ok((await tool(s.resource, mcp(t, c), "nexus_status")).error, "sharing alone is not authorization");
    allowMcp(s.consent, t.user, orgOf(t), c, "T3"); // the phone app's Allow button
    const r = await tool(s.resource, mcp(t, c), "propose_dashboard", { definition: dash(id), files: [{ ref: "file-1", name: `Data of ${id}`, csv: CSV1 }] });
    assert.equal(r.error, undefined, r.error);
    const row = (await call(native(t), "GET", P)).json.find((x) => x.id === r.value.proposalId);
    assert.ok(row, "it appears in this customer's app");
    assert.equal((await call(native(t), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status, 200);
  }
  const mine = (t) => Object.values(s.store.read().userSources).filter((x) => x.ownerId === t.user);
  assert.equal(mine(N1).length, 1); assert.equal(mine(N2).length, 1);
  const own = Object.values(s.store.read().dashboards).filter((d) => d.ownerId === N1.user);
  assert.ok(own.length >= 1); assert.ok(own.every((d) => d.orgId === orgOf(N1)), "every dashboard is in this customer's own workspace");
});

test("neither customer can see or touch the other's proposals, and a Claude token never approves", async () => {
  const r = await tool(s.resource, mcp(N1, CLAUDE_1), "propose_dashboard", { definition: dash("onb-three"), files: [{ ref: "file-1", name: "Another one", csv: "a,b\nq,9\n" }] });
  const row = (await call(native(N1), "GET", P)).json.find((x) => x.id === r.value.proposalId);
  assert.equal((await call(native(N2), "GET", `${P}/${row.id}`)).status, 404);
  assert.equal((await call(native(N2), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status, 404);
  assert.ok([401, 403, 404].includes((await call(mcp(N1, CLAUDE_1), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status));
  assert.equal(Object.values(s.store.read().userSources).filter((x) => x.ownerId === N1.user).length, 1, "nothing was created without the phone approval");
});

test("revoking sharing stops an existing Claude session at once; the other customer is unaffected; reconnecting needs the customer's own Allow", async () => {
  const live = mcp(N1, CLAUDE_1);
  assert.equal((await tool(s.resource, live, "nexus_status")).error, undefined);
  assert.equal((await call(native(N1), "POST", "/api/mobile/v1/sharing/disable", {})).status, 200);
  assert.ok((await tool(s.resource, live, "nexus_status")).error, "the already-open session is refused");
  assert.equal((await tool(s.resource, mcp(N2, CLAUDE_2), "nexus_status")).error, undefined);
  assert.equal((await call(native(N1), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
  assert.ok((await tool(s.resource, live, "nexus_status")).error, "re-enabling sharing alone does not reconnect Claude");
  allowMcp(s.consent, N1.user, orgOf(N1), CLAUDE_1, "T3");
  assert.equal((await tool(s.resource, live, "nexus_status")).error, undefined);
});

test("one customer deleting their account closes only theirs: the other keeps their workspace, sources, sharing and Claude", async () => {
  const t = native(N2);
  const prep = (await call(t, "POST", "/api/mobile/v1/account/deletion/prepare", {})).json;
  assert.equal((await call(t, "POST", "/api/mobile/v1/account/deletion", { confirmationId: prep.confirmationId, phrase: DELETION_PHRASE, acknowledge: DELETION_ACK })).status, 200);
  assert.equal((await call(native(N2), "GET", P)).status, 401, "the session that asked is revoked");
  const again = sign(AUD, { user: N2.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: undefined, scope: undefined, client_id: undefined, sid: "sess_second_device" } });
  assert.equal((await call(again, "GET", P)).status, 403, "a new sign-in on another device is closed too");
  { const r = await tool(s.resource, mcp(N2, CLAUDE_2), "nexus_status"); assert.ok(r.error !== undefined || r.status >= 400, "Claude is refused for the deleting customer"); }
  assert.equal((await call(native(N1), "GET", P)).status, 200);
  assert.equal((await tool(s.resource, mcp(N1, CLAUDE_1), "nexus_status")).error, undefined);
  assert.equal(Object.values(s.store.read().userSources).filter((x) => x.ownerId === N1.user).length, 1);
});
