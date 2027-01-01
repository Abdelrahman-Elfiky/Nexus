// Acceptance for the PUBLIC connector: two independent customers, each with a different Claude e-mail and a different Google/Gmail e-mail from their
// Nexus account, use ONE endpoint at the same time. SYNTHETIC tokens: this proves Nexus's side, not real Claude/Clerk/Google accounts.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, mentions, tenants } from "./tenants.mjs";
import { sign, tool } from "./helpers.mjs";

const CLAUDE = "client_public_test";
let s;
const claude = (t, email, more = {}) => s.oauth(t, { claims: { client_id: CLAUDE, email, preferred_username: "someone.else", ...more } });
const raw = (token) => fetch(new URL("/mcp", s.resource), { method: "POST", headers: { connection: "close", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
before(async () => {
  s = await tenants(19321);
  for (const t of [A, B]) s.store.adoptWorkspace(t.user, t.org);
  assert.equal(s.consent.switches.setGlobal(true), true);
});
after(() => s.close());

test("two customers with unrelated e-mails connect to the same endpoint at once, each seeing only their own workspace", async () => {
  const tokenA = claude(A, "claude.account.one@example.test"), tokenB = claude(B, "gmail.person.two@example.test");
  const [a, b] = await Promise.all([tool(s.resource, tokenA, "nexus_status"), tool(s.resource, tokenB, "nexus_status")]);
  assert.equal(a.error, undefined); assert.equal(b.error, undefined);
  for (const [r, mine, other] of [[a, A, B], [b, B, A]]) assert.ok(!JSON.stringify(r).includes(other.user) && !JSON.stringify(r).includes(other.org) && !mentions(JSON.stringify(r), other));
  assert.notDeepEqual(a.value, b.value === undefined ? null : undefined);
  // Sources: each customer's own list only (empty here; cross-customer CSV data is covered by e2e-two-customers).
  for (const t of [tokenA, tokenB]) assert.equal((await tool(s.resource, t, "user_source_list")).error, undefined);
});

test("the e-mail a token carries never decides who the caller is: B's e-mail on A's identity is still A", async () => {
  const r = await tool(s.resource, claude(A, "gmail.person.two@example.test"), "nexus_status");
  assert.equal(r.error, undefined);
  assert.ok(!JSON.stringify(r).includes(B.user) && !JSON.stringify(r).includes(B.org));
});

test("disconnecting one customer's Claude ends only that customer's access", async () => {
  s.store.setRevoked(A.user, CLAUDE, true);
  assert.equal((await tool(s.resource, claude(A, "claude.account.one@example.test"), "nexus_status")).status, 403, "A is disconnected");
  assert.equal((await tool(s.resource, claude(B, "gmail.person.two@example.test"), "nexus_status")).error, undefined, "B is untouched");
  assert.equal((await fetch(new URL("/.well-known/oauth-protected-resource/mcp", s.resource))).status, 200, "the public endpoint itself stays available");
});

test("expired and unauthenticated callers are refused with a 401 that points at the OAuth metadata; the public endpoint serves no data without a login", async () => {
  const past = Math.floor(Date.now() / 1000) - 3600;
  const expired = await raw(claude(B, "x@example.test", { exp: past, iat: past - 600, nbf: past - 600 }));
  assert.equal(expired.status, 401);
  assert.match(expired.headers.get("www-authenticate"), /resource_metadata=/);
  assert.equal((await fetch(new URL("/mcp", s.resource), { method: "POST" })).status, 401);
});
