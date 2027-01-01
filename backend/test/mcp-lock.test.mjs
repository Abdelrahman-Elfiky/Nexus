import { NEEDS_APPROVAL } from "../src/tools.mjs";
// /mcp never holds the store lock while asking about membership, and abandoned lookups are really cancelled.
// The REAL Clerk SDK lookup (clerkMembership) runs against a stand-in "Clerk" on 127.0.0.1 with a dummy key; MCP calls use the
// official client. Synthetic people and data, temporary folders, no other host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app.mjs";
import { clerkMembership, createVerifier } from "../src/auth.mjs";
import { createVerifiedCommit, createMembershipWatch, MAX_ANSWER_AGE_MS } from "../src/commit.mjs";
import { createConsent } from "../src/consent.mjs";
import { MAX_PENDING_PER_PERSON } from "../src/membership-wait.mjs";
import { Store } from "../src/store.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, sign } from "./helpers.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname !== "127.0.0.1") throw new Error(`test tried to reach ${hostname}`);
  return realFetch(input, init);
};

const ALICE = { userId: "user_alice", orgId: "org_a" };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const until = async (condition) => { for (let i = 0; i < 1000; i++) { if (condition()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail("never happened"); };

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  t.after(async () => { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); });
  return `http://127.0.0.1:${server.address().port}`;
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-mcp-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Stands in for Clerk's "organization memberships of one user". `mode` decides how the next requests behave. */
async function fakeClerk(t) {
  const c = { members: new Map([["user_alice", [["org_a", "orgmem_alice_1"]]], ["user_bob", [["org_b", "orgmem_bob_1"]]]]), mode: () => "answer", open: 0, started: 0, onRequest: null };
  const body = (user) => { const all = c.members.get(user) ?? []; return JSON.stringify({ data: all.map(([org, id]) => ({ object: "organization_membership", id, organization: { object: "organization", id: org }, public_user_data: { identifier: "synthetic@example.test", user_id: user } })), total_count: all.length }); };
  c.url = await serve(t, (req, res) => {
    const user = /\/users\/([^/]+)\/organization_memberships/.exec(req.url)?.[1];
    c.started++; c.open++;
    res.on("close", () => { c.open--; });
    c.onRequest?.(user);
    const mode = c.mode(user);
    if (mode === "never") return;
    res.writeHead(200, { "content-type": "application/json" });
    if (mode === "stall") return void res.write('{"data":[');
    res.end(body(user));
  });
  c.lookup = clerkMembership("sk_test_offline_dummy", PK, { apiUrl: c.url });
  return c;
}

async function nexus(t, { isMember, timeoutMs = 500 }) {
  const store = new Store(join(folder(t), "store.json"));
  let handler;
  const url = await serve(t, (req, res) => handler(req, res));
  const resource = `${url}/mcp`;
  const x = { store, resource, logs: [], clients: [] };
  x.consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: { stamp: () => "synthetic", on: () => true } });
  handler = createApp({
    verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    publishableKey: PK, issuer: ISSUER, resource, store, consent: x.consent, isMember, requestMembershipTimeoutMs: timeoutMs,
    log: (event, fields) => { x.logs.push([event, fields]); },
  });
  x.stats = handler.membershipLookups;
  t.after(async () => { for (const c of x.clients) await c.close(); });
  return x;
}

async function connect(x) {
  const listening = deferred(), statuses = [];
  const bearer = sign(x.resource);
  const transport = new StreamableHTTPClientTransport(new URL(x.resource), {
    authProvider: { token: async () => bearer },
    fetch: async (url, init) => { const res = await fetch(url, init); statuses.push(res.status); if (init?.method === "GET") listening.resolve(); return res; },
  });
  const client = new Client({ name: "nexus-lock", version: "0.0.0" });
  try { await client.connect(transport); } catch (e) { await client.close(); throw Object.assign(e, { statuses }); }
  x.clients.push(client);
  await listening.promise;
  return { client, statuses };
}
function allow(x, membershipId = "orgmem_alice_1") {
  const actor = { ...ALICE, clientId: "client_test", membershipId };
  for (const tier of ["T0", "T1"]) assert.deepEqual(x.consent.grant(actor, { kind: "mcp", clientId: "client_test", tier, revision: x.consent.describe(actor, "mcp", "client_test").revision }), { ok: true });
}
const consented = (x) => x.consent.describe(ALICE, "mcp", "client_test").active;
const add = (x, name) => assert.equal(x.store.createDestination(ALICE, { name, url: "https://synthetic.example.test/" }).ok, true);
const call = async (c) => JSON.parse((await c.client.callTool({ name: "destination_list", arguments: {} })).content[0].text);

