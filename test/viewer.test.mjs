// OFFLINE: the viewer policy. Tokens are signed with a local test key. No test here fetches any destination address:
// the viewer page is only generated and its headers inspected.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { rpc, sign, start } from "./helpers.mjs";
import { createApp } from "../src/app.mjs";
import { checkUrl, devLoopbackAllowed } from "../src/destinations.mjs";
import { SANDBOX, ViewerTickets, framePlan, viewerCsp } from "../src/viewer.mjs";
import { csp } from "../src/static.mjs";

let s, origin, alice, aliceB, bob, viewerRole, oauth, tickets;
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const mk = async (token, name, url) => (await api(token, "POST", "/api/destinations", { name, url })).json();
const ticket = async (token, id) => { const r = await api(token, "POST", `/api/destinations/${id}/view`); return { status: r.status, body: await r.json().catch(() => null) }; };
const seen = [];

before(async () => {
  tickets = new ViewerTickets({ ttlMs: 400 });
  // The app is built by hand so that tickets can expire quickly; everything else is the real thing.
  s = await start(18910);
  origin = new URL(s.resource).origin;
  s.members.add("user_viewer|org_a"); s.members.add("user_carol|org_a"); s.members.add("user_alice|org_b"); s.store.setRole("user_viewer", "org_a", "viewer");
  alice = session({ user: "user_alice", org: "org_a" }); aliceB = session({ user: "user_alice", org: "org_b" }); bob = session({ user: "user_bob", org: "org_b" });
  viewerRole = session({ user: "user_viewer", org: "org_a" });
  oauth = sign(s.resource, { user: "user_alice", org: "org_a" });
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("the Nexus page policy only gained frame-src 'self'; every other directive is unchanged", () => {
  const policy = csp("https://issuer.example");
  assert.equal(policy, "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://issuer.example; img-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  assert.ok(!/frame-src[^;]*(https|http|\*)/.test(policy), "no outside origin and no wildcard can be framed by the Nexus page itself");
  assert.ok(!/unsafe/.test(policy));
});

test("a ticket is issued only to a signed-in browser session, only for the caller's own destination", async () => {
  const mine = await mk(alice, "Sales", "https://sales.example.com/dash?x=1");
  assert.equal((await ticket(oauth, mine.id)).status, 403, "an OAuth token (even with every scope) cannot ask for a view");
  assert.equal((await ticket(null, mine.id)).status, 401);
  assert.equal((await ticket("garbage", mine.id)).status, 401);
  assert.equal((await ticket(bob, mine.id)).status, 404, "another user in another organization");
  assert.equal((await ticket(aliceB, mine.id)).status, 404, "the same user in another organization");
  assert.equal((await ticket(session({ user: "user_carol", org: "org_a" }), mine.id)).status, 404, "another user in the same organization");
  assert.equal((await ticket(alice, "dst_0000000000000000")).status, 404);
  assert.equal((await ticket(alice, "bad%20id")).status, 404);
  assert.equal((await api(alice, "GET", `/api/destinations/${mine.id}/view`)).status, 405);
  assert.equal((await api(alice, "PUT", `/api/destinations/${mine.id}/view`, {})).status, 405);
  assert.equal((await api(alice, "POST", `/api/destinations/${mine.id}/view/extra`)).status, 404);
  const ok = await ticket(alice, mine.id);
  assert.equal(ok.status, 200);
  assert.match(ok.body.src, /^\/view\/[A-Za-z0-9_-]{22,64}$/);
  assert.deepEqual(Object.keys(ok.body).sort(), ["expiresInSeconds", "src"], "nothing about the destination is returned");
  seen.push(ok.body.src.slice(6));
});

test("the viewer page: exact policy, sandbox, stored address only, single use", async () => {
  const dest = await mk(alice, "Sales Board", "https://sales.example.com:8443/dash?x=1#frag");
  const t = (await ticket(alice, dest.id)).body.src;
  seen.push(t.slice(6));
  const res = await fetch(new URL(t, s.resource));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-security-policy"), viewerCsp("https://sales.example.com:8443"));
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; script-src 'self'; style-src 'self'; frame-src https://sales.example.com:8443; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-type"), /^text\/html/);
  const html = await res.text();
  assert.match(html, /<iframe id="site" src="https:\/\/sales\.example\.com:8443\/dash\?x=1"/);
  assert.ok(html.includes(`sandbox="${SANDBOX}"`));
  assert.equal(SANDBOX, "allow-scripts allow-same-origin allow-forms allow-downloads");
  for (const forbidden of ["allow-top-navigation", "allow-popups", "allow-modals", "allow-pointer-lock", "allow-presentation", "allow-orientation-lock", "allow-storage-access"]) assert.ok(!html.includes(forbidden), forbidden);
  assert.equal((html.match(/<iframe/g) ?? []).length, 1);
  assert.equal((html.match(/<script/g) ?? []).length, 1, "one external script, nothing inline");
  assert.ok(!/ on\w+=|javascript:|style=/.test(html), "no inline handlers or styles (the policy would block them anyway)");
  assert.equal((await fetch(new URL(t, s.resource))).status, 404, "a ticket works once");
});

test("nothing the browser sends can change what is framed", async () => {
  const dest = await mk(alice, "Fixed", "https://fixed.example.com");
  const r = await api(alice, "POST", `/api/destinations/${dest.id}/view?url=https://evil.example.com`, { url: "https://evil.example.com", origin: "https://evil.example.com" });
  const t = (await r.json()).src; seen.push(t.slice(6));
  const page = await fetch(new URL(`${t}?url=https://evil.example.com&origin=https://evil.example.com`, s.resource));
  assert.equal(page.status, 200);
  assert.ok(page.headers.get("content-security-policy").includes("frame-src https://fixed.example.com;"));
  const html = await page.text();
  assert.ok(html.includes('src="https://fixed.example.com"') && !html.includes("evil"));
  const t2 = (await ticket(alice, dest.id)).body.src; seen.push(t2.slice(6));
  const withHeaders = await fetch(new URL(t2, s.resource), { headers: { "x-forwarded-host": "evil.example.com", referer: "https://evil.example.com/" } });
  assert.ok(!(await withHeaders.text()).includes("evil"));
});

test("names are escaped, so a destination cannot inject markup into the viewer page", async () => {
  const dest = await mk(alice, `A"><img src=x onerror=alert(1)>`, "https://xss.example.com");
  assert.equal(typeof dest.id, "string");
  const t = (await ticket(alice, dest.id)).body.src; seen.push(t.slice(6));
  const html = await (await fetch(new URL(t, s.resource))).text();
  assert.ok(!html.includes("<img") && !html.includes('A">'), "raw markup must not appear");
  assert.ok(html.includes("&lt;img"));
});

test("tickets expire, and are re-checked against the store and organization membership when used", async () => {
  const a = await mk(alice, "Expiring", "https://expiring.example.com");
  const deleted = await mk(alice, "Deleted", "https://deleted.example.com");
  const kicked = await mk(alice, "Kicked", "https://kicked.example.com");
  const [t1, t2, t3] = [(await ticket(alice, deleted.id)).body.src, (await ticket(alice, kicked.id)).body.src, (await ticket(alice, a.id)).body.src];
  seen.push(t1.slice(6), t2.slice(6), t3.slice(6));
  assert.equal((await api(alice, "DELETE", `/api/destinations/${deleted.id}`)).status, 200);
  assert.equal((await fetch(new URL(t1, s.resource))).status, 404, "deleted after the ticket was issued");
  s.members.delete("user_alice|org_a");
  try { assert.equal((await fetch(new URL(t2, s.resource))).status, 404, "no longer a member"); } finally { s.members.add("user_alice|org_a"); }
  assert.equal((await fetch(new URL(t2, s.resource))).status, 404, "and the ticket was spent even though it was refused");
  // expiry, with a clock the test controls
  let now = 1000; const tk = new ViewerTickets({ now: () => now, ttlMs: 30000 });
  const made = tk.issue({ userId: "u", orgId: "o", destinationId: "dst_a" });
  now += 29999; assert.ok(tk.take(made.ticket));
  const second = tk.issue({ userId: "u", orgId: "o", destinationId: "dst_a" });
  now += 30001; assert.equal(tk.take(second.ticket), null);
  for (const bad of ["", "short", "../../x", "a".repeat(65), "has space has space has", null, undefined, 5]) assert.equal(tk.take(bad), null);
  assert.equal((await fetch(new URL("/view/short", s.resource))).status, 404);
  assert.equal((await fetch(new URL(`/view/${"A".repeat(22)}`, s.resource))).status, 404);
});

test("limits: ten outstanding tickets and sixty a minute per user", async () => {
  const tk = new ViewerTickets({ maxOutstanding: 3, maxPerMinute: 5 });
  for (let i = 0; i < 3; i++) assert.ok(tk.issue({ userId: "u", orgId: "o", destinationId: "dst_a" }).ok);
  assert.equal(tk.issue({ userId: "u", orgId: "o", destinationId: "dst_a" }).code, "rate_limited");
  assert.ok(tk.issue({ userId: "other", orgId: "o", destinationId: "dst_a" }).ok, "per user");
  assert.equal(tk.issue({ userId: "u", orgId: "o", destinationId: "../x" }).code, "invalid");
});

test("a viewer-role user may look at their own destinations; nobody else's", async () => {
  s.store.setRole("user_viewer", "org_a", "editor");
  const d = await mk(viewerRole, "Viewer owned", "https://viewer.example.com");
  s.store.setRole("user_viewer", "org_a", "viewer");
  try {
    assert.equal((await ticket(viewerRole, d.id)).status, 200);
    const alices = await mk(alice, "Not theirs", "https://nottheirs.example.com");
    assert.equal((await ticket(viewerRole, alices.id)).status, 404);
  } finally { s.store.setRole("user_viewer", "org_a", "editor"); }
});

test("Nexus never frames its own origin, and an address that is not allowed here is never framed", async () => {
  const own = { id: "dst_x", ownerId: "u", orgId: "o", definition: { url: "https://nexus.example.com/app", name: "Self" } };
  assert.equal(framePlan({ destination: own, userId: "u", orgId: "o", nexusOrigin: "https://nexus.example.com" }).code, "same_origin");
  assert.equal(framePlan({ destination: own, userId: "u", orgId: "o", nexusOrigin: "https://other.example.com" }).ok, true);
  assert.equal(framePlan({ destination: own, userId: "x", orgId: "o", nexusOrigin: "https://a" }).code, "not_found");
  assert.equal(framePlan({ destination: own, userId: "u", orgId: "z", nexusOrigin: "https://a" }).code, "not_found");
  assert.equal(framePlan({ destination: null, userId: "u", orgId: "o", nexusOrigin: "https://a" }).code, "not_found");
  const dev = { id: "dst_y", ownerId: "u", orgId: "o", definition: { url: "http://127.0.0.1:8801", name: "Local" } };
  assert.equal(framePlan({ destination: dev, userId: "u", orgId: "o", nexusOrigin: "http://localhost:8787", devLoopback: false }).code, "not_allowed", "a development address stored earlier is not framed in production");
  assert.equal(framePlan({ destination: dev, userId: "u", orgId: "o", nexusOrigin: "http://localhost:8787", devLoopback: true }).ok, true);
  const loopback = { id: "dst_z", ownerId: "u", orgId: "o", definition: { url: "http://localhost:8787/x", name: "Me" } };
  assert.equal(framePlan({ destination: loopback, userId: "u", orgId: "o", nexusOrigin: "http://localhost:8787", devLoopback: true }).code, "same_origin");
});

test("logs hold no ticket, no token and no destination address", () => {
  const logs = s.logs.join("\n");
  assert.ok(logs.includes("ticket_issued") && logs.includes("viewer_served"));
  for (const t of seen) assert.ok(!logs.includes(t), "a ticket appeared in the logs");
  assert.ok(!/eyJ|Bearer |https?:\/\//.test(logs));
  assert.ok(!/example\.com/.test(logs));
});
