// R1: an outside client (Claude) may only PROPOSE a dashboard; a person approves it in a verified browser/mobile session; the approved
// dashboard is persisted and survives a restart. Real app, real consent service, synthetic people and keys, temporary folders, loopback only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { A, B, COLLEAGUE, VIEWER, tenants } from "./tenants.mjs";
import { allowMcp, rpc, start, tool } from "./helpers.mjs";
import { DEV_DASHBOARDS } from "../src/dev-dashboards.mjs";
import { Store, PROPOSALS, definitionHash } from "../src/store.mjs";
import { sampleDashboard } from "../src/dashboards.mjs";

let s;
const note = (title, md = "Proposed by an outside client.") => { const { id: _i, revision: _r, ...d } = sampleDashboard("x", title, md); return d; };
const dataBoard = (title = "Proposed sales") => ({ ...structuredClone(DEV_DASHBOARDS[1]), title });
const origin = () => new URL(s.resource).origin;
const mcp = (t, name, args) => tool(s.resource, s.oauth(t), name, args);
const propose = (t, definition) => mcp(t, "propose_dashboard", { definition });
const dashboardsOf = (t) => Object.values(s.store.read().dashboards).filter((d) => d.orgId === t.org && d.ownerId === t.user);

before(async () => {
  s = await tenants(19124);
  for (const t of [A, B, COLLEAGUE, VIEWER]) allowMcp(s.consent, t.user, t.org);
});
after(() => s.close());

test("a consented client sees the static schema and the proposal tool, and no tool that approves, creates or writes", async () => {
  const names = (await rpc(s.resource, s.oauth(A), "tools/list")).body.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
  for (const bad of ["approve_proposal", "reject_proposal", "create_dashboard", "update_dashboard", "source_describe", "source_query", "get_dashboard"]) {
    const r = await mcp(A, bad, { definition: note("x"), proposalId: "p_x", dashboardId: "d_x", sourceId: "sales" });
    assert.ok(r.error, bad);
  }
  const schema = await mcp(A, "schema_get", {});
  assert.ok(schema.value.dashboard.properties.widgets, "the document format is given in full");
  assert.deepEqual(Object.keys(schema.value).sort(), ["dashboard", "workspace"]);
  assert.ok(!/sales|support|operations|revenue|orders/i.test(JSON.stringify(schema.value)), "the schema names no data source or field");
});

test("without a current consent grant nothing is recorded", async () => {
  const before = JSON.stringify(s.store.read());
  const r = await tool(s.resource, s.oauth(A, { claims: { client_id: "client_never_consented" } }), "propose_dashboard", { definition: note("No consent") });
  assert.match(r.error ?? "", /consent_required/);
  assert.equal(JSON.stringify(s.store.read()), before);
});

test("a proposal is recorded as pending and creates nothing; the answer carries only the allowlisted fields", async () => {
  const dashboards = JSON.stringify(s.store.read().dashboards);
  const r = await propose(A, note("Pending board"));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.value).sort(), ["expiresAt", "message", "proposalId", "status"]);
  assert.equal(r.value.status, "pending_approval");
  assert.match(r.value.proposalId, /^p_[a-z0-9]{24}$/);
  assert.equal(JSON.stringify(s.store.read().dashboards), dashboards, "the dashboards table is untouched");
  const rec = s.store.proposal(r.value.proposalId);
  assert.equal(rec.status, "pending");
  assert.equal(rec.ownerId, A.user);
  assert.equal(rec.orgId, A.org);
  assert.equal(rec.clientId, "client_test");
  assert.equal(rec.sha256, definitionHash(rec.definition));
  assert.ok(rec.expiresAt - rec.createdAt === PROPOSALS.ttlMs);
});

test("the proposing client can neither read, approve, reject nor even list proposals: only a signed-in person can", async () => {
  const made = (await propose(A, note("Claude cannot approve this"))).value;
  const view = await s.api(A, "GET", `/api/proposals/${made.proposalId}`);
  assert.equal(view.status, 200);
  const was = JSON.stringify(s.store.read());
  const oauth = s.oauth(A);
  for (const [method, path, body] of [["GET", "/api/proposals"], ["GET", `/api/proposals/${made.proposalId}`], ["GET", `/api/proposals/${made.proposalId}/data`],
    ["POST", `/api/proposals/${made.proposalId}/approve`, { sha256: view.json.sha256 }], ["POST", `/api/proposals/${made.proposalId}/reject`, {}]]) {
    const r = await s.api(oauth, method, path, body);
    assert.equal(r.status, 403, `${method} ${path}`);
  }
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: view.json.sha256 }, { origin: "http://evil.example" })).status, 403, "a foreign page cannot decide");
  assert.equal(JSON.stringify(s.store.read()), was);
  assert.equal(s.store.proposal(made.proposalId).status, "pending");
});