// ---- the real Clerk SDK request can be cancelled ----

test("real SDK lookup: it answers, and passing a signal changes nothing when nobody aborts", async (t) => {
  const clerk = await fakeClerk(t);
  assert.equal(await clerk.lookup("user_alice", "org_a"), "orgmem_alice_1");
  assert.equal(await clerk.lookup("user_alice", "org_a", { signal: new AbortController().signal }), "orgmem_alice_1");
  assert.equal(await clerk.lookup("user_alice", "org_b", { signal: new AbortController().signal }), null);
});

for (const mode of ["never", "stall"]) {
  test(`real SDK lookup: aborting closes the connection (${mode === "never" ? "no response" : "half a response"}), and no other lookup`, async (t) => {
    const clerk = await fakeClerk(t);
    clerk.mode = () => mode;
    const mine = new AbortController(), other = new AbortController();
    const first = clerk.lookup("user_alice", "org_a", { signal: mine.signal });
    const second = clerk.lookup("user_bob", "org_b", { signal: other.signal });
    let secondEnded = false; second.catch(() => {}).finally(() => { secondEnded = true; });
    await until(() => clerk.open === 2);
    mine.abort();
    await assert.rejects(first);
    await until(() => clerk.open === 1);
    assert.equal(secondEnded, false);
    other.abort();
    await assert.rejects(second);
    await until(() => clerk.open === 0);
  });
}

test("real SDK lookup: many unanswered MCP requests leave nothing outstanding, and service recovers by itself", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  add(x, "Alice Only");
  const c = await connect(x);
  allow(x);
  assert.equal((await call(c))[0].name, "Alice Only");
  clerk.mode = () => "never";
  for (let round = 0; round < 3; round++) { // three times the per-person cap: none of the slots stays taken
    const results = await Promise.allSettled(Array.from({ length: MAX_PENDING_PER_PERSON }, () => call(c)));
    assert.ok(results.every((r) => r.status === "rejected"), "nothing was released");
    await until(() => clerk.open === 0);
    assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
  }
  assert.equal(x.logs.filter(([e]) => e === "tool").length, 1, "only the successful call reached a tool");
  assert.equal(consented(x), true, "a timeout ends and grants nothing");
  clerk.mode = () => "answer";
  assert.equal((await call(c))[0].name, "Alice Only");
});

test("real SDK lookup: over the cap no request is made; the cancelled ones free the cap without a restart", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup, timeoutMs: 2000 });
  const c = await connect(x);
  allow(x);
  clerk.mode = () => "never";
  const before = clerk.started;
  const results = await Promise.allSettled(Array.from({ length: MAX_PENDING_PER_PERSON + 5 }, () => call(c)));
  assert.ok(results.every((r) => r.status === "rejected"));
  assert.equal(clerk.started - before, MAX_PENDING_PER_PERSON);
  await until(() => clerk.open === 0 && x.stats().pending === 0);
  clerk.mode = () => "answer";
  assert.deepEqual(await call(c), []);
});

test("a timeout revives no consent: removed and added again still needs a new grant", async (t) => {
  const clerk = await fakeClerk(t);
  const x = await nexus(t, { isMember: clerk.lookup });
  const c = await connect(x);
  allow(x);
  clerk.mode = () => "never";
  await assert.rejects(call(c));
  clerk.mode = () => "answer";
  clerk.members.set("user_alice", []);
  await assert.rejects(call(c));
  assert.equal(consented(x), false);
  clerk.members.set("user_alice", [["org_a", "orgmem_alice_2"]]);
  assert.deepEqual(await call(c), { error: "consent_required", message: NEEDS_APPROVAL });
  assert.equal(consented(x), false);
});

// ---- the store lock is free during every /mcp lookup ----

/** A stand-in lookup that, at every question, proves the store can be written; `hold(n)` may delay the n-th answer. */
function watched(members = new Map([["user_alice|org_a", "orgmem_alice_1"]])) {
  const w = { members, n: 0, hold: null, store: null, writable: [] };
  w.lookup = async (userId, orgId) => {
    const n = ++w.n;
    w.store.change(() => {}); // throws "lock_busy" if this process holds the store lock
    w.writable.push(n);
    const answer = w.members.get(`${userId}|${orgId}`) ?? null;
    return w.hold?.(n) ?? answer;
  };
  return w;
}
async function first(t) {
  const w = watched();
  const x = await nexus(t, { isMember: w.lookup, timeoutMs: 5000 });
  w.store = x.store;
  return { w, x };
}
const seeded = (x) => x.store.isSeeded(ALICE.userId, ALICE.orgId);

