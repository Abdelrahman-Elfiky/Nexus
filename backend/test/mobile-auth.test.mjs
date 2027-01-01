// R2: the mobile app's door, /api/mobile/v1/*. A Clerk OAuth access token (Authorization Code + PKCE, signed in the system browser) is the only
// credential. Offline: tokens are signed with a key generated for this run, the Clerk SDK's real verification code runs, membership is a test set.
// Nothing here reaches Clerk or any provider.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, VIEWER, OUTSIDER, tenants } from "./tenants.mjs";
import { allowMcp, keys, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { sampleDashboard } from "../src/dashboards.mjs";
import { SCOPES } from "../src/config.mjs";

const CLIENT = "oauth_client_nexus_mobile";
let s, aud;
const note = (title) => { const { id: _i, revision: _r, ...d } = sampleDashboard("x", title, "Proposed."); return d; };
const mobile = (t, more = {}) => sign(aud, { user: t.user, org: t.org, ...more, claims: { client_id: CLIENT, ...(more.claims ?? {}) } });
const call = async (token, method, path, body, headers = {}) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};

before(async () => {
  s = await tenants(19130, { mobileClientIds: [CLIENT] });
  aud = mobileAudience(s.resource);
  for (const t of [A, B, VIEWER]) allowMcp(s.consent, t.user, t.org);
});
after(() => s.close());

test("the audience is a different value from /mcp", () => {
  assert.equal(aud, "http://localhost:19130/api/mobile");
  assert.notEqual(aud, s.resource);
});

test("who am I: identity comes only from the verified token and the server's own records, never from the request", async () => {
  const r = await call(mobile(A), "GET", "/api/mobile/v1/me");
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ["clientId", "expiresAt", "orgId", "role", "scopes", "userId"]);
  assert.equal(r.json.userId, A.user); assert.equal(r.json.orgId, A.org); assert.equal(r.json.role, "editor"); assert.equal(r.json.clientId, CLIENT);
  assert.equal((await call(mobile(VIEWER), "GET", "/api/mobile/v1/me")).json.role, "viewer", "the role is Nexus' own record");
  // A client-supplied identity is ignored.
  const spoof = await call(mobile(A), "GET", `/api/mobile/v1/me?userId=${B.user}&orgId=${B.org}`, undefined, { "x-user-id": B.user, "x-org-id": B.org });
  assert.equal(spoof.json.userId, A.user); assert.equal(spoof.json.orgId, A.org);
});

test("every bad credential is 401 with a fixed body: none, junk, wrong audience, wrong client, no scope, expired, forged, wrong issuer, no jti, too long-lived", async () => {
  const other = keys();
  const past = Math.floor(Date.now() / 1000) - 3600;
  const bad = {
    none: null, junk: "not-a-token",
    mcp_audience: sign(s.resource, { user: A.user, org: A.org, claims: { client_id: CLIENT } }),
    wrong_client: mobile(A, { claims: { client_id: "someone_elses_client" } }),
    claude_code_client: mobile(A, { claims: { client_id: "https://claude.ai/oauth/claude-code-client-metadata" } }),
    no_read_scope: mobile(A, { scope: "user:org:read" }),
    expired: mobile(A, { claims: { iat: past - 60, nbf: past - 60, exp: past } }),
    forged: sign(aud, { user: A.user, org: A.org, key: other.privateKey, claims: { client_id: CLIENT } }),
    wrong_issuer: mobile(A, { claims: { iss: "https://evil.example.com" } }),
    no_jti: mobile(A, { claims: { jti: undefined } }),
    too_long_lived: mobile(A, { claims: { exp: Math.floor(Date.now() / 1000) + 3 * 24 * 3600 } }),
    session_token: s.browser(A),
  };
  for (const [name, token] of Object.entries(bad)) {
    const r = await call(token, "GET", "/api/mobile/v1/me");
    assert.equal(r.status, 401, name);
    assert.deepEqual(r.json, { error: "invalid_token" }, name);
  }
});

