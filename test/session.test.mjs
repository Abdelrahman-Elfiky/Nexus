// OFFLINE: browser-session tokens signed with a local test key, NOT issued by Clerk.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { demoDashboard } from "./demo.mjs";
import { ISSUER, keys, rpc, seedDashboard, sign, start, tool } from "./helpers.mjs";

let s, origin, mine;
const session = ({ user = "user_alice", org = "org_a", claims = {}, key = undefined } = {}) => sign(s.resource, { user, ...(key ? { key } : {}), header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org }, ...claims } });
const api = (token, path, init = {}) => fetch(new URL(path, s.resource), { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
before(async () => {
  s = await start(18906); origin = new URL(s.resource).origin;
  mine = seedDashboard(s.store, undefined, demoDashboard());
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("a signed-in browser user reads their own dashboards and data", async () => {
  assert.equal((await api(session(), "/api/dashboards")).status, 200);
  assert.equal((await api(session(), `/api/dashboards/${mine.id}/data`)).status, 200);
});
test("bad session tokens are refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  const bad = { "no token": null, "no azp": session({ claims: { azp: undefined } }), "other azp": session({ claims: { azp: "http://localhost:3000" } }),
    "other issuer": session({ claims: { iss: `${ISSUER}.evil` } }), expired: session({ claims: { exp: now - 60, nbf: now - 600, iat: now - 600 } }),
    "other key": session({ key: keys().privateKey }), audience: session({ claims: { aud: "x" } }), "no sid": session({ claims: { sid: undefined } }),
    pending: session({ claims: { sts: "pending" } }), impersonation: session({ claims: { act: { sub: "user_x" } } }), "no expiry": session({ claims: { exp: undefined } }) };
  for (const [name, token] of Object.entries(bad)) assert.equal((await api(token, "/api/dashboards")).status, 401, name);
});
test("no organization, or one the user does not belong to, is refused", async () => {
  assert.equal((await api(session({ claims: { o: undefined } }), "/api/dashboards")).status, 403);
  assert.equal((await api(session({ org: "org_b" }), "/api/dashboards")).status, 403);
});
test("another user cannot reach the dashboard, and client-supplied identities are ignored", async () => {
  const bob = session({ user: "user_bob", org: "org_b" });
  for (const path of [`/api/dashboards/${mine.id}`, `/api/dashboards/${mine.id}/data`, `/api/dashboards/${mine.id}/data?userId=user_alice&orgId=org_a`])
    assert.equal((await api(bob, path, { headers: { "x-user-id": "user_alice", "x-org-id": "org_a" } })).status, 404, path);
  const list = await (await api(bob, "/api/dashboards?ownerId=user_alice")).json();
  assert.ok(!list.some((d) => d.id === mine.id));
});
test("a session token is read only and never works on /mcp", async () => {
  assert.equal((await rpc(s.resource, session(), "tools/list")).status, 401);
  assert.equal((await api(session(), "/api/dashboards", { method: "POST" })).status, 405);
});
test("the sign-in page carries only the publishable key, and only safe Clerk files are served", async () => {
  const page = await api(null, "/app/");
  const html = await page.text();
  assert.match(html, /data-clerk-publishable-key="pk_test_/);
  assert.doesNotMatch(html, /sk_test|__PUBLISHABLE_KEY__/);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self';/);
  assert.equal((await api(null, "/app/clerk/clerk.browser.js")).status, 200);
  for (const path of ["/app/clerk/clerk.js", "/app/clerk/stripe-vendors_clerk.browser_1f1990_6.50.5.js", "/app/clerk/../../config.json"]) assert.notEqual((await api(null, path)).status, 200, path);
  assert.ok(!s.logs.some((l) => l.includes("eyJ")), "no token in server logs");
});
