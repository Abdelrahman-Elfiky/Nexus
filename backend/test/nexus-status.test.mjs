// nexus_status for a phone-only customer: it must say THIS connection is authenticated and which workspace (by an opaque fingerprint), keep the legacy browser-tab
// facts apart from that, and say that approval happens in the Nexus mobile app. Synthetic tokens against the real app: not a real Claude Desktop check.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Store } from "../src/store.mjs";
import { allowMcp, sign, start, tool } from "./helpers.mjs";
import { SessionHub } from "../src/sessions.mjs";

const dash = (id) => ({ nds: 2, id, revision: 1, title: id, data: { t: { source: "file-1", dataset: "data", select: ["a", "b"], aggregates: [{ field: "b", fn: "sum", as: "total" }] } }, widgets: [{ id: "m1", type: "metric", title: "T", data: "t", value: { field: "total", aggregate: "sum" }, format: "integer" }], layout: { wide: [["m1"]], compact: [["m1"]] } });
const A = { user: "user_alice", org: "org_a" }, B = { user: "user_bob", org: "org_b" };
const CLIENT = "client_test";
let s;
before(async () => {
  s = await start(19351, { hub: new SessionHub() });
  for (const w of [A, B]) allowMcp(s.consent, w.user, w.org, CLIENT, "T3");
});
after(() => s.close());
const tok = (w, o = {}) => sign(s.resource, { user: w.user, org: w.org, ...o });
const status = async (w) => { const r = await tool(s.resource, tok(w), "nexus_status"); assert.equal(r.error, undefined, r.error); return r.value; };
const tab = (w, id) => assert.equal(s.hub.connect({ userId: w.user, orgId: w.org, tabId: id }, { send() {}, end() {} }, { closeAt: Date.now() + 60000 }).ok, true);

test("authenticated MCP connection with no legacy browser tab: authenticated is true and the browser link is reported as its own, separate fact", async () => {
  const v = await status(A);
  assert.equal(v.authenticated, true);
  assert.equal(v.phoneApprovalRequired, true);
  assert.equal(v.approval, "nexus_mobile_app");
  assert.equal(v.browserLinkConnected, false);
  assert.equal(v.browserLinkCode, "no_active_session");
  assert.match(v.workspace, /^wsf_[0-9a-f]{16}$/);
  // The legacy fields are still there, unchanged, for existing consumers.
  assert.equal(v.connected, false); assert.equal(v.code, "no_active_session");
});

test("a browser tab changes only the browser-link facts, never authentication", async () => {
  const before = await status(A);
  tab(A, "tab-status-alice-00000001");
  const after = await status(A);
  assert.equal(after.authenticated, true);
  assert.equal(after.browserLinkConnected, true);
  assert.equal(after.browserLinkCode, undefined);
  assert.equal(after.workspace, before.workspace, "the same workspace keeps its fingerprint");
  s.hub.disconnect({ userId: A.user, orgId: A.org, tabId: "tab-status-alice-00000001" });
  const gone = await status(A);
  assert.equal(gone.authenticated, true, "no tab does not mean the connection is down");
  assert.equal(gone.browserLinkConnected, false);
});

test("the fingerprint is stable for a workspace (across calls, tokens, people) and different for different workspaces", async () => {
  const one = (await status(A)).workspace, again = (await status({ user: "user_alice", org: "org_a" })).workspace;
  assert.equal(one, again);
  const other = (await status(B)).workspace;
  assert.notEqual(one, other);
  // A restart of the server keeps its key, so a second app with the same key agrees; a different key does not.
  const same = await start(19352);
  const diff = await start(19353, { fingerprintKey: Buffer.alloc(32, 9) });
  try {
    allowMcp(same.consent, A.user, A.org, CLIENT, "T3");
    const sv = await tool(same.resource, sign(same.resource, { user: A.user, org: A.org }), "nexus_status");
    assert.equal(sv.value.workspace, one, "same key, same workspace: same fingerprint");
    allowMcp(diff.consent, A.user, A.org, CLIENT, "T3");
    const dv = await tool(diff.resource, sign(diff.resource, { user: A.user, org: A.org }), "nexus_status");
    assert.notEqual(dv.value.workspace, one, "a different key gives a different fingerprint: it is keyed, not a plain hash");
  } finally { await same.close(); await diff.close(); }
});