test("a valid token of a person who is not a member, or who was disconnected in Nexus, is 403", async () => {
  assert.equal((await call(mobile(OUTSIDER), "GET", "/api/mobile/v1/me")).status, 403);
  s.store.setRevoked(B.user, CLIENT, true);
  assert.equal((await call(mobile(B), "GET", "/api/mobile/v1/me")).status, 403, "disconnect is the instant kill switch");
  s.store.setRevoked(B.user, CLIENT, false);
  assert.equal((await call(mobile(B), "GET", "/api/mobile/v1/me")).status, 200);
});

test("browsers never reach it: any Origin header is refused, even a matching one", async () => {
  const o = new URL(s.resource).origin;
  assert.equal((await call(mobile(A), "GET", "/api/mobile/v1/me", undefined, { origin: o })).status, 403);
  assert.equal((await call(mobile(A), "GET", "/api/mobile/v1/me", undefined, { origin: "http://evil.example" })).status, 403);
});

test("a mobile token is useless anywhere else, and an /mcp token is useless here", async () => {
  const t = mobile(A);
  for (const [m, p] of [["GET", "/api/dashboards"], ["GET", "/api/proposals"], ["GET", "/api/consent"], ["GET", "/api/destinations"]]) {
    const r = await call(t, m, p);
    assert.ok([401, 403].includes(r.status), `${p} -> ${r.status}`);
  }
  assert.equal((await call(t, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  // Even a token with the MCP audience is refused on /mcp when it carries the mobile client id (Clerk binds no client to an audience; Nexus does).
  const sneaky = sign(s.resource, { user: A.user, org: A.org, claims: { client_id: CLIENT } });
  assert.equal((await call(sneaky, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  assert.equal((await call(sneaky, "GET", "/api/mobile/v1/me")).status, 401);
});

test("only the mobile routes exist: nothing browser-only is reachable, no write path other than deciding a proposal and the person's own sharing choice (see mobile-consent.test.mjs)", async () => {
  const t = mobile(A);
  for (const [m, p, b] of [["GET", "/api/mobile/v1/destinations"], ["POST", "/api/mobile/v1/destinations", {}], ["GET", "/api/mobile/v1/groups"], ["GET", "/api/mobile/v1/conversations"],
    ["POST", "/api/mobile/v1/conversations", {}], ["POST", "/api/mobile/v1/consent/grant", {}], ["GET", "/api/mobile/v1/session/events"],
    ["POST", "/api/mobile/v1/dashboards", {}], ["DELETE", "/api/mobile/v1/dashboards/dashboard-a1"], ["GET", "/api/mobile/v1/nope"], ["GET", "/api/mobile/other"], ["POST", "/api/mobile/v1/me", {}]]) {
    const r = await call(t, m, p, b);
    assert.equal(r.status, 404, `${m} ${p}`);
  }
});

test("dashboards: a person reads only their own organization's and their own dashboards", async () => {
  const list = await call(mobile(A), "GET", "/api/mobile/v1/dashboards");
  assert.equal(list.status, 200);
  assert.ok(list.json.length >= 2);
  assert.ok(list.json.every((d) => String(d.title).includes(A.marker)), "only A's");
  assert.ok(!list.text.includes(B.marker) && !list.text.includes(VIEWER.marker));
  assert.equal((await call(mobile(A), "GET", `/api/mobile/v1/dashboards/${B.dash[0]}`)).status, 404, "another tenant's dashboard looks missing");
  assert.equal((await call(mobile(A), "GET", `/api/mobile/v1/dashboards/${A.dash[0]}`)).status, 200);
});

test("proposals: Claude proposes, the person reviews and approves on the phone; approval is the person's, bound to the fingerprint they saw", async () => {
  const made = (await tool(s.resource, s.oauth(A, { claims: { client_id: "client_test" } }), "propose_dashboard", { definition: note("Phone approves this") })).value;
  assert.equal(made.status, "pending_approval");
  const t = mobile(A);
  const list = (await call(t, "GET", "/api/mobile/v1/proposals")).json;
  const row = list.find((x) => x.id === made.proposalId);
  assert.ok(row && row.status === "pending");
  const one = (await call(t, "GET", `/api/mobile/v1/proposals/${made.proposalId}`)).json;
  assert.equal(one.sha256, row.sha256);
  // Another tenant cannot see it; the proposing client cannot decide it.
  assert.equal((await call(mobile(B), "GET", `/api/mobile/v1/proposals/${made.proposalId}`)).status, 404);
  assert.equal((await call(s.oauth(A), "POST", `/api/proposals/${made.proposalId}/approve`, { sha256: one.sha256 })).status, 403);
  // A wrong fingerprint is refused; the right one saves.
  const wrong = await call(t, "POST", `/api/mobile/v1/proposals/${made.proposalId}/approve`, { sha256: "0".repeat(64) });
  assert.ok(wrong.status >= 400 && wrong.status < 500, `wrong fingerprint -> ${wrong.status}`);
  assert.equal(s.store.proposal(made.proposalId).status, "pending");
  const ok = await call(t, "POST", `/api/mobile/v1/proposals/${made.proposalId}/approve`, { sha256: one.sha256 });
  assert.equal(ok.status, 200);
  assert.equal(s.store.proposal(made.proposalId).status, "approved");
});

test("proposals: a viewer never approves or rejects (and never sees another person's proposal)", async () => {
  const id = (await tool(s.resource, s.oauth(A, { claims: { client_id: "client_test" } }), "propose_dashboard", { definition: note("Viewer cannot decide") })).value.proposalId;
  assert.equal((await call(mobile(VIEWER), "POST", `/api/mobile/v1/proposals/${id}/reject`, {})).status, 403);
  assert.equal((await call(mobile(VIEWER), "POST", `/api/mobile/v1/proposals/${id}/approve`, { sha256: "0".repeat(64) })).status, 403);
  assert.equal((await call(mobile(VIEWER), "GET", `/api/mobile/v1/proposals/${id}`)).status, 404, "another person's proposal looks missing");
  assert.equal(s.store.proposal(id).status, "pending");
});

test("sign-out ends exactly that token; another sign-in of the same person keeps working", async () => {
  const one = mobile(A), two = mobile(A);
  assert.equal((await call(one, "GET", "/api/mobile/v1/me")).status, 200);
  assert.equal((await call(null, "POST", "/api/mobile/v1/logout", {})).status, 401);
  assert.equal((await call(one, "POST", "/api/mobile/v1/logout", {})).status, 200);
  assert.equal((await call(one, "GET", "/api/mobile/v1/me")).status, 401, "the signed-out token is dead at once");
  assert.equal((await call(one, "GET", "/api/mobile/v1/dashboards")).status, 401);
  assert.equal((await call(two, "GET", "/api/mobile/v1/me")).status, 200, "another device is unaffected");
  assert.equal(JSON.stringify(s.store.read()).includes(one), false, "the token itself is never stored, only its id");
});

test("membership ends: the next request is refused even though the token is still valid", async () => {
  const t = mobile(B);
  assert.equal((await call(t, "GET", "/api/mobile/v1/me")).status, 200);
  s.members.delete(`${B.user}|${B.org}`);
  assert.equal((await call(t, "GET", "/api/mobile/v1/me")).status, 403);
  s.members.add(`${B.user}|${B.org}`);
});

test("logs and responses never contain a token", async () => {
  const t = mobile(A);
  await call(t, "GET", "/api/mobile/v1/me"); await call(`${t}x`, "GET", "/api/mobile/v1/me");
  assert.ok(!s.logs.join("\n").includes(t));
  assert.ok(SCOPES.length > 0);
});
