// user_source_list: the outside assistant may learn the NAMES and COLUMNS of the person's own uploaded files under a separate, explicit T2 choice.
// Never values, paths, sizes or hashes; never another person's files; and a proposal may reference an uploaded source without being able to approve itself.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, enableOrg, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";

const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_claude_test";
const CSV = "region,product,units,price,shipped\nNorth,Basic,10,2.5,true\nSouth,Basic,4,2.5,false\nSECRETVALUE,Pro,3,9,true\n";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const call = async (t, method, path, body) => {
  const csv = typeof body === "string";
  const res = await fetch(new URL(path, s.resource), { method, headers: { authorization: `Bearer ${phone(t)}`, ...(body === undefined ? {} : { "content-type": csv ? "text/csv" : "application/json" }) }, ...(body === undefined ? {} : { body: csv ? body : JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};
before(async () => { s = await tenants(19161, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); });
after(() => s.close());

test("user_source_list: refused without consent, refused with only T1, then lists exactly this person's own files (names and columns, no values) after T2", async () => {
  const up = await call(A, "POST", `/api/mobile/v1/datasets?name=mailings`, CSV); assert.equal(up.status, 201);
  const other = await call(B, "POST", `/api/mobile/v1/datasets?name=b_private_file`, CSV); assert.equal(other.status, 201);
  enableOrg(s.consent, A.org); enableOrg(s.consent, B.org);

  assert.equal((await tool(s.resource, claude(A), "user_source_list")).error?.includes("consent_required"), true, "no consent at all");
  allowMcp(s.consent, A.user, A.org, CLAUDE, "T1");
  assert.equal((await tool(s.resource, claude(A), "nexus_status")).error, undefined, "T1 still works");
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).error?.includes("consent_required"), true, "T1 does not cover uploaded-data metadata");

  const actor = { userId: A.user, orgId: A.org, clientId: CLAUDE, membershipId: `orgmem_${A.user}_${A.org}` };
  const g = (tier) => s.consent.grant(actor, { kind: "mcp", clientId: CLAUDE, tier, revision: s.consent.describe(actor, "mcp", CLAUDE).revision });
  assert.equal(g("T2").ok, true, "T2 on top of T1");
  const r = await tool(s.resource, claude(A), "user_source_list");
  assert.equal(r.error, undefined);
  assert.equal(r.value.length, 1);
  const [src] = r.value;
  assert.match(src.id, /^u_[0-9a-f]{16}$/); assert.equal(src.name, "mailings"); assert.equal(src.rowCount, "3");
  assert.deepEqual(src.columns.map((c) => `${c.name}:${c.type}`), ["region:string", "product:string", "units:integer", "price:number", "shipped:boolean"]);
  const text = JSON.stringify(r.value);
  for (const leak of ["SECRETVALUE", "North", "sha256", "bytes", "b_private_file", "/", "\\"]) assert.equal(text.includes(leak), false, `no ${leak}`);
  assert.deepEqual(Object.keys(src).sort(), ["columns", "id", "name", "rowCount"]);

  // B has no consent and sees nothing; with B's own T2 B sees only B's file.
  assert.equal((await tool(s.resource, claude(B), "user_source_list")).error?.includes("consent_required"), true);
  allowMcp(s.consent, B.user, B.org, CLAUDE, "T2");
  const rb = await tool(s.resource, claude(B), "user_source_list");
  assert.deepEqual(rb.value.map((x) => x.name), ["b_private_file"]);
  assert.equal(JSON.stringify(rb.value).includes("mailings"), false);
});

test("T2 needs T1 in force, is an MCP-only choice, and turning sharing off ends it", async () => {
  const actor = { userId: "user_t2", orgId: A.org, clientId: "client_t2", membershipId: `orgmem_user_t2_${A.org}` };
  s.members.add(`${actor.userId}|${actor.orgId}`);
  s.consent.mcpGuard(actor);
  const g = (kind, tier) => s.consent.grant(actor, { kind, clientId: actor.clientId, tier, revision: s.consent.describe(actor, kind, actor.clientId)?.revision });
  assert.equal(g("mcp", "T2").reason, "t1_required");
  assert.equal(g("mcp", "T0").ok, true);
  assert.equal(g("mcp", "T2").reason, "t1_required", "T0 alone is not enough");
  assert.equal(g("mcp", "T1").ok, true);
  assert.equal(g("mcp", "T3").reason, "t2_required", "T3 needs T2 first");
  assert.equal(g("mcp", "T2").ok, true);
  assert.equal(g("mcp", "T3").ok, true);
  assert.equal(g("mcp", "T4").reason, "tier_unavailable");
  assert.equal(g("chat", "T3").ok, false, "T3 is never a chat choice");
  assert.equal(g("chat", "T2").ok, false, "T2 is never a chat choice");
  assert.equal(s.consent.revoke(actor, { kind: "mcp", clientId: actor.clientId }).ok, true);
  assert.equal(s.consent.describe(actor, "mcp", actor.clientId).active, false);
});

test("a proposal may reference an uploaded source; reviewing and approving stay with the signed-in person; B cannot use A's source", async () => {
  const up = await call(A, "POST", `/api/mobile/v1/datasets?name=units_file`, CSV); assert.equal(up.status, 201);
  const made = await call(A, "POST", `/api/mobile/v1/datasets/${up.json.id}/dashboard`, { title: "Units by region", dimension: "region", measure: "units", aggregate: "sum", chart: "bar" });
  assert.equal(made.status, 201);
  const def = (await call(A, "GET", `/api/mobile/v1/dashboards/${made.json.id}`)).json;
  const definition = { ...(def.definition ?? def), title: "Proposed from my file" };
  delete definition.id;
  allowMcp(s.consent, A.user, A.org, CLAUDE, "T2");
  const p = await tool(s.resource, claude(A), "propose_dashboard", { definition });
  assert.equal(p.error, undefined, p.error);
  assert.equal(p.value.status, "pending_approval");
  const one = (await call(A, "GET", `/api/mobile/v1/proposals/${p.value.proposalId}`)).json;
  assert.equal(one.problem, undefined, "the review sees the uploaded source resolve for its owner");
  assert.equal((await call(B, "GET", `/api/mobile/v1/proposals/${p.value.proposalId}`)).status, 404);
  assert.equal((await call(A, "POST", `/api/mobile/v1/proposals/${p.value.proposalId}/approve`, { sha256: one.sha256 })).status, 200);
  const data = await call(A, "GET", `/api/mobile/v1/dashboards`);
  assert.ok(JSON.stringify(data.json).includes("Proposed from my file"));
  // B proposing against A's source id is refused at review: the source does not exist for B.
  allowMcp(s.consent, B.user, B.org, CLAUDE, "T2");
  const pb = await tool(s.resource, claude(B), "propose_dashboard", { definition });
  assert.ok(pb.value?.proposalId, "the proposal itself is only a pending request");
  {
    const rb = (await call(B, "GET", `/api/mobile/v1/proposals/${pb.value.proposalId}`)).json;
    assert.ok(rb.problem, "B's review reports the unknown source");
    const ap = await call(B, "POST", `/api/mobile/v1/proposals/${pb.value.proposalId}/approve`, { sha256: rb.sha256 });
    assert.notEqual(ap.status, 200, "and B cannot approve a dashboard on A's source");
  }
});
