// The Claude Desktop -> Nexus phone chain as one story, against the real server code (fake identity provider, temporary store, synthetic CSV):
//   CSV text -> propose_source -> pending -> phone approves -> user_source_list -> propose_dashboard -> pending -> phone approves -> dashboard + real data.
// This is a BACKEND INTEGRATION test. It is not a real Claude Desktop run and not a real Clerk sign-in.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, enableOrg, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";

const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_desktop_flow";
const CSV = "region,units\nNorth,10\nSouth,4\nNorth,5\n";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};
before(async () => { s = await tenants(19236, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); enableOrg(s.consent, A.org); enableOrg(s.consent, B.org); allowMcp(s.consent, A.user, A.org, CLAUDE, "T3"); });
after(() => s.close());

test("the whole chain: source proposal, phone approval, source metadata, dashboard proposal, phone approval, real data", async () => {
  const sp = await tool(s.resource, claude(A), "propose_source", { name: "regional_units", csv: CSV });
  assert.equal(sp.error, undefined, sp.error);
  assert.equal(sp.value.status, "pending_approval");
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).value.length, 0, "a pending file is not a source");

  const [pending] = (await call(phone(A), "GET", "/api/mobile/v1/source-proposals")).json;
  assert.equal(pending.id, sp.value.proposalId);
  const review = (await call(phone(A), "GET", `/api/mobile/v1/source-proposals/${pending.id}`)).json;
  assert.deepEqual(review.preview.map((r) => r.region), ["North", "South", "North"], "the person sees the real rows");
  const ok = await call(phone(A), "POST", `/api/mobile/v1/source-proposals/${pending.id}/approve`, { sha256: review.sha256 });
  assert.equal(ok.status, 200);

  const listed = (await tool(s.resource, claude(A), "user_source_list")).value;
  const src = listed.find((x) => x.id === ok.json.sourceId);
  assert.deepEqual(src.columns.map((c) => `${c.name}:${c.type}`), ["region:string", "units:integer"]);
  assert.equal(src.rowCount, "3");

  // The dashboard document Claude would write against that source id (taken from the app's own generator so it is a valid NDS document).
  const made = await call(phone(A), "POST", `/api/mobile/v1/datasets/${src.id}/dashboard`, { title: "Units by region", dimension: "region", measure: "units", aggregate: "sum", chart: "bar" });
  assert.equal(made.status, 201);
  const def = (await call(phone(A), "GET", `/api/mobile/v1/dashboards/${made.json.id}`)).json;
  const definition = { ...(def.definition ?? def), title: "Claude: units by region" }; delete definition.id;
  const dp = await tool(s.resource, claude(A), "propose_dashboard", { definition });
  assert.equal(dp.error, undefined, dp.error);
  assert.equal((await call(phone(A), "GET", "/api/mobile/v1/dashboards")).text.includes("Claude: units by region"), false, "pending is not a dashboard");

  const one = (await call(phone(A), "GET", `/api/mobile/v1/proposals/${dp.value.proposalId}`)).json;
  assert.equal(one.problem, undefined);
  assert.equal((await call(claude(A), "POST", `/api/mobile/v1/proposals/${dp.value.proposalId}/approve`, { sha256: one.sha256 })).status >= 400, true, "the assistant cannot approve");
  assert.equal((await call(phone(A), "POST", `/api/mobile/v1/proposals/${dp.value.proposalId}/approve`, { sha256: one.sha256 })).status, 200);

  const all = (await call(phone(A), "GET", "/api/mobile/v1/dashboards")).json;
  const mine = JSON.stringify(all);
  assert.ok(mine.includes("Claude: units by region"), "the approved dashboard is in the person's list");
  const id = (Array.isArray(all) ? all : all.dashboards).find((d) => d.title === "Claude: units by region").id;
  const data = (await call(phone(A), "GET", `/api/mobile/v1/dashboards/${id}/data`)).text;
  assert.ok(data.includes("North") && data.includes("15"), "the real data is there: North = 10 + 5");
  assert.equal((await call(phone(B), "GET", `/api/mobile/v1/dashboards/${id}`)).status, 404, "another tenant cannot see it");
});

test("anonymous and junk credentials are refused on every source-proposal route", async () => {
  for (const tok of [undefined, "junk"]) for (const [m, p, b] of [["GET", "/api/mobile/v1/source-proposals"], ["GET", "/api/mobile/v1/source-proposals/sp_x"], ["POST", "/api/mobile/v1/source-proposals/sp_x/approve", { sha256: "0".repeat(64) }], ["POST", "/api/mobile/v1/source-proposals/sp_x/reject", {}]]) {
    assert.equal((await call(tok, m, p, b)).status, 401, `${m} ${p}`);
  }
});

test("malformed, binary and oversized CSV are refused with a reason and nothing is stored or cut", async () => {
  const before = JSON.stringify(s.store.read().sourceProposals ?? {});
  for (const [name, csv] of [["unterminated", 'a,b\n"1,2\n'], ["ragged", "a,b\n1\n"], ["binary", "a,b\n\u0000\u0001,2\n"], ["header_only_dups", "x,x\n1,2\n"], ["too_big", `a\n${"x".repeat(90001)}\n`]]) {
    const r = await tool(s.resource, claude(A), "propose_source", { name, csv });
    assert.ok(r.error, `${name} is refused`);
  }
  assert.equal(JSON.stringify(s.store.read().sourceProposals ?? {}), before, "refusals store nothing");
});

test("a source proposal that was not decided in 24 hours expires: it cannot be approved and the phone says so", async () => {
  const actor = { userId: A.user, orgId: A.org, clientId: CLAUDE, membershipId: `orgmem_${A.user}_${A.org}` };
  const old = s.store.proposeSource(actor, CLAUDE, "old_file", CSV, Date.now() - 25 * 3600 * 1000);
  assert.equal(old.ok, true);
  const view = (await call(phone(A), "GET", `/api/mobile/v1/source-proposals/${old.value.proposalId}`)).json;
  const r = await call(phone(A), "POST", `/api/mobile/v1/source-proposals/${old.value.proposalId}/approve`, { sha256: view.sha256 });
  assert.ok(r.status >= 400 && r.status < 500, `expired: ${r.status}`);
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).value.some((x) => x.name === "old_file"), false);
});