test("a first request seeds the person, and the lock is free at every membership question", async (t) => {
  const { w, x } = await first(t);
  await connect(x);
  assert.equal(seeded(x), true);
  assert.ok(w.n >= 3);
  assert.equal(w.writable.length, w.n);
});

/** Holds the lookup that precedes the seeding write (the second of a first request), changes something, then answers. */
async function duringSeed(t, change) {
  const { w, x } = await first(t);
  const reached = deferred(), answer = deferred();
  w.hold = (n) => (n === 2 ? (reached.resolve(), answer.promise) : null);
  const connecting = connect(x).then((c) => c, (e) => e);
  await reached.promise;
  await change(x, w);
  answer.resolve("orgmem_alice_1");
  return { w, x, outcome: await connecting };
}

for (const [what, change] of [
  ["a disconnect", (x) => x.store.setRevoked("user_alice", "client_test", true)],
  ["a disconnect and reconnect", (x) => { x.store.setRevoked("user_alice", "client_test", true); x.store.setRevoked("user_alice", "client_test", false); }],
]) {
  test(`${what} while membership is being checked: nothing is written`, async (t) => {
    const { x, outcome } = await duringSeed(t, change);
    assert.equal(outcome.statuses.at(-1), 403);
    assert.equal(seeded(x), false);
  });
}

test("a removal learned from another request while this one is still checking: its older 'yes' writes nothing", async (t) => {
  const { x, outcome } = await duringSeed(t, async (x, w) => {
    w.members.clear();
    await assert.rejects(connect(x));
  });
  assert.equal(outcome.statuses.at(-1), 403);
  assert.equal(seeded(x), false);
});

// ---- the commit itself ----

function committer(t, { during = () => {}, answer = "orgmem_alice_1", now = Date.now, expiresAt = undefined } = {}) {
  const store = new Store(join(folder(t), "store.json"));
  store.setRole("user_alice", "org_a", "editor");
  const watch = createMembershipWatch();
  const isMember = async (u, o) => { watch.note(u, o, answer); await during({ store, watch }); return answer; };
  const commit = createVerifiedCommit({ store, watch, isMember, principal: { ...ALICE, clientId: "client_test", scopes: [] }, epoch: "", expiresAt, now });
  const written = [];
  const run = () => commit((fresh) => (fresh.role === "editor" ? { ok: true } : { ok: false, code: "forbidden" }), (fresh) => { written.push(fresh.membershipId); return { ok: true }; });
  return { store, watch, run, written };
}

test("an editor with a current membership is written for, under the membership it was checked with", async (t) => {
  const c = committer(t);
  assert.deepEqual(await c.run(), { ok: true });
  assert.deepEqual(c.written, ["orgmem_alice_1"]);
});

for (const [what, options, reason] of [
  ["demotion during the lookup", { during: ({ store }) => store.setRole("user_alice", "org_a", "viewer") }, "forbidden"],
  ["disconnect during the lookup", { during: ({ store }) => store.setRevoked("user_alice", "client_test", true) }, "forbidden"],
  ["removal reported after the answer", { during: ({ watch }) => watch.note("user_alice", "org_a", null) }, "forbidden"],
  ["a new membership ID reported after the answer", { during: ({ watch }) => watch.note("user_alice", "org_a", "orgmem_alice_2") }, "forbidden"],
  ["a removal, then an old 'yes' arriving late", { during: ({ watch }) => { watch.note("user_alice", "org_a", null); watch.note("user_alice", "org_a", "orgmem_alice_1"); } }, "forbidden"],
  ["not a member", { answer: null }, "forbidden"],
  ["an expired token", { expiresAt: 1 }, "forbidden"],
]) {
  test(`${what}: nothing is written`, async (t) => {
    const c = committer(t, options);
    assert.equal((await c.run()).reason, reason);
    assert.deepEqual(c.written, []);
  });
}

test("an answer that grew too old while waiting for the lock is not used", async (t) => {
  let reads = 0, clock = 0;
  const c = committer(t, { now: () => (clock += reads++ ? MAX_ANSWER_AGE_MS + 1 : 0) });
  assert.equal((await c.run()).reason, "store_unavailable");
  assert.deepEqual(c.written, []);
});