test("review, then approve with the fingerprint shown: the dashboard exists, belongs to the person, and reads back with its data", async () => {
  const made = (await propose(A, dataBoard())).value;
  const list = (await s.api(A, "GET", "/api/proposals")).json;
  const row = list.find((x) => x.id === made.proposalId);
  assert.equal(row.status, "pending");
  assert.equal(row.title, "Proposed sales");
  const one = (await s.api(A, "GET", `/api/proposals/${made.proposalId}`)).json;
  assert.equal(one.problem, undefined, "its data references resolve");
  assert.equal(one.sha256, row.sha256);
  assert.equal(one.definition.id, "d_proposal", "a placeholder: the real id is chosen only on approval");
  const preview = await s.api(A, "GET", `/api/proposals/${made.proposalId}/data`);
  assert.equal(preview.status, 200);
  assert.ok(Object.keys(preview.json.data).length > 0);
  const countBefore = dashboardsOf(A).length;
  const ok = await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: one.sha256 });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.status, "approved");
  assert.match(ok.json.dashboardId, /^d_/);
  assert.equal(dashboardsOf(A).length, countBefore + 1);
  const saved = (await s.api(A, "GET", `/api/dashboards/${ok.json.dashboardId}`)).json;
  assert.equal(saved.title, "Proposed sales");
  assert.equal(saved.revision, 1);
  assert.equal(saved.id, ok.json.dashboardId);
  const data = (await s.api(A, "GET", `/api/dashboards/${ok.json.dashboardId}/data`)).json;
  assert.ok(Object.values(data.data).every((r) => r.error === undefined && r.rows.length > 0));
  assert.equal(s.store.proposal(made.proposalId).dashboardId, ok.json.dashboardId);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: one.sha256 })).status, 409, "decided once");
  assert.equal(dashboardsOf(A).length, countBefore + 1, "and approving twice never creates twice");
});

test("the fingerprint must be the one that was shown: another, a malformed one, a missing one and extra fields all create nothing", async () => {
  const made = (await propose(A, note("Hash check"))).value;
  const good = s.store.proposal(made.proposalId).sha256;
  const count = dashboardsOf(A).length;
  const other = definitionHash(note("A different document"));
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: other })).status, 409);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: "abc" })).status, 400);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, {})).status, 400);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: good, definition: note("swapped") })).status, 400);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: good }, { "content-type": "text/plain" })).status, 415);
  // A document altered in the store after it was shown no longer matches its own fingerprint.
  s.store.change((d) => { d.proposals[made.proposalId].definition.title = "Tampered"; });
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: good })).status, 409);
  assert.equal(dashboardsOf(A).length, count);
  s.store.change((d) => { d.proposals[made.proposalId].definition.title = "Hash check"; });
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: good })).status, 200, "untampered, the right fingerprint works");
});

test("a person can reject a proposal; it never becomes a dashboard and cannot be approved afterwards", async () => {
  const made = (await propose(A, note("To reject"))).value;
  const sha = s.store.proposal(made.proposalId).sha256;
  const count = dashboardsOf(A).length;
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/reject`, {})).status, 200);
  assert.equal(s.store.proposal(made.proposalId).status, "rejected");
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: sha })).status, 409);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/reject`, {})).status, 409);
  assert.equal(dashboardsOf(A).length, count);
});

test("an expired proposal reads as expired, cannot be approved or rejected, and does not count against the limit", async () => {
  const made = (await propose(A, note("Will expire"))).value;
  const sha = s.store.proposal(made.proposalId).sha256;
  s.store.change((d) => { d.proposals[made.proposalId].expiresAt = Date.now() - 1000; });
  const row = (await s.api(A, "GET", "/api/proposals")).json.find((x) => x.id === made.proposalId);
  assert.equal(row.status, "expired");
  const count = dashboardsOf(A).length;
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: sha })).status, 410);
  assert.equal((await s.api(A, "POST", `/api/proposals/${made.proposalId}/reject`, {})).status, 409);
  assert.equal(dashboardsOf(A).length, count);
});

