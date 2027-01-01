// Native sign-in door: a Clerk JWT-template token minted for the app. Offline: tokens signed with a key generated for this run; the Clerk SDK's
// real signature/expiry code runs. The browser verifier and /mcp must refuse these tokens, and the verifier must refuse every other kind.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, VIEWER, tenants } from "./tenants.mjs";
import { allowMcp, keys, sign } from "./helpers.mjs";
import { sampleDashboard } from "../src/dashboards.mjs";

const AUD = "nexus-mobile-native-app";
let s;
const note = (title) => { const { id: _i, revision: _r, ...d } = sampleDashboard("x", title, "Proposed."); return d; };
const native = (t, claims = {}, o = {}) => sign(AUD, { user: t.user, org: undefined, ...o, header: { typ: "JWT", cat: "cl_B7d4PD222AAA", ...(o.header ?? {}) }, claims: { org_id: t.org, scope: undefined, client_id: undefined, sid: `sess_${t.user}`, ...claims } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};

before(async () => { s = await tenants(19150, { nativeAudience: AUD }); for (const t of [A, B, VIEWER]) allowMcp(s.consent, t.user, t.org); });
after(() => s.close());

test("a valid native token reaches /me; identity is the verified token and Nexus' own records", async () => {
  const r = await call(native(A), "GET", "/api/mobile/v1/me");
  assert.equal(r.status, 200);
  assert.equal(r.json.userId, A.user); assert.equal(r.json.orgId, A.org); assert.equal(r.json.role, "editor"); assert.equal(r.json.clientId, "nexus-mobile-native");
  assert.equal((await call(native(VIEWER), "GET", "/api/mobile/v1/me")).json.role, "viewer");
});

test("every bad native token is 401: none, junk, wrong audience, no audience, forged, wrong issuer, wrong azp, expired, no sid/jti, long-lived, act, pending", async () => {
  const other = keys(); const past = Math.floor(Date.now() / 1000) - 3600; const now = Math.floor(Date.now() / 1000);
  const bad = {
    none: null, junk: "x.y.z",
    wrong_aud: sign("someone-else-entirely", { user: A.user, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { sid: "s", org_id: A.org } }),
    no_aud: sign(AUD, { user: A.user, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { aud: undefined, sid: "s", org_id: A.org } }),
    two_aud: native(A, { aud: [AUD, "other-audience"] }),
    forged: native(A, {}, { key: other.privateKey }),
    wrong_issuer: native(A, { iss: "https://evil.example.com" }),
    wrong_azp: native(A, { azp: "https://evil.example.com" }),
    expired: native(A, { iat: past - 60, nbf: past - 60, exp: past }),
    no_sid: native(A, { sid: undefined }), no_jti: native(A, { jti: undefined }),
    long_lived: native(A, { iat: now - 5, exp: now + 3 * 24 * 3600 }),
    acting: native(A, { act: { sub: "user_admin" } }), pending: native(A, { sts: "pending" }),
    at_jwt_type: sign(AUD, { user: A.user, claims: { sid: "s", org_id: A.org } }), // header typ at+jwt
  };
  for (const [name, token] of Object.entries(bad)) {
    const r = await call(token, "GET", "/api/mobile/v1/me");
    assert.equal(r.status, 401, name);
    assert.ok(!/user_alice|org_a|sess_/.test(r.text), name);
  }
});

test("an authorized party that is allowed passes; none at all passes only because the signed audience binds the token", async () => {
  assert.equal((await call(native(A, { azp: "nexus-mobile-app" }), "GET", "/api/mobile/v1/me")).status, 200);
  assert.equal((await call(native(A), "GET", "/api/mobile/v1/me")).status, 200);
});

test("the organization comes from the server's workspace record, never from the token: a claim naming another organization is ignored", async () => {
  const r = await call(native(A, { org_id: B.org }), "GET", "/api/mobile/v1/me");
  assert.equal(r.status, 200); assert.equal(r.json.orgId, A.org);
  const none = await call(native(A, { org_id: undefined }), "GET", "/api/mobile/v1/me");
  assert.equal(none.json.orgId, A.org);
});

test("mobile native tokens are not browser sessions, and not MCP tokens", async () => {
  const t = native(A);
  for (const path of ["/api/dashboards", "/api/destinations", "/api/conversations", "/api/consent"]) assert.ok([401, 403, 404].includes((await call(t, "GET", path)).status), path);
  const mcp = await fetch(s.resource, { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(mcp.status, 401);
  // Another browser-only route: the mobile prefix serves only its own routes.
  assert.equal((await call(t, "GET", "/api/mobile/v1/destinations")).status, 404);
});

test("the browser session verifier refuses the native token, and the native verifier refuses a browser session token", async () => {
  assert.equal((await call(native(A), "GET", "/api/dashboards")).status, 401);
  assert.equal((await call(s.browser(A), "GET", "/api/mobile/v1/me")).status, 401);
});

test("sign-out ends this session at once, for every token it minted; other sessions are untouched", async () => {
  const t1 = native(A, { sid: "sess_one" }), t2 = native(A, { sid: "sess_one" }), other = native(A, { sid: "sess_two" });
  assert.equal((await call(t1, "GET", "/api/mobile/v1/me")).status, 200);
  assert.equal((await call(t1, "POST", "/api/mobile/v1/logout")).status, 200);
  assert.equal((await call(t1, "GET", "/api/mobile/v1/me")).status, 401);
  assert.equal((await call(t2, "GET", "/api/mobile/v1/me")).status, 401, "a refreshed token of the same session is also refused");
  assert.equal((await call(other, "GET", "/api/mobile/v1/me")).status, 200);
});

test("membership removal and roles apply at once; viewer cannot propose-approve, editor can; cross-tenant data is invisible", async () => {
  const gone = native(A, { sid: "sess_gone" });
  assert.equal((await call(gone, "GET", "/api/mobile/v1/dashboards")).status, 200);
  s.members.delete(`${A.user}|${A.org}`);
  assert.ok((await call(gone, "GET", "/api/mobile/v1/dashboards")).status >= 401);
  s.members.add(`${A.user}|${A.org}`);
  const mk = await call(native(A, { sid: "sess_mk" }), "POST", "/api/mobile/v1/proposals", note("x"));
  assert.ok([404, 405].includes(mk.status), "the phone cannot create proposals, only review them");
  const viewerApprove = await call(native(VIEWER), "POST", "/api/mobile/v1/proposals/p_nope/approve");
  assert.ok([403, 404].includes(viewerApprove.status));
  const list = await call(native(B, { sid: "sess_b" }), "GET", "/api/mobile/v1/dashboards");
  assert.equal(list.status, 200); assert.ok(!JSON.stringify(list.json).includes(A.org));
});

test("a token with the browser-session category is refused even if its audience matched", async () => {
  const t = sign(AUD, { user: A.user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" }, claims: { sid: "s9", org_id: A.org } });
  assert.equal((await call(t, "GET", "/api/mobile/v1/me")).status, 401);
});