test("the fingerprint is not a plain hash of the workspace id: it cannot be recomputed or enumerated without the server's key", async () => {
  const v = (await status(A)).workspace.slice(4);
  for (const algo of ["sha256", "sha1", "md5"]) assert.notEqual(createHash(algo).update(A.org).digest("hex").slice(0, 16), v);
  assert.equal(v.includes(A.org), false);
  assert.equal(JSON.stringify(await status(A)).includes(A.org), false);
});

test("unauthenticated, invalid and un-consented requests expose no workspace information", async () => {
  const wire = async (token) => { const r = await fetch(s.resource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nexus_status", arguments: {} } }) }); return `${r.status} ${[...r.headers].map(([k, v]) => `${k}:${v}`).join("\n")}\n${await r.text()}`; };
  const none = await wire(null);
  const forged = await wire(sign(s.resource, { user: A.user, org: A.org, key: (await import("node:crypto")).generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey }));
  const expired = await wire(tok(A, { claims: { exp: Math.floor(Date.now() / 1000) - 3600, iat: Math.floor(Date.now() / 1000) - 4000, nbf: Math.floor(Date.now() / 1000) - 4000 } }));
  const stranger = await wire(sign(s.resource, { user: "user_nobody_here", org: A.org }));
  for (const w of [none, forged, expired, stranger]) assert.doesNotMatch(w, /wsf_|authenticated|org_a|user_alice|nexus_mobile_app/);
  assert.match(none, /^401/);
  // Valid token, but this customer has not pressed Allow for this client: a bare refusal, still nothing about the workspace.
  const fresh = await start(19354);
  try {
    const r = await tool(fresh.resource, sign(fresh.resource, { user: A.user, org: A.org }), "nexus_status");
    assert.ok(r.error); assert.doesNotMatch(r.error, /wsf_|authenticated|org_a|user_alice/);
  } finally { await fresh.close(); }
});

test("phone approval stays mandatory: a Claude proposal is pending, creates nothing, and Claude's token cannot approve it", async () => {
  const dashboards = () => Object.keys(s.store.read().dashboards ?? {}).length;
  const had = dashboards();
  const p = await tool(s.resource, tok(A), "propose_dashboard", { definition: dash("status-prop") });
  assert.equal(p.error, undefined, p.error);
  assert.equal(dashboards(), had, "a proposal is not a dashboard");
  const base = new URL(s.resource).origin;
  const approve = await fetch(`${base}/api/mobile/v1/proposals/${p.value.proposalId}/approve`, { method: "POST", headers: { authorization: `Bearer ${tok(A)}`, "content-type": "application/json" }, body: "{}" });
  assert.notEqual(approve.status, 200, "an MCP token is not a phone session");
  assert.equal(dashboards(), had, "still nothing created");
  assert.equal((await status(A)).phoneApprovalRequired, true);
});

test("another tenant's information never appears: not their ids, fingerprint, tabs or proposals", async () => {
  tab(B, "tab-status-bob-000000001");
  const a = await status(A), b = await status(B);
  assert.equal(a.browserLinkConnected, false, "Bob's tab is invisible to Alice");
  assert.equal(b.browserLinkConnected, true);
  const text = JSON.stringify(a);
  for (const secret of [B.org, B.user, b.workspace, A.user]) assert.equal(text.includes(secret), false);
  s.hub.disconnect({ userId: B.user, orgId: B.org, tabId: "tab-status-bob-000000001" });
});