test("limits: at most ten pending per person, oversized and malformed documents are refused with a fixed code, and a refusal stores nothing", async () => {
  const pending = () => Object.values(s.store.read().proposals).filter((p) => p.ownerId === COLLEAGUE.user && p.status === "pending" && p.expiresAt > Date.now()).length;
  for (let i = 0; i < PROPOSALS.maxPending; i++) assert.equal((await propose(COLLEAGUE, note(`Queue ${i}`))).status, 200);
  assert.equal(pending(), PROPOSALS.maxPending);
  const over = await propose(COLLEAGUE, note("One too many"));
  assert.equal(over.error && JSON.parse(over.error).error, "limit");
  assert.equal(pending(), PROPOSALS.maxPending);
  // Rejecting one frees a place.
  const first = (await s.api(COLLEAGUE, "GET", "/api/proposals")).json.find((x) => x.status === "pending");
  assert.equal((await s.api(COLLEAGUE, "POST", `/api/proposals/${first.id}/reject`, {})).status, 200);
  assert.equal((await propose(COLLEAGUE, note("Fits again"))).status, 200);
  const was = JSON.stringify(s.store.read().proposals);
  for (const [bad, code] of [[{ nds: 2, title: "No widgets" }, "invalid_dashboard"], [{ ...note("big"), data: {}, widgets: [{ id: "n", type: "text", markdown: "x".repeat(PROPOSALS.maxBytes) }] }, "too_large"], [{ nds: 99 }, "invalid_dashboard"]]) {
    const r = await propose(B, bad);
    assert.equal(r.error && JSON.parse(r.error).error, code);
  }
  assert.equal((await rpc(s.resource, s.oauth(B), "tools/call", { name: "propose_dashboard", arguments: { definition: note("x"), status: "approved" } })).body.result?.isError ?? true, true, "extra arguments are refused");
  assert.equal(JSON.stringify(s.store.read().proposals), was, "nothing was stored by any refusal");
  for (const x of (await s.api(COLLEAGUE, "GET", "/api/proposals")).json.filter((p) => p.status === "pending")) await s.api(COLLEAGUE, "POST", `/api/proposals/${x.id}/reject`, {});
});

test("a proposal that names data Nexus cannot resolve is accepted like any other (no probing) and fails only when a person tries to approve it", async () => {
  const bad = dataBoard("Unknown data");
  bad.data.daily.source = "payroll";
  const ok = await propose(B, bad), good = await propose(B, dataBoard("Known data"));
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.value).sort(), Object.keys(good.value).sort(), "the same answer either way");
  const one = (await s.api(B, "GET", `/api/proposals/${ok.value.proposalId}`)).json;
  assert.ok(one.problem, "the person is told at review");
  const count = dashboardsOf(B).length;
  const r = await s.api(B, "POST", `/api/proposals/${ok.value.proposalId}/approve`, { sha256: one.sha256 });
  assert.equal(r.status, 422);
  assert.equal(r.json.error, "invalid_binding");
  assert.equal(dashboardsOf(B).length, count);
  assert.equal(s.store.proposal(ok.value.proposalId).status, "pending", "still pending: it can be rejected");
});

test("organization and owner isolation: another person's proposal is indistinguishable from a missing one on every route", async () => {
  const mineA = (await propose(A, note("Alice only A_PRIVATE_DATA"))).value.proposalId;
  const sha = s.store.proposal(mineA).sha256;
  const was = JSON.stringify(s.store.read());
  for (const other of [B, COLLEAGUE]) {
    const list = (await s.api(other, "GET", "/api/proposals")).json;
    assert.ok(!list.some((x) => x.id === mineA) && !JSON.stringify(list).includes("A_PRIVATE_DATA"), `${other.user} does not see it listed`);
    for (const [method, path, body] of [["GET", `/api/proposals/${mineA}`], ["GET", `/api/proposals/${mineA}/data`], ["POST", `/api/proposals/${mineA}/approve`, { sha256: sha }], ["POST", `/api/proposals/${mineA}/reject`, {}]]) {
      const real = await s.api(other, method, path, body);
      const fake = await s.api(other, method, path.replace(mineA, "p_000000000000000000000000"), body);
      assert.equal(real.status, 404, `${other.user} ${method} ${path}`);
      assert.deepEqual([real.status, real.text], [fake.status, fake.text]);
    }
  }
  assert.equal(JSON.stringify(s.store.read()), was, "nothing changed");
  // The proposing side is isolated too: a proposal always lands in the token's own organization and person.
  const bobs = (await propose(B, note("Bob's"))).value.proposalId;
  assert.equal(s.store.proposal(bobs).orgId, B.org);
  assert.equal(s.store.proposal(bobs).ownerId, B.user);
  assert.ok((await s.api(A, "GET", "/api/proposals")).json.every((x) => x.id !== bobs));
});

