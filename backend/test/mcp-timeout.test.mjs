// The bounded membership lookup on /mcp. The official MCP client against the real app; synthetic people and data, a temporary
// folder, an ephemeral 127.0.0.1 port, a locally signed token. The membership lookup is a stand-in the test can hold open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app.mjs";
import { createVerifier } from "../src/auth.mjs";
import { MEMBERSHIP_TIMEOUT_MS } from "../src/commit.mjs";
import { createConsent } from "../src/consent.mjs";
import { createBoundedLookup, MAX_PENDING_PER_PERSON } from "../src/membership-wait.mjs";
import { Store } from "../src/store.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, sign } from "./helpers.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname !== "127.0.0.1") throw new Error(`test tried to reach ${hostname}`);
  return realFetch(input, init);
};

const ALICE = { userId: "user_alice", orgId: "org_a" };
const BOB = { userId: "user_bob", orgId: "org_b" };
const SHORT = 500; // for the tests that must run into the limit
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = () => new Promise((r) => setImmediate(r));

async function nexus(t, { timeoutMs = SHORT, lockBefore = undefined } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-mcp-timeout-"));
  const store = new Store(join(dir, "store.json"));
  let handler;
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  const resource = `http://127.0.0.1:${server.address().port}/mcp`;
  const x = {
    store, resource, clients: [], logs: [], toolRuns: 0,
    members: new Map([["user_alice|org_a", "orgmem_alice_1"], ["user_bob|org_b", "orgmem_bob_1"]]),
    hold: null, // (userId) => a promise the lookup returns instead of the current answer
    held: [], // { userId, signal } of every held lookup
  };
  x.consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: { stamp: () => "synthetic", on: () => true } });
  // destination_list is the only reader of this: counting it shows whether the tool ran.
  const destinations = store.destinations.bind(store);
  store.destinations = () => { x.toolRuns++; return destinations(); };
  handler = createApp({
    verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    publishableKey: PK, issuer: ISSUER, resource, store, consent: x.consent, requestMembershipTimeoutMs: timeoutMs,
    isMember: (userId, orgId, options) => {
      const held = x.hold?.(userId);
      if (!held) return Promise.resolve(x.members.get(`${userId}|${orgId}`) ?? null);
      x.held.push({ userId, signal: options.signal });
      return held;
    },
    log: (event, fields) => { x.logs.push([event, fields]); },
  });
  x.stats = handler.membershipLookups;
  x.ended = () => x.logs.filter(([e]) => e === "membership_wait_ended").map(([, f]) => f.reason);
  await lockBefore?.(x);
  t.after(async () => {
    x.hold = null;
    for (const c of x.clients) await c.close();
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    rmSync(dir, { recursive: true, force: true });
  });
  return x;
}

async function connect(x, who = ALICE, mode = "legacy") {
  const replies = [], listening = deferred();
  const bearer = sign(x.resource, { user: who.userId, org: who.orgId });
  const transport = new StreamableHTTPClientTransport(new URL(x.resource), {
    authProvider: { token: async () => bearer },
    fetch: async (url, init) => {
      const res = await fetch(url, init);
      const reply = { status: res.status, body: "" };
      replies.push(reply);
      if (init?.method === "GET") listening.resolve();
      else reply.body = await res.clone().text();
      return res;
    },
  });
  const client = new Client({ name: "nexus-timeout", version: "0.0.0" }, { versionNegotiation: { mode } });
  try { await client.connect(transport); } catch (e) { await client.close(); throw Object.assign(e, { replies }); }
  x.clients.push(client);
  if (mode === "legacy") await listening.promise;
  return { client, replies };
}

function allow(x, who = ALICE) {
  const actor = { ...who, clientId: "client_test", membershipId: x.members.get(`${who.userId}|${who.orgId}`) };
  for (const tier of ["T0", "T1"]) assert.deepEqual(x.consent.grant(actor, { kind: "mcp", clientId: "client_test", tier, revision: x.consent.describe(actor, "mcp", "client_test").revision }), { ok: true });
}
const grantOf = (x, who = ALICE) => x.consent.describe(who, "mcp", "client_test");
const add = (x, who, name) => assert.equal(x.store.createDestination(who, { name, url: "https://synthetic.example.test/" }).ok, true);
const list = async (c) => JSON.parse((await c.client.callTool({ name: "destination_list", arguments: {} })).content[0].text).map((d) => d.name);

/** The call was refused like any other failed membership check, and nothing of the result left. */
async function refused(c, pending) {
  await assert.rejects(pending);
  const reply = c.replies.at(-1);
  assert.equal(reply.status, 503);
  assert.deepEqual(JSON.parse(reply.body), { error: "temporarily_unavailable" });
}

