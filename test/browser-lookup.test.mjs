// /api and the viewer page share the bounded, cancellable membership lookup of /mcp. Real HTTP requests against the real app; the
// REAL Clerk SDK lookup runs against a stand-in "Clerk" on 127.0.0.1 with a dummy key (or a fake lookup where timing is the
// point). Synthetic people and data, temporary folders, loopback only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.mjs";
import { clerkMembership, createSessionVerifier, createVerifier } from "../src/auth.mjs";
import { createConsent } from "../src/consent.mjs";
import { MAX_PENDING_PER_PERSON } from "../src/membership-wait.mjs";
import { sampleDashboard } from "../src/dashboards.mjs";
import { Store } from "../src/store.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, browserToken } from "./helpers.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname !== "127.0.0.1") throw new Error(`test tried to reach ${hostname}`);
  return realFetch(input, init);
};

const ALICE = { userId: "user_alice", orgId: "org_a" };
const SECRET = "ALICE_PRIVATE_DASHBOARD_NAME";
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const until = async (condition) => { for (let i = 0; i < 1000; i++) { if (condition()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail("never happened"); };

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  t.after(async () => { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); });
  return `http://127.0.0.1:${server.address().port}`;
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-browser-lookup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A stand-in for Clerk's membership list; `mode` decides how requests behave: answer | never | stall | fail. */
async function fakeClerk(t) {
  const c = { members: new Map([["user_alice", [["org_a", "orgmem_alice_1"]]], ["user_bob", [["org_b", "orgmem_bob_1"]]]]), mode: () => "answer", open: 0, started: 0 };
  const body = (user) => { const all = c.members.get(user) ?? []; return JSON.stringify({ data: all.map(([org, id]) => ({ object: "organization_membership", id, organization: { object: "organization", id: org }, public_user_data: { identifier: "synthetic@example.test", user_id: user } })), total_count: all.length }); };
  c.url = await serve(t, (req, res) => {
    const user = /\/users\/([^/]+)\/organization_memberships/.exec(req.url)?.[1];
    c.started++; c.open++;
    res.on("close", () => { c.open--; });
    const mode = c.mode(user);
    if (mode === "never") return;
    if (mode === "fail") { res.writeHead(500, { "content-type": "application/json" }); return void res.end('{"errors":[{"message":"synthetic outage"}]}'); }
    res.writeHead(200, { "content-type": "application/json" });
    if (mode === "stall") return void res.write('{"data":[');
    res.end(body(user));
  });
  c.lookup = clerkMembership("sk_test_offline_dummy", PK, { apiUrl: c.url });
  return c;
}

async function nexus(t, { isMember, timeoutMs = 400 }) {
  const store = new Store(join(folder(t), "store.json"));
  store.setRole(ALICE.userId, ALICE.orgId, "editor");
  let handler;
  const url = await serve(t, (req, res) => handler(req, res));
  const resource = `${url}/mcp`;
  const x = { store, url, resource, logs: [] };
  x.consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: { stamp: () => "synthetic", on: () => true } });
  handler = createApp({
    verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    verifySession: createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin: url, jwtKey: KEY.publicKey }),
    publishableKey: PK, issuer: ISSUER, resource, store, consent: x.consent, isMember, requestMembershipTimeoutMs: timeoutMs,
    log: (event, fields) => { x.logs.push([event, fields]); },
  });
  x.stats = handler.membershipLookups;
  store.seed(ALICE.userId, ALICE.orgId);
  assert.equal(store.create(ALICE, sampleDashboard("dashboard-a1", SECRET, "synthetic body")).ok, true);
  return x;
}
const token = (x, user = ALICE.userId, org = ALICE.orgId) => browserToken(x.resource, { user, org });
const api = async (x, method, path, { who = token(x), body, signal } = {}) => {
  const res = await fetch(new URL(path, x.url), { method, signal, headers: { origin: x.url, authorization: `Bearer ${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, text };
};
const groups = (x) => x.store.groups().length;
const noData = (r) => assert.ok(!r.text.includes(SECRET) && r.status !== 200, `released data: ${r.status} ${r.text.slice(0, 80)}`);

test("a current member is served on /api reads and writes, and the lookup count returns to zero", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  const read = await api(x, "GET", "/api/dashboards");
  assert.equal(read.status, 200);
  assert.ok(read.text.includes(SECRET));
  assert.equal((await api(x, "POST", "/api/groups", { body: { name: "g1" } })).status, 201);
  assert.equal(groups(x), 1);
  assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
});

test("a destination's viewer ticket is issued and the page is served, each after a bounded lookup", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  const made = x.store.createDestination(ALICE, { name: "Synthetic", url: "https://synthetic.example.test/" });
  assert.equal(made.ok, true);
  const ticket = await api(x, "POST", `/api/destinations/${made.value.id}/view`);
  assert.equal(ticket.status, 200);
  const page = await fetch(new URL(JSON.parse(ticket.text).src, x.url));
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("synthetic.example.test"));
});

for (const mode of ["never", "stall", "fail"]) {
  test(`/api: a lookup that is ${mode === "fail" ? "failing" : mode === "never" ? "never answered" : "half answered"} ends refused within the limit; no data, nothing open afterwards`, async (t) => {
    const clerk = await fakeClerk(t);
    const x = await nexus(t, { isMember: clerk.lookup });
    clerk.mode = () => mode;
    const began = Date.now();
    noData(await api(x, "GET", "/api/dashboards"));
    assert.ok(Date.now() - began < 3000);
    const before = groups(x);
    assert.ok((await api(x, "POST", "/api/groups", { body: { name: "refused" } })).status >= 400);
    assert.equal(groups(x), before);
    await until(() => clerk.open === 0 && x.stats().pending === 0);
    clerk.mode = () => "answer";
    assert.equal((await api(x, "GET", "/api/dashboards")).status, 200, "service recovers by itself");
  });
}

test("viewer: a ticket whose membership lookup never answers shows nothing and is not usable again", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  const made = x.store.createDestination(ALICE, { name: "Synthetic", url: "https://synthetic.example.test/" });
  const src = JSON.parse((await api(x, "POST", `/api/destinations/${made.value.id}/view`)).text).src;
  clerk.mode = () => "never";
  const page = await fetch(new URL(src, x.url));
  assert.ok(page.status >= 400);
  assert.ok(!(await page.text()).includes("synthetic.example.test"));
  await until(() => clerk.open === 0);
  clerk.mode = () => "answer";
  assert.ok((await fetch(new URL(src, x.url))).status >= 400, "single use");
});

test("a browser that leaves during the lookup cancels the Clerk request at once and nothing is written", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup, timeoutMs: 5000 });
  clerk.mode = () => "never";
  const stop = new AbortController();
  const gone = api(x, "POST", "/api/groups", { body: { name: "abandoned" }, signal: stop.signal }).catch((e) => e);
  await until(() => clerk.open === 1);
  stop.abort();
  assert.ok((await gone) instanceof Error);
  await until(() => clerk.open === 0 && x.stats().pending === 0);
  assert.equal(groups(x), 0);
});

test("viewer: a browser that leaves during the lookup cancels the Clerk request", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup, timeoutMs: 5000 });
  const made = x.store.createDestination(ALICE, { name: "Synthetic", url: "https://synthetic.example.test/" });
  const src = JSON.parse((await api(x, "POST", `/api/destinations/${made.value.id}/view`)).text).src;
  clerk.mode = () => "never";
  const stop = new AbortController();
  const gone = fetch(new URL(src, x.url), { signal: stop.signal }).catch((e) => e);
  await until(() => clerk.open === 1);
  stop.abort();
  await gone;
  await until(() => clerk.open === 0 && x.stats().pending === 0);
});

test("many slow /api requests: at most the per-person cap reach Clerk, none is served, and all of it clears", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup, timeoutMs: 1500 });
  clerk.mode = () => "never";
  const before = clerk.started;
  const all = await Promise.all(Array.from({ length: MAX_PENDING_PER_PERSON + 12 }, () => api(x, "GET", "/api/dashboards")));
  all.forEach(noData);
  assert.ok(clerk.started - before <= MAX_PENDING_PER_PERSON);
  await until(() => clerk.open === 0 && x.stats().pending === 0);
  clerk.mode = () => "answer";
  assert.equal((await api(x, "GET", "/api/dashboards")).status, 200);
  assert.ok(x.logs.some(([e, f]) => e === "membership_wait_ended" && f.reason === "too_many_pending"));
});

test("another person's requests are not held up by one person's stuck lookups", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup, timeoutMs: 1500 });
  x.store.seed("user_bob", "org_b");
  clerk.mode = (user) => (user === "user_alice" ? "never" : "answer");
  const stuck = Array.from({ length: MAX_PENDING_PER_PERSON + 2 }, () => api(x, "GET", "/api/dashboards"));
  await until(() => clerk.open === MAX_PENDING_PER_PERSON);
  assert.equal((await api(x, "GET", "/api/dashboards", { who: token(x, "user_bob", "org_b") })).status, 200);
  (await Promise.all(stuck)).forEach(noData);
});

// ---- late answers, with a lookup whose timing the test decides ----

async function gated(t) {
  const calls = [];
  const members = new Map([["user_alice|org_a", "orgmem_alice_1"]]);
  const isMember = (u, o) => { const d = deferred(); calls.push({ key: `${u}|${o}`, ...d }); return d.promise; };
  const x = await nexus(t, { isMember, timeoutMs: 150 });
  return { x, calls, members };
}

test("a late 'yes' after the timeout releases nothing and writes nothing", async (t) => {
  const { x, calls } = await gated(t);
  noData(await api(x, "GET", "/api/dashboards"));
  assert.equal(calls.length, 1);
  const before = groups(x);
  calls[0].resolve("orgmem_alice_1");
  await until(() => x.stats().pending === 0);
  assert.equal(groups(x), before);
  const again = api(x, "GET", "/api/dashboards");
  await until(() => calls.length === 2);
  calls[1].resolve("orgmem_alice_1");
  assert.equal((await again).status, 200, "only a new request, with a new answer, is served");
});

test("a late 'removed' after the timeout still ends the person's grants", async (t) => {
  const { x, calls } = await gated(t);
  const told = [];
  const original = x.consent.membership.bind(x.consent);
  x.consent.membership = (u, o, answer) => { told.push([u, o, answer]); return original(u, o, answer); };
  noData(await api(x, "GET", "/api/dashboards"));
  assert.deepEqual(told, [], "nothing was learned before the answer");
  calls[0].resolve(null);
  await until(() => x.stats().pending === 0);
  assert.deepEqual(told, [["user_alice", "org_a", null]], "the removal reaches consent, which can only end grants");
});

// ---- authorization stays as strict as before ----

test("cross-tenant: another organization's member, and a member of one organization naming another, get nothing", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  x.store.seed("user_bob", "org_b");
  const bob = await api(x, "GET", "/api/dashboards", { who: token(x, "user_bob", "org_b") });
  assert.equal(bob.status, 200);
  assert.ok(!bob.text.includes(SECRET));
  noData(await api(x, "GET", "/api/dashboards", { who: token(x, "user_alice", "org_b") }));
  noData(await api(x, "GET", "/api/dashboards", { who: token(x, "user_bob", "org_a") }));
});

test("a disconnected browser is refused and writes nothing", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  assert.equal((await api(x, "POST", "/api/groups", { body: { name: "before" } })).status, 201);
  x.store.setRevoked(ALICE.userId, "nexus-web", true);
  const refused = await api(x, "POST", "/api/groups", { body: { name: "after" } });
  assert.ok(refused.status >= 400);
  assert.equal(groups(x), 1);
});

test("removed, then added again with a new membership: refused in between, served after", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  clerk.members.set("user_alice", []);
  noData(await api(x, "GET", "/api/dashboards"));
  assert.ok((await api(x, "POST", "/api/groups", { body: { name: "none" } })).status >= 400);
  assert.equal(groups(x), 0);
  clerk.members.set("user_alice", [["org_a", "orgmem_alice_2"]]);
  assert.equal((await api(x, "GET", "/api/dashboards")).status, 200);
});