test("authority is checked again at approval: a viewer, a demoted editor, a removed member and a disconnected client are all refused", async () => {
  // A viewer cannot propose, and cannot decide even a record they own.
  assert.ok((await propose(VIEWER, note("Viewer"))).error, "a viewer cannot propose");
  const planted = "p_viewer000000000000000000";
  s.store.change((d) => { (d.proposals ??= {})[planted] = { ownerId: VIEWER.user, orgId: VIEWER.org, clientId: "client_test", status: "pending", createdAt: Date.now(), expiresAt: Date.now() + 1e6,
    sha256: definitionHash(note("Planted")), definition: note("Planted") }; });
  assert.equal((await s.api(VIEWER, "POST", `/api/proposals/${planted}/approve`, { sha256: definitionHash(note("Planted")) })).status, 403);
  assert.equal((await s.api(VIEWER, "POST", `/api/proposals/${planted}/reject`, {})).status, 403);
  // The role changes between proposing and approving.
  const made = (await propose(COLLEAGUE, note("Role changes"))).value.proposalId;
  const sha = s.store.proposal(made).sha256;
  s.store.setRole(COLLEAGUE.user, COLLEAGUE.org, "viewer");
  assert.equal((await s.api(COLLEAGUE, "POST", `/api/proposals/${made}/approve`, { sha256: sha })).status, 403);
  s.store.setRole(COLLEAGUE.user, COLLEAGUE.org, "editor");
  // Membership ends.
  s.members.delete(`${COLLEAGUE.user}|${COLLEAGUE.org}`);
  assert.equal((await s.api(COLLEAGUE, "POST", `/api/proposals/${made}/approve`, { sha256: sha })).status, 403);
  s.members.add(`${COLLEAGUE.user}|${COLLEAGUE.org}`);
  assert.equal(s.store.proposal(made).status, "pending", "none of these decided anything");
  // A disconnected client cannot propose.
  s.store.setRevoked(B.user, "client_test", true);
  const refused = await propose(B, note("After disconnect"));
  assert.equal(refused.status, 403);
  assert.equal(refused.value, undefined);
  s.store.setRevoked(B.user, "client_test", false);
});

test("no credential means no access: anonymous and junk tokens get 401 on every proposal route", async () => {
  for (const [method, path] of [["GET", "/api/proposals"], ["GET", "/api/proposals/p_x1234567"], ["POST", "/api/proposals/p_x1234567/approve"], ["POST", "/api/proposals/p_x1234567/reject"]]) {
    assert.equal((await s.api(null, method, path, method === "POST" ? {} : undefined)).status, 401, path);
    assert.equal((await s.api("junk.token.value", method, path, method === "POST" ? {} : undefined)).status, 401, path);
  }
  assert.equal((await rpc(s.resource, s.browser(A), "tools/call", { name: "propose_dashboard", arguments: { definition: note("x") } })).status, 401, "a browser session is not accepted on /mcp");
});

test("old store files without proposals load unchanged, and proposing adds the table without touching anything else", async () => {
  const solo = await start(19125);
  try {
    const path = solo.store.path;
    solo.store.seed("user_alice", "org_a");
    const old = JSON.parse(readFileSync(path, "utf8"));
    delete old.proposals;
    writeFileSync(path, JSON.stringify(old));
    const fresh = new Store(path);
    assert.deepEqual(fresh.proposals(), []);
    assert.equal(fresh.proposal("p_x"), null);
    const r = fresh.propose({ userId: "user_alice", orgId: "org_a" }, "client_test", note("Migrated"));
    assert.equal(r.ok, true);
    const after = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(after.dashboards, old.dashboards);
    assert.deepEqual(after.roles, old.roles);
    assert.equal(Object.keys(after.proposals).length, 1);
  } finally { await solo.close(); }
});