async function ready(t, options) {
  const x = await nexus(t, options);
  add(x, ALICE, "Alice Only");
  add(x, BOB, "Bob Only");
  const c = await connect(x, ALICE, options?.mode);
  allow(x);
  return { x, c };
}

for (const mode of ["legacy", "auto"]) {
  test(`[${mode}] an answer inside the limit: the call succeeds and nothing is left waiting`, async (t) => {
    const { x, c } = await ready(t, { mode, timeoutMs: 5000 });
    const answer = deferred(), reached = deferred();
    x.hold = () => { x.hold = null; reached.resolve(); return answer.promise; };
    const call = list(c);
    await reached.promise;
    assert.deepEqual(x.stats(), { pending: 1, waiting: 1 });
    answer.resolve("orgmem_alice_1");
    assert.deepEqual(await call, ["Alice Only"]);
    assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
    assert.equal(x.held[0].signal.aborted, false);
    assert.deepEqual(x.ended(), []);
  });

  test(`[${mode}] a lookup that never answers: refused at the limit, the tool never runs, no earlier answer is reused`, async (t) => {
    const { x, c } = await ready(t, { mode });
    assert.deepEqual(await list(c), ["Alice Only"]); // a positive answer just before
    const runs = x.toolRuns, grant = grantOf(x);
    x.hold = () => new Promise(() => {});
    const started = Date.now();
    await refused(c, list(c));
    assert.ok(Date.now() - started >= SHORT - 20, "not before the limit");
    assert.equal(x.toolRuns, runs);
    assert.equal(x.held[0].signal.aborted, true, "the lookup is told to stop");
    assert.deepEqual(x.ended(), ["timed_out"]);
    assert.deepEqual(x.stats(), { pending: 1, waiting: 0 }, "no timer or listener remains; only the lookup itself");
    assert.deepEqual(grantOf(x), grant, "a timeout neither ends, grants nor extends consent");
    x.hold = null;
    assert.deepEqual(await list(c), ["Alice Only"]);
  });

  test(`[${mode}] a positive answer after the limit releases nothing`, async (t) => {
    const { x, c } = await ready(t, { mode });
    const late = deferred();
    x.hold = () => { x.hold = null; return late.promise; };
    await refused(c, list(c));
    const replies = c.replies.length, runs = x.toolRuns, grant = grantOf(x);
    late.resolve("orgmem_alice_1");
    await flush();
    assert.deepEqual([c.replies.length, x.toolRuns], [replies, runs]);
    assert.equal(x.logs.filter(([e]) => e === "tool").length, 0, "the request never reached the tool");
    assert.deepEqual(grantOf(x), grant);
    assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
  });

  test(`[${mode}] a lookup that fails inside the limit is refused at once, not as a timeout`, async (t) => {
    const { x, c } = await ready(t, { mode, timeoutMs: 5000 });
    x.hold = () => Promise.reject(new Error("synthetic outage"));
    await refused(c, list(c));
    assert.equal(x.toolRuns, 0);
    assert.deepEqual(x.ended(), []);
    assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
  });
}

test("a late 'not a member' answer can still end consent", async (t) => {
  const { x, c } = await ready(t);
  const late = deferred();
  x.hold = () => { x.hold = null; return late.promise; };
  await refused(c, list(c));
  assert.equal(grantOf(x).active, true);
  late.resolve(null);
  await flush();
  assert.equal(grantOf(x).active, false);
  assert.equal(x.toolRuns, 0);
});

test("the second check, after the request body, is limited too", async (t) => {
  const { x, c } = await ready(t);
  let n = 0;
  x.hold = () => (++n === 2 ? new Promise(() => {}) : null);
  await refused(c, list(c));
  assert.equal(x.toolRuns, 0);
  assert.deepEqual(x.ended(), ["timed_out"]);
});

test("the check inside the store lock on a first request is limited, and the lock is released", async (t) => {
  const x = await nexus(t);
  let n = 0;
  x.hold = () => (++n === 2 ? new Promise(() => {}) : null);
  await assert.rejects(connect(x), (e) => e.replies.at(-1).status === 503);
  assert.equal(x.store.isSeeded(ALICE.userId, ALICE.orgId), false, "nothing was written");
  assert.deepEqual(x.ended(), ["timed_out"]);
  assert.deepEqual(await x.store.authorized(async () => ALICE, () => ({ ok: true })), { ok: true });
});

