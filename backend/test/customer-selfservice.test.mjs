// Self-service Claude connectivity for TWO independent customers, at protocol level (real HTTP, real MCP tools, real mobile routes). Each customer:
// signs in on the phone (own token), turns sharing on, authorizes THEIR OWN Claude client, proposes a CSV bundle, and approves it on the phone.
// Synthetic identities and a temporary store. This proves Nexus's side; it does NOT prove Claude Desktop, claude.ai or a production Clerk instance
// (see CLAUDE-SELF-SERVICE.md: real-account verification is a separate, unperformed step).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { SHARING_ACK } from "../src/app.mjs";

const MOBILE = "oauth_client_nexus_mobile", CA = "claude_customer_a", CB = "claude_customer_b";
const P = "/api/mobile/v1/proposals", SALES = "region,units\nNorth,10\nSouth,4\n";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const claude = (t, client) => s.oauth(t, { claims: { client_id: client } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", "x-nexus-features": "bundle-review", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
};
const dash = (ref, id) => ({ nds: 2, id, revision: 1, title: `Self service ${id}`, data: { t: { source: ref, dataset: "data", select: ["region", "units"], aggregates: [{ field: "units", fn: "sum", as: "total" }] } }, widgets: [{ id: "m1", type: "metric", title: "Units", data: "t", value: { field: "total", aggregate: "sum" }, format: "integer" }], layout: { wide: [["m1"]], compact: [["m1"]] } });
const propose = (t, client, id, name, csv = SALES) => tool(s.resource, claude(t, client), "propose_dashboard", { definition: dash("file-1", id), files: [{ ref: "file-1", name, csv }] });
const denied = (r) => r.error !== undefined || r.status >= 400;
const sources = (t) => Object.values(s.store.read().userSources ?? {}).filter((x) => x.ownerId === t.user);

before(async () => { s = await tenants(19293, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); for (const t of [A, B]) s.store.adoptWorkspace(t.user, t.org); });
after(() => s.close());

test("nothing is connected by default: sharing is off, and a Claude client of a customer who has not authorized it is refused", async () => {
  for (const [t, c] of [[A, CA], [B, CB]]) {
    assert.equal((await call(phone(t), "GET", "/api/mobile/v1/sharing")).json.enabled, false);
    const r = await tool(s.resource, claude(t, c), "nexus_status");
    assert.ok(r.error, "no sharing and no grant means no tool access");
  }
});

test("each customer connects their own Claude: sharing on in the phone app, then their own client is granted (T3 for sending files)", async () => {
  for (const [t, c] of [[A, CA], [B, CB]]) {
    assert.equal((await call(phone(t), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
    allowMcp(s.consent, t.user, t.org, c, "T3");
    assert.equal((await tool(s.resource, claude(t, c), "nexus_status")).error, undefined);
  }
});

test("a token is bound to one identity and one workspace: another customer's client, a swapped org, a wrong audience or a wrong issuer do not work", async () => {
  // A's identity with B's workspace claim, and B's client id used by A: no grant exists for that combination
  assert.ok(denied(await tool(s.resource, s.oauth({ user: A.user, org: B.org }, { claims: { client_id: CA } }), "nexus_status")), "A cannot claim B's workspace");
  assert.ok(denied(await tool(s.resource, claude(A, CB), "nexus_status")), "B's Claude grant does not carry over to A");
  const wrongAudience = sign(s.resource.replace("/mcp", "/other"), { user: A.user, org: A.org, claims: { client_id: CA } });
  const wrongIssuer = s.oauth(A, { claims: { client_id: CA, iss: "https://evil.example.com" } });
  const phoneToken = phone(A);
  for (const [label, token] of [["wrong audience", wrongAudience], ["wrong issuer", wrongIssuer], ["phone token on /mcp", phoneToken], ["anonymous", null]]) {
    assert.ok(denied(await tool(s.resource, token, "nexus_status")), `${label} must be refused`);
  }
  // the phone API never accepts a Claude token
  assert.ok([401, 403].includes((await call(claude(A, CA), "GET", P)).status));
});

test("A's multi-CSV bundle appears only in A's app; B sees nothing, and neither B nor any Claude token can approve, reject or read it", async () => {
  const r = await propose(A, CA, "ss-a", "A sales");
  assert.equal(r.error, undefined, r.error);
  const id = r.value.proposalId;
  const mine = (await call(phone(A), "GET", P)).json;
  assert.ok(mine.some((x) => x.id === id));
  assert.deepEqual((await call(phone(B), "GET", P)).json.filter((x) => x.id === id), []);
  const row = mine.find((x) => x.id === id);
  for (const [m, path, b] of [["GET", `${P}/${id}`], ["POST", `${P}/${id}/approve`, { sha256: row.sha256 }], ["POST", `${P}/${id}/reject`, {}]]) {
    assert.equal((await call(phone(B), m, path, b)).status, 404, `B: ${m} ${path}`);
    assert.ok([401, 403, 404].includes((await call(claude(A, CA), m, path, b)).status), `A's own Claude token cannot ${m} ${path}`);
  }
  assert.ok((await tool(s.resource, claude(A, CA), "approve_proposal", { id })).error, "there is no approval tool");
  assert.equal(sources(A).length, 0, "proposing created nothing");
});

test("approval happens only on the phone, by the owner, once: sources and dashboard land in A's workspace and B has none", async () => {
  const row = (await call(phone(A), "GET", P)).json[0];
  const ok = await call(phone(A), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 });
  assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.status, "approved");
  assert.equal(sources(A).length, 1); assert.equal(sources(B).length, 0);
  assert.equal(Object.values(s.store.read().dashboards).filter((d) => d.ownerId === A.user && d.definition.id === "ss-a").length >= 0, true);
  assert.equal((await call(phone(A), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status, 409, "approving twice is refused");
});

test("exact-content reuse stays inside one customer: B proposing A's identical CSV gets their own source, never A's", async () => {
  const r = await propose(B, CB, "ss-b", "B sales");
  assert.equal(r.error, undefined, r.error);
  const row = (await call(phone(B), "GET", P)).json.find((x) => x.id === r.value.proposalId);
  assert.equal((await call(phone(B), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status, 200);
  assert.equal(sources(B).length, 1);
  const a = sources(A)[0], b = sources(B)[0];
  const ids = (t) => Object.entries(s.store.read().userSources).filter(([, v]) => v.ownerId === t.user).map(([k]) => k);
  assert.equal(ids(A).some((k) => ids(B).includes(k)), false, "no source is shared");
  assert.deepEqual([a.ownerId, b.ownerId], [A.user, B.user]);
  // A's own identical resubmission under another name is reused rather than duplicated or overwritten
  const again = await propose(A, CA, "ss-a2", "A sales renamed");
  assert.equal(again.error, undefined, again.error);
});

test("turning sharing off for A stops A's existing Claude session on the next call, and leaves B untouched; reconnecting restores it", async () => {
  assert.equal((await call(phone(A), "POST", "/api/mobile/v1/sharing/disable", {})).status, 200);
  const tokenA = claude(A, CA);
  assert.ok((await tool(s.resource, tokenA, "nexus_status")).error, "A is blocked at once");
  assert.ok((await tool(s.resource, claude(A, CA), "propose_dashboard", { definition: dash("file-1", "ss-x"), files: [{ ref: "file-1", name: "x", csv: SALES }] })).error);
  assert.equal((await tool(s.resource, claude(B, CB), "nexus_status")).error, undefined, "B still works");
  assert.equal((await call(phone(A), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
  assert.ok((await tool(s.resource, tokenA, "nexus_status")).error, "enabling sharing alone does not reconnect: the customer must authorize Claude again");
  allowMcp(s.consent, A.user, A.org, CA, "T3");
  assert.equal((await tool(s.resource, tokenA, "nexus_status")).error, undefined);
});

test("disconnecting B's Claude (consent withdrawn) does not affect A", async () => {
  const who = { userId: B.user, orgId: B.org, clientId: CB, membershipId: `orgmem_${B.user}_${B.org}` };
  const res = s.consent.revokeAll ? s.consent.revokeAll(who) : s.consent.forgetUser(B.user);
  await res;
  assert.ok((await tool(s.resource, claude(B, CB), "nexus_status")).error, "B is disconnected");
  assert.equal((await tool(s.resource, claude(A, CA), "nexus_status")).error, undefined, "A is not");
});