test("restart recovery: a pending proposal and an approved dashboard survive the server being stopped and started again", async () => {
  const first = await tenants(19126);
  const path = first.store.path;
  let pendingId, approvedId, dashboardId, sha;
  try {
    allowMcp(first.consent, A.user, A.org);
    pendingId = (await tool(first.resource, first.oauth(A), "propose_dashboard", { definition: note("Survives restart") })).value.proposalId;
    approvedId = (await tool(first.resource, first.oauth(A), "propose_dashboard", { definition: dataBoard("Approved before restart") })).value.proposalId;
    sha = first.store.proposal(approvedId).sha256;
    const ok = await first.api(A, "POST", `/api/proposals/${approvedId}/approve`, { sha256: sha });
    assert.equal(ok.status, 200);
    dashboardId = ok.json.dashboardId;
  } finally { await first.close(); }
  // A new process: a new Store object over the same file, a new app, new consent state (consent is memory only and starts empty).
  const second = await start(19127, { store: new Store(path) });
  try {
    second.members.add(`${A.user}|${A.org}`);
    second.store.change((d) => { d.roles[`${A.user}|${A.org}`] = "editor"; });
    const api = async (method, p, body) => {
      const { browserToken } = await import("./helpers.mjs");
      const r = await fetch(new URL(p, second.resource), { method, headers: { origin: new URL(second.resource).origin, authorization: `Bearer ${browserToken(second.resource, { user: A.user, org: A.org })}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, json: await r.json().catch(() => undefined) };
    };
    const list = (await api("GET", "/api/proposals")).json;
    assert.equal(list.find((x) => x.id === pendingId).status, "pending", "still waiting for the person");
    assert.equal(list.find((x) => x.id === approvedId).status, "approved");
    const saved = await api("GET", `/api/dashboards/${dashboardId}`);
    assert.equal(saved.status, 200);
    assert.equal(saved.json.title, "Approved before restart");
    const data = await api("GET", `/api/dashboards/${dashboardId}/data`);
    assert.ok(Object.values(data.json.data).every((r) => r.error === undefined && r.rows.length > 0));
    const sha2 = list.find((x) => x.id === pendingId).sha256;
    const late = await api("POST", `/api/proposals/${pendingId}/approve`, { sha256: sha2 });
    assert.equal(late.status, 200, "a proposal made before the restart can be approved after it");
    assert.equal((await api("GET", "/api/dashboards")).json.filter((d) => d.title === "Survives restart").length, 1);
    // Consent really is gone after a restart: the outside client must be allowed again before it can propose.
    const again = await tool(second.resource, second.oauth ? second.oauth(A) : (await import("./helpers.mjs")).sign(second.resource), "propose_dashboard", { definition: note("After restart") });
    assert.match(again.error ?? "", /consent_required/);
  } finally { await second.close(); }
});

test("the fingerprint does not depend on key order, and a document cannot be proposed on someone else's behalf through its own fields", () => {
  assert.equal(definitionHash({ a: 1, b: { c: [1, 2], d: "x" } }), definitionHash({ b: { d: "x", c: [1, 2] }, a: 1 }));
  assert.notEqual(definitionHash({ a: 1 }), definitionHash({ a: 2 }));
  const dir = s.dir;
  const store = new Store(`${dir}/solo-store.json`);
  const r = store.propose({ userId: "user_alice", orgId: "org_a" }, "client_x", { ...note("Fields"), ownerId: "user_bob", orgId: "org_b" });
  assert.notEqual(r.ok, true, "owner and organization fields are not part of the document format");
});

test("the official MCP client SDK can discover and call the proposal tool, and gets a pending answer", async (t) => {
  const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
  const { sign } = await import("./helpers.mjs");
  const transport = new StreamableHTTPClientTransport(new URL(s.resource), { authProvider: { token: async () => sign(s.resource, { user: A.user, org: A.org }) } });
  const client = new Client({ name: "r1-official-client", version: "0.0.0" });
  await client.connect(transport);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const decl = tools.find((x) => x.name === "propose_dashboard");
  assert.match(decl.description, /cannot approve/);
  assert.ok(decl.inputSchema.properties.definition);
  const res = await client.callTool({ name: "propose_dashboard", arguments: { definition: note("Via the official client") } });
  assert.notEqual(res.isError, true);
  const value = JSON.parse(res.content[0].text);
  assert.equal(value.status, "pending_approval");
  assert.equal(s.store.proposal(value.proposalId).status, "pending");
  const schema = JSON.parse((await client.callTool({ name: "schema_get", arguments: {} })).content[0].text);
  assert.ok(schema.dashboard.properties.widgets);
});
