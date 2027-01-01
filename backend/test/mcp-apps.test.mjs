// MCP Apps (the Nexus panel that opens inside Claude): discovery, the UI resource, the tool the panel calls, authentication, tenant isolation,
// consent tiers and approval enforcement. Synthetic tenants and a temporary store; this proves Nexus's side, not how Claude renders the panel
// (that needs a real Claude account: see CLAUDE-APPS-ACCEPTANCE.md).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rpc, tool, allowMcp } from "./helpers.mjs";
import { A, B, mentions, tenants } from "./tenants.mjs";
import { TOOL_REGISTRY } from "../src/tool-registry.mjs";

const URI = "ui://nexus/home", MIME = "text/html;profile=mcp-app", CA = "claude_a", CB = "claude_b";
let s;
const tok = (t, client) => s.oauth(t, { claims: { client_id: client } });
const state = () => JSON.stringify(s.store.read());
before(async () => {
  s = await tenants(19311);
  allowMcp(s.consent, A.user, A.org, CA, "T3");
  allowMcp(s.consent, B.user, B.org, CB, "T3");
  const soon = Date.now() + 3_600_000;
  s.store.change((d) => {
    d.proposals = { p_a1: { ownerId: A.user, orgId: A.org, clientId: CA, status: "pending", createdAt: Date.now(), expiresAt: soon, sha256: "x", definition: { title: `${A.marker} proposal` } } };
    d.sourceProposals = { sp_b1: { ownerId: B.user, orgId: B.org, clientId: CB, status: "pending", createdAt: Date.now(), expiresAt: soon, sha256: "y", name: `${B.marker}_file`, rowCount: 2, fields: [], csv: "a\n1\n" } };
  });
});
after(() => s.close());

test("discovery: the panel is a ui:// resource with the MCP Apps mime type, linked from one read-only tool that is a global entry point", async () => {
  const list = await rpc(s.resource, tok(A, CA), "tools/list");
  const t = list.body.result.tools.find((x) => x.name === "dashboard_overview");
  assert.equal(t._meta.ui.resourceUri, URI);
  assert.deepEqual(t._meta["openai/ui"], { entrypoints: [{ type: "global" }] });
  assert.ok(t.title.length <= 60 && !/claude|anthropic/i.test(t.title), "documented title rules for entry points");
  assert.equal(t.annotations.readOnlyHint, true);
  assert.ok(!/__|\.\.|\._|_\./.test(t.name), "no name pattern that makes opening fail");
  assert.deepEqual(Object.keys(t.inputSchema.properties ?? {}), ["dashboardId"], "every input optional so it opens with {}");
  assert.ok(!(t.inputSchema.required ?? []).length);
  assert.deepEqual(list.body.result.tools.filter((x) => x._meta).map((x) => x.name), ["dashboard_overview"], "only the overview carries UI metadata");
  const res = await rpc(s.resource, tok(A, CA), "resources/list");
  assert.deepEqual(res.body.result.resources.map((r) => [r.uri, r.mimeType]), [[URI, MIME]]);
});

test("the UI resource is the same static document for every customer and is self-contained: no outside origin, no token, no approve control, tools only through the host", async () => {
  const read = async (t, c) => (await rpc(s.resource, tok(t, c), "resources/read", { uri: URI })).body.result.contents[0];
  const a = await read(A, CA), b = await read(B, CB);
  assert.equal(a.mimeType, MIME);
  assert.equal(a.text, b.text, "identical bytes for both customers");
  assert.equal(createHash("sha256").update(a.text).digest("hex").length, 64);
  assert.ok(a.text.startsWith("<!doctype html>"));
  assert.ok(a._meta.ui.domain.endsWith(".claudemcpcontent.com") && /^[0-9a-f]{32}\./.test(a._meta.ui.domain));
  assert.equal(a._meta.ui.csp, undefined, "no CSP widening: every outside origin stays blocked");
  const urls = [...a.text.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0]).filter((u) => u !== "http://www.w3.org/2000/svg");
  assert.deepEqual(urls, [], "no external URL, script, font or image");
  for (const forbidden of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /localStorage|sessionStorage|document\.cookie/, /authorization|bearer|access_token|client_secret/i, /approve\w*\(|\/approve|\/reject/i, /eval\s*\(|new Function/]) assert.doesNotMatch(a.text, forbidden, String(forbidden));
  for (const n of ["tools/call", "ui/initialize", "ui/notifications/initialized", "nexus_status", "dashboard_overview"]) assert.ok(a.text.includes(n), n);
  assert.match(a.text, /Nexus mobile app/);
  for (const t of [A, B]) assert.ok(!mentions(a.text, t), "no customer data in the document");
  assert.equal((await rpc(s.resource, tok(A, CA), "resources/read", { uri: "ui://nexus/other" })).body.error !== undefined, true, "only the declared resource exists");
});

