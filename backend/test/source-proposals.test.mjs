// propose_source: the outside assistant may SEND a CSV file to Nexus, but only as a pending proposal under its own explicit consent (T3). The signed-in person approves
// or rejects it on the phone; the assistant can do neither. Offline: synthetic tokens, a temporary store, synthetic CSV text.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, enableOrg, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";

const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_source_test";
const CSV = "region,units\nNorth,10\nSouth,4\nEAST_PRIVATE,7\n";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};
const P = "/api/mobile/v1/source-proposals";
before(async () => { s = await tenants(19181, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); enableOrg(s.consent, A.org); enableOrg(s.consent, B.org); });
after(() => s.close());

test("without its own T3 consent the assistant cannot send a file, even with T2; with T3 the file is only PENDING", async () => {
  allowMcp(s.consent, A.user, A.org, CLAUDE, "T2");
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).error, undefined, "T2 works");
  assert.equal((await tool(s.resource, claude(A), "propose_source", { name: "sent", csv: CSV })).error?.includes("consent_required"), true, "T2 does not cover sending data");
  assert.deepEqual((await call(phone(A), "GET", P)).json, []);
  const actor = { userId: A.user, orgId: A.org, clientId: CLAUDE, membershipId: `orgmem_${A.user}_${A.org}` };
  assert.equal(s.consent.grant(actor, { kind: "mcp", clientId: CLAUDE, tier: "T3", revision: s.consent.describe(actor, "mcp", CLAUDE).revision }).ok, true);
  const r = await tool(s.resource, claude(A), "propose_source", { name: "sent", csv: CSV });
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.value.status, "pending_approval"); assert.match(r.value.proposalId, /^sp_[a-z0-9]{24}$/);
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).value.some((x) => x.name === "sent"), false, "pending is not a source");
  assert.equal(JSON.stringify(r.value).includes("EAST_PRIVATE"), false);
});

test("the phone lists and previews the file; the assistant and other people cannot", async () => {
  const list = (await call(phone(A), "GET", P)).json;
  assert.equal(list.length, 1); const [p] = list;
  assert.deepEqual([p.name, p.status, p.rowCount], ["sent", "pending", 3]);
  assert.deepEqual(p.fields.map((f) => `${f.name}:${f.type}`), ["region:string", "units:integer"]);
  const one = (await call(phone(A), "GET", `${P}/${p.id}`)).json;
  assert.equal(one.preview.length, 3); assert.ok(JSON.stringify(one).includes("EAST_PRIVATE"), "the owner reviews the real rows");
  assert.equal(JSON.stringify(list).includes("EAST_PRIVATE"), false, "the list carries no rows");
  assert.deepEqual((await call(phone(B), "GET", P)).json, []);
  assert.equal((await call(phone(B), "GET", `${P}/${p.id}`)).status, 404);
  assert.equal((await call(phone(B), "POST", `${P}/${p.id}/approve`, { sha256: p.sha256 })).status, 404);
  for (const [m, path, b] of [["GET", P], ["GET", `${P}/${p.id}`], ["POST", `${P}/${p.id}/approve`, { sha256: p.sha256 }], ["POST", `${P}/${p.id}/reject`, {}]]) {
    const r = await call(claude(A), m, path, b); assert.ok([401, 403, 404].includes(r.status), `${m} ${path}: an assistant token is refused (${r.status})`);
  }
});

test("approval is the person's, needs the fingerprint they saw, and only then does it become their source", async () => {
  const [p] = (await call(phone(A), "GET", P)).json;
  assert.equal((await call(phone(A), "POST", `${P}/${p.id}/approve`, { sha256: "0".repeat(64) })).status, 409);
  assert.equal((await call(phone(A), "POST", `${P}/${p.id}/approve`, {})).status, 400);
  assert.equal((await call(phone(A), "POST", `${P}/${p.id}/approve`, { sha256: p.sha256, extra: 1 })).status, 400);
  const ok = await call(phone(A), "POST", `${P}/${p.id}/approve`, { sha256: p.sha256 });
  assert.equal(ok.status, 200); assert.match(ok.json.sourceId, /^u_[0-9a-f]{16}$/);
  assert.equal((await call(phone(A), "POST", `${P}/${p.id}/approve`, { sha256: p.sha256 })).status, 409, "decided once");
  const seen = (await tool(s.resource, claude(A), "user_source_list")).value;
  const mine = seen.find((x) => x.id === ok.json.sourceId);
  assert.equal(mine.name, "sent"); assert.equal(mine.rowCount, "3");
  assert.equal(JSON.stringify(seen).includes("EAST_PRIVATE"), false, "the assistant sees names and columns only");
  assert.equal(JSON.stringify(s.store.read().sourceProposals ?? {}).includes("EAST_PRIVATE"), false, "the pending copy of the rows is dropped once decided");
  const data = (await call(phone(A), "GET", `/api/mobile/v1/datasets/${ok.json.sourceId}/preview`)).json;
  assert.equal(data.rows.length, 3);
  assert.equal((await call(phone(B), "GET", `/api/mobile/v1/datasets/${ok.json.sourceId}`)).status, 404);
});

test("rejection discards the file; bad, oversized, duplicate and too-many files are refused with a reason, never cut", async () => {
  const a = await tool(s.resource, claude(A), "propose_source", { name: "to_reject", csv: CSV });
  assert.equal((await call(phone(A), "POST", `${P}/${a.value.proposalId}/reject`, {})).status, 200);
  assert.equal((await call(phone(A), "POST", `${P}/${a.value.proposalId}/approve`, { sha256: "0".repeat(64) })).status, 409);
  assert.equal(JSON.stringify(s.store.read().sourceProposals[a.value.proposalId]).includes("North"), false);
  assert.ok((await tool(s.resource, claude(A), "propose_source", { name: "bad", csv: "a,a\n1,2\n" })).error, "duplicate header refused");
  assert.ok((await tool(s.resource, claude(A), "propose_source", { name: "", csv: CSV })).error, "empty name refused");
  assert.ok((await tool(s.resource, claude(A), "propose_source", { name: "big", csv: `a\n${"x".repeat(90001)}\n` })).error, "over the transport limit is refused, not truncated");
  const dup = await tool(s.resource, claude(A), "propose_source", { name: "SENT", csv: CSV });
  assert.equal(dup.error, undefined, "a duplicate name is only discovered at approval");
  const [d] = (await call(phone(A), "GET", P)).json.filter((x) => x.id === dup.value.proposalId);
  assert.equal((await call(phone(A), "POST", `${P}/${d.id}/approve`, { sha256: d.sha256 })).status, 409);
  for (let i = 0; i < 6; i++) await tool(s.resource, claude(A), "propose_source", { name: `n${i}`, csv: CSV });
  assert.ok((await call(phone(A), "GET", P)).json.filter((x) => x.status === "pending").length <= 5, "at most five pending");
});

test("another person's assistant, without its own consent, cannot send", async () => {
  assert.equal((await tool(s.resource, claude(B), "propose_source", { name: "b", csv: CSV })).error?.includes("consent_required"), true);
});