test("a client that goes away ends the wait at once, and a later answer does nothing", async (t) => {
  const { x, c } = await ready(t, { timeoutMs: 10000 });
  const late = deferred(), reached = deferred(), aborted = deferred();
  x.hold = () => { x.hold = null; reached.resolve(); return late.promise; };
  const call = assert.rejects(list(c));
  await reached.promise;
  x.held[0].signal.addEventListener("abort", () => aborted.resolve(), { once: true });
  const started = Date.now();
  await c.client.close();
  await aborted.promise;
  await call;
  assert.ok(Date.now() - started < 5000, "long before the limit");
  assert.deepEqual(x.ended(), ["client_gone"]);
  assert.deepEqual(x.stats(), { pending: 1, waiting: 0 });
  late.resolve("orgmem_alice_1");
  await flush();
  assert.equal(x.toolRuns, 0);
  assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
});

test("many slow requests at once: all refused, outstanding lookups stay capped, others are unaffected", async (t) => {
  const { x, c } = await ready(t, { timeoutMs: 2000 });
  const bob = await connect(x, BOB);
  allow(x, BOB);
  const late = deferred();
  x.hold = (userId) => (userId === ALICE.userId ? late.promise : null);
  const calls = Array.from({ length: MAX_PENDING_PER_PERSON + 4 }, () => assert.rejects(list(c)));
  assert.deepEqual(await list(bob), ["Bob Only"], "another tenant is served while they wait");
  await Promise.all(calls);
  assert.equal(x.held.length, MAX_PENDING_PER_PERSON, "no more lookups were started than the cap");
  assert.equal(x.ended().filter((r) => r === "too_many_pending").length, 4);
  assert.equal(x.ended().filter((r) => r === "timed_out").length, MAX_PENDING_PER_PERSON);
  assert.ok(c.replies.slice(-calls.length).every((r) => r.status === 503 && !r.body.includes("Only")));
  assert.deepEqual(x.stats(), { pending: MAX_PENDING_PER_PERSON, waiting: 0 });
  assert.equal(x.toolRuns, 1, "only Bob's");
  await refused(c, list(c)); // while they are still outstanding, no new one is started
  x.hold = null;
  late.resolve("orgmem_alice_1");
  await flush();
  assert.deepEqual(x.stats(), { pending: 0, waiting: 0 });
  assert.equal(x.toolRuns, 1);
  assert.deepEqual(await list(c), ["Alice Only"]);
});

test("unusable limits are refused when the app is built", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nexus-mcp-timeout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const build = (requestMembershipTimeoutMs) => () => createApp({ store: new Store(join(dir, "store.json")), resource: "http://127.0.0.1:1/mcp", issuer: ISSUER, verify: async () => ({ ok: false }), isMember: async () => null, chats: { markInterrupted() {} }, consent: { onChange() {}, membership() {} }, requestMembershipTimeoutMs });
  for (const bad of [0, -1, 99, 10001, 1.5, NaN, Infinity, "3000", null]) assert.throws(build(bad), /timeout must be/, String(bad));
  for (const good of [100, 10000, MEMBERSHIP_TIMEOUT_MS, undefined]) assert.doesNotThrow(build(good), String(good));
  assert.equal(MEMBERSHIP_TIMEOUT_MS, 3000);
});

test("every ending releases its timer and its listener", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const res = new EventEmitter();
  let answer;
  const bounded = createBoundedLookup({ lookup: () => answer(), timeoutMs: 10000, maxPerPerson: 1, maxTotal: 2 });
  const ask = (user = "u") => bounded.forRequest(res)(user, "o");
  const before = timers();
  const clean = () => { assert.equal(res.listenerCount("close"), 0); assert.equal(timers(), before); };

  answer = () => Promise.resolve("orgmem_1");
  assert.equal(await ask(), "orgmem_1"); clean();
  answer = () => Promise.reject(new Error("no"));
  await assert.rejects(ask(), /^Error: no$/); clean();
  answer = () => { throw new Error("thrown"); };
  await assert.rejects(ask(), /thrown/); clean();

  const slow = deferred();
  answer = () => slow.promise;
  const first = assert.rejects(ask("a"), /client_gone/);
  await assert.rejects(ask("a"), /too_many_pending/);
  const second = assert.rejects(ask("b"), /client_gone/);
  await assert.rejects(ask("c"), /too_many_pending/); // the total cap
  res.emit("close");
  await Promise.all([first, second]); clean();
  assert.deepEqual(bounded.stats(), { pending: 2, waiting: 0 });
  slow.resolve("orgmem_1");
  await flush();
  assert.deepEqual(bounded.stats(), { pending: 0, waiting: 0 });

  res.destroyed = true;
  await assert.rejects(ask(), /client_gone/); clean();
});