test("the overview shows only the caller's dashboards and pending proposals, in both directions, and never values", async () => {
  for (const [me, client, other] of [[A, CA, B], [B, CB, A]]) {
    const r = await tool(s.resource, tok(me, client), "dashboard_overview");
    assert.equal(r.error, undefined);
    assert.deepEqual(r.value.dashboards.map((d) => d.id).sort(), me.dash.slice().sort());
    assert.ok(!mentions(JSON.stringify(r.value), other), "nothing of the other customer");
    assert.deepEqual(Object.keys(r.value.dashboards[0]).sort(), ["id", "revision", "title", "widgets"]);
  }
  const a = (await tool(s.resource, tok(A, CA), "dashboard_overview")).value, b = (await tool(s.resource, tok(B, CB), "dashboard_overview")).value;
  assert.deepEqual(a.pendingProposals.map((p) => [p.kind, p.name]), [["dashboard", `${A.marker} proposal`]]);
  assert.deepEqual(b.pendingProposals.map((p) => [p.kind, p.name]), [["data_file", `${B.marker}_file`]]);
  for (const p of [...a.pendingProposals, ...b.pendingProposals]) assert.deepEqual(Object.keys(p).sort(), ["expiresAt", "kind", "name", "proposalId"]);
  const one = await tool(s.resource, tok(A, CA), "dashboard_overview", { dashboardId: A.dash[0] });
  assert.deepEqual(Object.keys(one.value.outline).sort(), ["dataSources", "description", "id", "revision", "title", "widgets"]);
  assert.ok(one.value.outline.widgets.every((w) => Object.keys(w).sort().join() === "id,title,type"));
});

test("another customer's dashboard id, an unknown id and identity arguments are refused or ignored, and nothing changes", async () => {
  const was = state();
  for (const [me, client, other] of [[A, CA, B], [B, CB, A]]) {
    for (const id of [...other.dash, "nope", "__proto__"]) {
      const r = await tool(s.resource, tok(me, client), "dashboard_overview", { dashboardId: id });
      assert.equal(r.value, undefined, id);
      assert.ok(r.error);
      assert.ok(!mentions(r.error, other), "the refusal does not leak the other customer's data");
    }
    const bad = await tool(s.resource, tok(me, client), "dashboard_overview", { userId: other.user, orgId: other.org });
    assert.ok(bad.error, "identity is never an argument");
  }
  assert.equal(state(), was);
});

test("authentication and consent: no token, wrong audience and a client without sharing grant get nothing; a T1-only grant does not reach the overview", async () => {
  assert.equal((await rpc(s.resource, null, "resources/read", { uri: URI })).status, 401);
  assert.equal((await rpc(s.resource, null, "resources/list")).status, 401);
  assert.equal((await rpc(s.resource, s.oauth(A, { claims: { client_id: CA, aud: "http://localhost:1/mcp" } }), "resources/read", { uri: URI })).status, 401);
  assert.equal((await rpc(s.resource, s.browser(A), "resources/read", { uri: URI })).status, 401, "a phone session token is not an MCP token");
  const stranger = await tool(s.resource, tok(A, "claude_unknown"), "dashboard_overview");
  assert.ok(stranger.error && stranger.value === undefined, "a client the customer never authorized");
  allowMcp(s.consent, A.user, A.org, "claude_t1", "T1");
  const t1 = await tool(s.resource, tok(A, "claude_t1"), "dashboard_overview");
  assert.ok(t1.error && t1.value === undefined, "T2 metadata needs the T2 tier");
  assert.equal((await tool(s.resource, tok(A, "claude_t1"), "nexus_status")).error, undefined, "T1 still works for the status tool");
});

test("approval stays on the phone: the panel's tools cannot approve, reject or change anything, and a pending proposal stays pending", async () => {
  const was = state();
  for (let i = 0; i < 3; i++) for (const n of ["nexus_status", "dashboard_overview"]) await tool(s.resource, tok(A, CA), n);
  await tool(s.resource, tok(A, CA), "dashboard_overview", { dashboardId: A.dash[0] });
  assert.equal(state(), was, "reading changes nothing");
  assert.equal(s.store.read().proposals.p_a1.status, "pending");
  const listed = (await rpc(s.resource, tok(A, CA), "tools/list")).body.result.tools.map((t) => t.name);
  assert.ok(!listed.some((n) => /approve|reject|decide|accept|delete/.test(n)), "no approving tool is offered");
  for (const name of ["approve_proposal", "reject_proposal", "decide_proposal"]) assert.ok((await tool(s.resource, tok(A, CA), name, { proposalId: "p_a1" })).error, name);
  assert.equal(s.store.read().proposals.p_a1.status, "pending");
  const overview = TOOL_REGISTRY.find((e) => e.name === "dashboard_overview");
  assert.equal(overview.access, "read");
});
