// B-5.2 / B-5.2.1: the dry run observes, it never enforces, and it cannot hurt a request. Loopback only; tokens signed offline.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { POLICY_VERSION, decide } from "../src/egress-policy.mjs";
import { clientLabel, createDryRunObserver } from "../src/egress-dryrun.mjs";
import { sign, start, rpc, tool, allowMcp } from "./helpers.mjs";
import { demoDashboard } from "./demo.mjs";

const ID = { userId: "user_alice", orgId: "org_a", clientId: "client_test" };
const records = [];
let mode = "default"; // default | allow | throw-policy | sink-throws | sink-rejects
const sink = (r) => { if (mode === "sink-throws") throw new Error("sink exploded"); if (mode === "sink-rejects") return Promise.reject(new Error("later")); records.push(r); };
const observer = createDryRunObserver({
  sink,
  policy: () => { if (mode === "throw-policy") throw new Error("policy exploded"); return mode === "allow" ? { version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T1" } : { version: POLICY_VERSION, globalEnabled: false, orgEnabled: false, ceiling: "T0" }; },
  consentFor: (id) => (mode === "allow" ? { ...id, tier: "T1", policyVersion: POLICY_VERSION } : null),
});
let on, off, alice, bob, badFn = () => {}, bad;
const MCP_NAMES = ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"];
const NAMES = ["create_dashboard", "destination_list", "destination_open", "get_dashboard", "list_dashboards", "navigate_back", "nexus_status", "schema_get", "source_describe", "source_list", "source_query", "update_dashboard", "whoami", "workspace_create", "workspace_get", "workspace_home", "workspace_list", "workspace_update"];
before(async () => {
  on = await start(18931, { chat: { egressDryRun: observer } });
  off = await start(18932);
  bad = await start(18933, { chat: { egressDryRun: (...a) => badFn(...a) } });
  alice = sign(on.resource); bob = sign(on.resource, { user: "user_bob", org: "org_b" });
  for (const s of [on, off, bad]) allowMcp(s.consent); // the consented tools answer, so observer effects can be compared
});
after(async () => { for (const s of [on, off, bad]) { await s.close(); rmSync(s.dir, { recursive: true, force: true }); } });
const strip = (v) => v === undefined ? null : JSON.parse(JSON.stringify(v, (k, x) => (k === "id" || k === "revision" ? undefined : x)));
const post = (s, token, body) => fetch(s.resource, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
async function messages(res) {
  const text = await res.text();
  if (/^\s*[[{]/.test(text)) { const v = JSON.parse(text); return [v].flat(); }
  return [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]));
}
const call = (id, name, args = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const defer = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = async (fn) => { records.length = 0; mode = "default"; await observer.flush(); try { return await fn(); } finally { mode = "default"; } };

test("allowed and denied outcomes are both evaluated, and both are labelled not enforced", () => fresh(async () => {
  await tool(on.resource, alice, "nexus_status"); await observer.flush(); // evaluation happens at delivery time
  mode = "allow";
  await tool(on.resource, alice, "nexus_status");
  await tool(on.resource, alice, "create_dashboard", { definition: {} }); // refused by the validator: observed, creates nothing
  await observer.flush(); mode = "default";
  assert.deepEqual(records.map((r) => [r.tool, r.allow, r.reason]), [["nexus_status", false, "global_off"], ["nexus_status", true, "allowed"], ["create_dashboard", false, "never_available"]]);
  for (const r of records) assert.deepEqual([r.enforced, r.policy, r.event], [false, POLICY_VERSION, "mcp_egress_dry_run"]);
  assert.deepEqual([records[0].user, records[0].org], ["user_alice", "org_a"]);
  assert.match(records[0].client, /^c_[0-9a-f]{16}$/);
  assert.match(records[0].ts, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
}));

test("a denial does not block the operation: responses and effects match a server with no dry run", () => fresh(async () => {
  const run = async (s, t) => { const out = []; for (const [n, args] of [["whoami", {}], ["list_dashboards", {}], ["nexus_status", {}], ["destination_list", {}], ["schema_get", {}], ["source_list", {}]]) { const r = await tool(s.resource, t, n, args); out.push([n, r.status, strip(r.value), r.error]); } return out; };
  assert.deepEqual(await run(on, alice), await run(off, sign(off.resource)));
  await observer.flush();
  assert.ok(records.length >= 6 && records.every((r) => r.allow === false));
  const stored = readFileSync(on.store.path, "utf8");
  const made = await tool(on.resource, alice, "create_dashboard", { definition: demoDashboard() });
  assert.ok(made.error); assert.equal(readFileSync(on.store.path, "utf8"), stored); // gone over MCP, with or without the dry run


}));

test("the observer changes nothing about the tool list or OAuth behaviour", async () => {
  const names = async (s, t) => (await rpc(s.resource, t, "tools/list")).body.result.tools.map((x) => x.name).sort();
  assert.deepEqual(await names(on, alice), MCP_NAMES);
  assert.deepEqual(await names(bad, sign(bad.resource)), MCP_NAMES);
  const ro = (s) => rpc(s.resource, sign(s.resource, { scope: "user:org:read" }), "tools/call", { name: "destination_list", arguments: {} });
  const [r, r0] = [await ro(on), await ro(off)];
  assert.equal(r.status, 403); assert.equal(r.status, r0.status); assert.notEqual(r.headers.get("www-authenticate"), null);
  assert.equal((await rpc(on.resource, null, "tools/list")).status, 401);
  assert.equal((await rpc(on.resource, sign(on.resource, { org: undefined }), "tools/list")).status, (await rpc(off.resource, sign(off.resource, { org: undefined }), "tools/list")).status);
  assert.ok((await tool(on.resource, bob, "get_dashboard", { dashboardId: "d_none" })).error);
});

test("missing or invalid identity is handled safely and records only nulls", async () => {
  const seen = []; const o = createDryRunObserver({ sink: (r) => seen.push(r) });
  for (const actor of [undefined, null, {}, { userId: 5, orgId: [], clientId: "has space" }, { userId: "a|b", orgId: "o".repeat(500), clientId: "x".repeat(600) }]) assert.equal(o(actor, "nexus_status"), undefined);
  await o.flush();
  assert.equal(seen.length, 5);
  for (const r of seen) assert.deepEqual([r.allow, r.reason, r.user, r.org, r.client], [false, "invalid_identity", null, null, null]);
  const raw = JSON.stringify(seen); assert.ok(!raw.includes("has space") && !raw.includes("a|b") && !raw.includes("ooooo"));
});

test("policy, consent, sink and promise failures are contained and counted; later records still flow", () => fresh(async () => {
  mode = "throw-policy";
  const s1 = await tool(on.resource, alice, "nexus_status");
  assert.equal(s1.status, 200); assert.ok(s1.value);
  await observer.flush();
  assert.deepEqual([records.at(-1).allow, records.at(-1).reason], [false, "dry_run_error"]);
  const before = observer.stats();
  mode = "sink-throws"; const s2 = await tool(on.resource, alice, "nexus_status"); assert.ok(s2.value); await observer.flush();
  mode = "sink-rejects"; await tool(on.resource, alice, "nexus_status"); await observer.flush();
  mode = "default"; await tool(on.resource, alice, "nexus_status"); await observer.flush();
  const after = observer.stats();
  assert.equal(after.failed - before.failed, 2);
  assert.equal(records.at(-1).tool, "nexus_status"); // delivery carries on after failures
  assert.ok((await tool(on.resource, alice, "create_dashboard", { definition: demoDashboard() })).error);
}));

test("call site: a throwing, rejecting, mutating or non-function observer option never changes a response or aborts the process", async () => {
  const same = async () => { const a = []; for (const [n, args] of [["whoami", {}], ["nexus_status", {}], ["list_dashboards", {}], ["get_dashboard", { dashboardId: "d_none" }]]) { const r = await tool(bad.resource, sign(bad.resource), n, args); a.push([r.status, strip(r.value), r.error]); } return a; };
  const want = await (async () => { const a = []; for (const [n, args] of [["whoami", {}], ["nexus_status", {}], ["list_dashboards", {}], ["get_dashboard", { dashboardId: "d_none" }]]) { const r = await tool(off.resource, sign(off.resource), n, args); a.push([r.status, strip(r.value), r.error]); } return a; })();
  for (const fn of [() => { throw new Error("observer exploded"); }, async () => { throw new Error("async observer exploded"); }, () => Promise.reject(new Error("rejects")),
    (who) => { who.userId = "user_mallory"; who.orgId = "org_evil"; return undefined; }, () => ({ then() { throw new Error("hostile thenable"); } })]) {
    badFn = fn;
    assert.deepEqual(await same(), want);
  }
  badFn = () => { throw new Error("observer exploded"); }; // a removed write tool stays removed
  assert.ok((await tool(bad.resource, sign(bad.resource), "create_dashboard", { definition: demoDashboard() })).error);
  await tick(30); // an unhandled rejection would fail the run
  // The observer was given a copy: the actor is unchanged, so authorization still saw the real user.
  badFn = () => {}; assert.ok((await tool(bad.resource, sign(bad.resource), "destination_list")).value);
  for (const [i, opt] of ["yes", 5, {}, [], true, null].entries()) {
    const s = await start(18940 + i, { chat: { egressDryRun: opt } });
    try { allowMcp(s.consent); assert.ok((await tool(s.resource, sign(s.resource), "nexus_status")).value); assert.equal((await rpc(s.resource, sign(s.resource), "tools/list")).body.result.tools.length, MCP_NAMES.length); }
    finally { await s.close(); rmSync(s.dir, { recursive: true, force: true }); }
  }
});

test("delivery is asynchronous: a slow or pending sink cannot hold up a request", async () => {
  const gate = defer(); let calls = 0;
  const o = createDryRunObserver({ sink: () => { calls++; return gate.promise; } });
  o(ID, "nexus_status");
  assert.equal(calls, 0); // not called inside the observing call
  const s = await start(18935, { chat: { egressDryRun: o } });
  try {
    allowMcp(s.consent);
    const r = await tool(s.resource, sign(s.resource), "nexus_status"); // the sink is still pending while the answer arrives
    assert.equal(r.status, 200); assert.ok(r.value);
    assert.equal(o.stats().delivered, 0);
    gate.resolve(); await o.flush();
    assert.ok(o.stats().delivered >= 1);
  } finally { await s.close(); rmSync(s.dir, { recursive: true, force: true }); }
});

test("a never-resolving sink: queue and outstanding sink calls stay bounded, then it recovers", async () => {
  const pending = []; let calls = 0;
  const o = createDryRunObserver({ sink: () => { calls++; const d = defer(); pending.push(d); return d.promise; }, maxQueue: 5, deliverTimeoutMs: 15, maxAbandoned: 3 });
  for (let i = 0; i < 50; i++) { o(ID, "nexus_status"); if (i % 10 === 9) await tick(30); }
  await tick(120); await o.flush();
  let st = o.stats();
  assert.equal(calls, 3); assert.equal(st.abandoned, 3); assert.equal(st.suspended, true);
  assert.ok(st.queued <= 5);
  assert.equal(st.timedOut + st.dropped + st.queued + st.delivered + st.failed, 50); // every observation is accounted for
  assert.ok(st.dropped >= 40);
  o(ID, "nexus_status"); assert.equal(o.stats().dropped, st.dropped + 1); // still suspended: shed, not queued
  for (const d of pending) d.resolve(); await tick(10);
  st = o.stats(); assert.equal(st.abandoned, 0); assert.equal(st.suspended, false);
  const sunk = []; // after recovery a new record is delivered again
  o(ID, "whoami"); await tick(3); assert.equal(calls, 4); pending.at(-1).resolve(); await o.flush(); assert.ok(o.stats().delivered >= 1);
});

test("queue overflow drops the newest records and counts them", async () => {
  const seen = [];
  const o = createDryRunObserver({ sink: (r) => { seen.push(r.tool); }, maxQueue: 3 });
  for (const t of ["nexus_status", "whoami", "schema_get", "source_list", "list_dashboards", "get_dashboard", "workspace_list"]) o(ID, t);
  assert.deepEqual([o.stats().queued, o.stats().dropped], [3, 4]);
  await o.flush();
  assert.deepEqual(seen, ["nexus_status", "whoami", "schema_get"]);
  assert.deepEqual([o.stats().delivered, o.stats().dropped, o.stats().queued], [3, 4, 0]);
  assert.deepEqual(Object.keys(o.stats()).sort(), ["abandoned", "delivered", "dropped", "failed", "maxQueue", "queued", "suspended", "timedOut"]);
});

test("batches: attempted calls are recorded in order; refused or SDK-rejected bodies record nothing", () => fresh(async () => {
  const ok = [call(1, "nexus_status"), call(2, "whoami"), { jsonrpc: "2.0", id: 3, method: "tools/list" }, call(4, "create_dashboard", { definition: {} })];
  const res = await post(on, alice, ok); const got = await messages(res); await observer.flush();
  const res0 = await post(off, sign(off.resource), ok); const got0 = await messages(res0);
  assert.equal(res.status, res0.status); assert.deepEqual(got.map((m) => m.id).sort(), got0.map((m) => m.id).sort()); assert.equal(got.length, 4);
  assert.deepEqual(records.map((r) => r.tool), ["nexus_status", "whoami", "create_dashboard"]); // tools/list is not a tool call
  // One call lacking the scope: Nexus refuses the whole request at HTTP level, nothing runs, nothing is recorded.
  records.length = 0;
  const ro = sign(on.resource, { scope: "user:org:read" }); // lacks the read scope the offered tools need
  const refused = await post(on, ro, [call(1, "nexus_status"), call(2, "create_dashboard", { definition: {} }), call(3, "whoami")]); await observer.flush();
  assert.equal(refused.status, 403); assert.equal(records.length, 0); await refused.text();
  // Nested arrays and oversize batches are rejected by the SDK as a whole: same status as without the observer, no records.
  for (const body of [[[call(1, "nexus_status")]], Array.from({ length: 101 }, (_, i) => call(i + 1, "nexus_status"))]) {
    const [a, b] = [await post(on, alice, body), await post(off, sign(off.resource), body)]; await a.text(); await b.text(); await observer.flush();
    assert.equal(a.status, b.status); assert.ok(a.status >= 400); assert.equal(records.length, 0);
  }
  // One bad observation does not stop the others in the same batch.
  badFn = (() => { let n = 0; return () => { if (n++ === 0) throw new Error("first one fails"); }; })();
  const mixed = await post(bad, sign(bad.resource), [call(1, "nexus_status"), call(2, "destination_list")]); const m = await messages(mixed);
  assert.equal(m.length, 2); assert.ok(m.every((x) => x.result && !x.error)); badFn = () => {};
}));

test("client ids: only a short hash is recorded, never the raw id, query string or fragment", async () => {
  const nasty = "https://client.example/meta.json?token=SECRETQ&u=1#fragmentX";
  const long = "https://client.example/" + "p".repeat(480);
  const seen = []; const o = createDryRunObserver({ sink: (r) => seen.push(r) });
  for (const clientId of [nasty, long, nasty, "client_b", "x".repeat(513), "has space", undefined]) o({ ...ID, clientId }, "nexus_status");
  await o.flush();
  const raw = JSON.stringify(seen);
  for (const bad of ["SECRETQ", "fragmentX", "token=", "client.example", "ppppp", "client_b"]) assert.ok(!raw.includes(bad), bad);
  assert.match(seen[0].client, /^c_[0-9a-f]{16}$/);
  assert.equal(seen[0].client, seen[2].client); // deterministic: the same client stays recognisable
  assert.notEqual(seen[0].client, seen[1].client); assert.notEqual(seen[0].client, seen[3].client);
  assert.deepEqual(seen.slice(4).map((r) => r.client), [null, null, null]);
  assert.equal(clientLabel(nasty), seen[0].client);
  // The same through the real path: a token whose client_id is such a URL.
  records.length = 0; await observer.flush();
  await tool(on.resource, sign(on.resource, { claims: { client_id: nasty } }), "nexus_status"); await observer.flush();
  assert.match(records.at(-1).client, /^c_[0-9a-f]{16}$/); assert.ok(!JSON.stringify(records).includes("SECRETQ"));
});

test("arguments, results, credentials and token-like values never appear in a record", () => fresh(async () => {
  mode = "allow";
  const secret = "SECRET-ARG-VALUE-12345";
  const forged = { userId: "user_mallory", orgId: "org_evil", clientId: "client_evil", consent: { tier: "T4" }, token: "sk-ant-api03-FAKEKEY", cookie: "session=abc", note: secret };
  await tool(on.resource, alice, "destination_list", forged);
  await tool(on.resource, alice, "get_dashboard", { dashboardId: secret });
  await tool(on.resource, alice, "source_query", { sourceId: "sales", select: ["region"], filter: [{ field: "region", op: "eq", value: secret }] });
  await tool(on.resource, alice, "create_dashboard", { definition: { ...demoDashboard(), title: secret } });
  await rpc(on.resource, alice, "tools/call", { name: secret, arguments: { x: secret } });
  await observer.flush(); mode = "default";
  const raw = JSON.stringify(records);
  assert.ok(records.length >= 5);
  for (const bad of [secret, "mallory", "org_evil", "client_evil", "FAKEKEY", "session=abc", "sk-ant", alice, "eyJ", "Bearer", "North", "definition", "client_test"]) assert.ok(!raw.includes(bad), bad);
  assert.ok(records.every((r) => Object.keys(r).sort().join() === "allow,client,enforced,event,observedTier,org,policy,reason,tool,ts,user"));
  assert.ok(records.every((r) => r.user === "user_alice" && r.org === "org_a"));
  assert.equal(records.at(-1).tool, null); // an unknown tool name from the client is not stored
}));

test("a record is not consent or authorization, and ordinary logs and the running server know nothing of it", () => fresh(async () => {
  mode = "allow"; await tool(on.resource, alice, "nexus_status"); await observer.flush(); mode = "default";
  const earlier = { ...records[0] };
  const policy = { version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T1" };
  assert.equal(decide({ identity: ID, tool: "nexus_status", policy, consent: earlier }).allow, false);
  assert.equal(decide({ identity: ID, tool: "nexus_status", policy, consent: { ...earlier, ...ID, tier: "T1", policyVersion: POLICY_VERSION } }).allow, true); // only a real consent shape passes
  assert.doesNotMatch(readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8"), /egress/i); // server.mjs is not runnable offline: wiring is checked in its text
  assert.ok(!on.logs.join("\n").includes("mcp_egress_dry_run"));
}));

test("observing and delivering makes no network call and installs no process handler", async () => {
  const events = ["uncaughtException", "unhandledRejection", "exit", "beforeExit", "SIGINT", "SIGTERM"];
  const listeners = () => events.map((e) => process.listenerCount(e));
  const realFetch = globalThis.fetch; let fetched = 0; const before = listeners(); const seen = [];
  globalThis.fetch = () => { fetched++; throw new Error("no network"); };
  try {
    const o = createDryRunObserver({ sink: (r) => { seen.push(r); } });
    o(ID, "nexus_status"); o(ID, "whoami"); await o.flush();
    assert.equal(seen.length, 2); assert.equal(fetched, 0); assert.deepEqual(listeners(), before);
  } finally { globalThis.fetch = realFetch; }
});

// ---------------------------------------------------------------- B-5.2.2

const accounted = (o, n) => { const s = o.stats(); assert.equal(s.delivered + s.failed + s.timedOut + s.dropped + s.queued, n, JSON.stringify(s)); assert.ok(s.abandoned >= 0 && s.queued <= s.maxQueue); return s; };
const thenable = (run) => ({ then(ok, bad) { run(ok, bad); } });

test("F2: hostile thenables settling twice, or settling and then throwing, are accounted exactly once", async () => {
  const o = createDryRunObserver({ sink: () => thenable((ok, bad) => { ok(); ok(); bad(new Error("x")); throw new Error("then threw after settling"); }) });
  for (let i = 0; i < 5; i++) o(ID, "nexus_status");
  await o.flush();
  let s = accounted(o, 5); assert.deepEqual([s.delivered, s.failed, s.timedOut, s.abandoned], [5, 0, 0, 0]);
  // A thenable that rejects then resolves counts as failed once.
  const r = createDryRunObserver({ sink: () => thenable((ok, bad) => { bad(new Error("a")); ok(); }) });
  r(ID, "whoami"); await r.flush(); s = accounted(r, 1); assert.deepEqual([s.delivered, s.failed], [0, 1]);
  // A thenable whose then() throws without settling is a failure, not a leak.
  const t = createDryRunObserver({ sink: () => thenable(() => { throw new Error("boom"); }) });
  t(ID, "whoami"); await t.flush(); s = accounted(t, 1); assert.deepEqual([s.failed, s.abandoned], [1, 0]);
  // Late double settlement of ABANDONED deliveries gives each slot back once, never twice.
  const late = []; let n = 0;
  const a = createDryRunObserver({ sink: () => { n++; return thenable((ok) => { late.push(ok); }); }, deliverTimeoutMs: 15, maxAbandoned: 5 });
  a(ID, "whoami"); a(ID, "whoami"); await tick(80); await a.flush();
  s = accounted(a, 2); assert.deepEqual([s.timedOut, s.abandoned], [2, 2]);
  late[0](); late[0](); late[0](); // the first settles three times
  s = a.stats(); assert.equal(s.abandoned, 1, "one slot given back, not three");
  late[1](); s = a.stats(); assert.equal(s.abandoned, 0);
  late[1](); assert.equal(a.stats().abandoned, 0);
});

test("F4: the delivery timeout is capped, so an oversized value cannot make every delivery time out at once", async () => {
  for (const big of [1e12, 2 ** 31, 2 ** 31 + 1, 3.6e6, Infinity, NaN, -5, 0, "9", undefined]) {
    const d = defer(); let calls = 0;
    const o = createDryRunObserver({ sink: () => { calls++; return d.promise; }, deliverTimeoutMs: big });
    o(ID, "nexus_status"); await tick(60);
    const s = o.stats(); assert.equal(calls, 1, String(big)); assert.deepEqual([s.timedOut, s.abandoned], [0, 0], String(big)); // an overflowing timer would have fired by now
    d.resolve(); await o.flush(); accounted(o, 1);
  }
});

test("F5: a queued record is still delivered when nothing else keeps the process alive", () => {
  const mod = new URL("../src/egress-dryrun.mjs", import.meta.url).href;
  const code = `import { createDryRunObserver } from ${JSON.stringify(mod)};
const o = createDryRunObserver({ sink: (r) => { process.stdout.write(r.tool + ";"); } });
const id = { userId: "u", orgId: "o", clientId: "c" }; o(id, "nexus_status"); o(id, "whoami");`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "nexus_status;whoami;");
});

test("F1/F7: no resolver runs on the request path, and nothing is evaluated for a record that is dropped", async () => {
  let policyCalls = 0, consentCalls = 0;
  const o = createDryRunObserver({ sink: () => {}, policy: () => { policyCalls++; return { version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T1" }; }, consentFor: (i) => { consentCalls++; return { ...i, tier: "T1", policyVersion: POLICY_VERSION }; }, maxQueue: 2 });
  for (let i = 0; i < 6; i++) o(ID, "nexus_status");
  assert.deepEqual([policyCalls, consentCalls], [0, 0]); // synchronous part ran no resolver
  assert.deepEqual([o.stats().queued, o.stats().dropped], [2, 4]);
  await o.flush();
  assert.deepEqual([policyCalls, consentCalls], [2, 2]); // only the two queued records were ever evaluated
  accounted(o, 6);
  // A resolver that stalls the loop cannot delay the observing call itself: the call returns before any resolver ran.
  const slow = createDryRunObserver({ sink: () => {}, policy: () => { const end = Date.now() + 80; while (Date.now() < end); return { version: POLICY_VERSION, globalEnabled: false, orgEnabled: false, ceiling: "T0" }; } });
  const t0 = Date.now(); slow(ID, "nexus_status"); assert.ok(Date.now() - t0 < 40); await slow.flush();
});

test("a throwing consent resolver is a recorded dry-run failure, never an allow, and later records still flow", async () => {
  const seen = [];
  const o = createDryRunObserver({ sink: (r) => seen.push(r), policy: () => ({ version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T1" }), consentFor: () => { throw new Error("consent store down"); } });
  o(ID, "nexus_status"); o(ID, "whoami"); await o.flush();
  assert.deepEqual(seen.map((r) => [r.allow, r.reason]), [[false, "dry_run_error"], [false, "dry_run_error"]]);
  accounted(o, 2);
  const s = await start(18950, { chat: { egressDryRun: o } });
  try { assert.equal((await tool(s.resource, sign(s.resource), "nexus_status")).status, 200); } finally { await s.close(); rmSync(s.dir, { recursive: true, force: true }); }
  await o.flush(); accounted(o, 3);
});

test("concurrent requests reaching queue capacity: every request answers, memory stays bounded, every observation is accounted for", async () => {
  const d = []; let calls = 0;
  const o = createDryRunObserver({ sink: () => { calls++; const x = defer(); d.push(x); return x.promise; }, maxQueue: 4, maxAbandoned: 2, deliverTimeoutMs: 20 });
  const s = await start(18951, { chat: { egressDryRun: o } });
  const base = await start(18952);
  try {
    const t = sign(s.resource), t0 = sign(base.resource);
    const N = 40;
    const [a, b] = [await Promise.all(Array.from({ length: N }, () => tool(s.resource, t, "nexus_status"))), await Promise.all(Array.from({ length: N }, () => tool(base.resource, t0, "nexus_status")))];
    assert.ok(a.every((r, i) => r.status === 200 && JSON.stringify(r.value) === JSON.stringify(b[i].value)));
    assert.ok(o.stats().queued <= 4);
    await tick(120); await o.flush();
    const st = accounted(o, N);
    assert.ok(calls <= 2 && st.abandoned <= 2 && st.suspended === (st.abandoned >= 2), JSON.stringify(st));
    assert.ok(st.dropped >= N - 4 - 2, JSON.stringify(st));
    for (const x of d) x.resolve(); await tick(10); assert.equal(o.stats().abandoned, 0);
  } finally { for (const x of [s, base]) { await x.close(); rmSync(x.dir, { recursive: true, force: true }); } }
});

test("batches: exactly 100 messages are accepted and recorded, 101 are refused by the SDK and record nothing", () => fresh(async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => call(i + 1, "nexus_status"));
  const was = observer.stats();
  const res = await post(on, alice, hundred); const got = await messages(res); await observer.flush();
  const res0 = await post(off, sign(off.resource), hundred); const got0 = await messages(res0);
  assert.equal(res.status, 200); assert.equal(res.status, res0.status); assert.equal(got.length, 100); assert.equal(got0.length, 100);
  assert.equal(records.length, 100); assert.ok(records.every((r) => r.tool === "nexus_status"));
  const now = observer.stats(); // exactly the 100 messages sent here, all delivered, none dropped, failed or abandoned
  assert.deepEqual([now.delivered - was.delivered, now.dropped - was.dropped, now.failed - was.failed, now.timedOut - was.timedOut, now.queued], [100, 0, 0, 0, 0]);
  records.length = 0;
  const over = await post(on, alice, [...hundred, call(101, "nexus_status")]); await over.text(); await observer.flush();
  assert.equal(over.status, 400); assert.equal(records.length, 0);
}));

test("F3: malformed and notification-style tools/call are neither recorded nor changed: same SDK outcome as with no observer", () => fresh(async () => {
  const count = (s) => s.store.list().length;
  const def = demoDashboard();
  const cases = [
    { method: "tools/call", params: { name: "create_dashboard", arguments: { definition: def } } }, // no jsonrpc, no id
    { jsonrpc: "2.0", method: "tools/call", params: { name: "create_dashboard", arguments: { definition: def } } }, // notification: no id
    { jsonrpc: "1.0", id: 1, method: "tools/call", params: { name: "create_dashboard", arguments: { definition: def } } },
    { jsonrpc: "2.0", id: null, method: "tools/call", params: { name: "create_dashboard", arguments: { definition: def } } },
    { jsonrpc: "2.0", id: { a: 1 }, method: "tools/call", params: { name: "create_dashboard", arguments: { definition: def } } },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: "not-an-object" },
    { jsonrpc: "2.0", id: 1, method: "tools/call" },
  ];
  for (const body of cases) {
    const [b1, b0] = [count(on), count(off)];
    const [r1, r0] = [await post(on, alice, body), await post(off, sign(off.resource), body)];
    const [t1, t0] = [await r1.text(), await r0.text()]; await observer.flush();
    assert.equal(r1.status, r0.status, JSON.stringify(body).slice(0, 80));
    const same = (s) => s.replace(/d_[0-9a-f-]+/g, "d_X");
    assert.equal(same(t1), same(t0), "the response body is the one the server gives without the observer");
    assert.equal(count(on) - b1, count(off) - b0, "same effect on stored dashboards with and without the observer");
    assert.equal(records.filter((r) => r.tool === "create_dashboard").length, 0, "not a request: not recorded");
  }
  // The two request-shaped cases with unusable params WERE handed to the handler (which answers with an error): recorded with tool null.
  assert.deepEqual(records.map((r) => r.tool), [null, null]); records.length = 0;
  // Mixed batch: a valid request next to a notification: only the request is recorded.
  const mixed = await post(on, alice, [call(1, "nexus_status"), { jsonrpc: "2.0", method: "tools/call", params: { name: "whoami", arguments: {} } }]); await mixed.text(); await observer.flush();
  assert.deepEqual(records.map((r) => r.tool), ["nexus_status"]);
}));

test("L1: ordinary logs never hold a raw client id or an arbitrary tool name", async () => {
  const nasty = "https://client.example/meta.json?token=SECRETQ&u=1#fragmentX";
  const weird = "tool-with-SECRET-TOKEN-fragment-abcdefghijklmnopqrstuvwxyz-0123456789";
  const before = on.logs.length;
  const t = sign(on.resource, { claims: { client_id: nasty } });
  await tool(on.resource, t, "nexus_status");
  await tool(on.resource, t, weird, { token: "sk-ant-FAKEKEY" });
  await post(on, t, [call(1, "whoami"), call(2, "nexus_status")]).then((r) => r.text());
  await tool(on.resource, alice, "list_dashboards");
  const mine = on.logs.slice(before).filter((l) => l.startsWith('["tool"'));
  assert.equal(mine.length, 5);
  const all = on.logs.slice(before).join("\n");
  for (const bad of ["SECRETQ", "fragmentX", "client.example", "token=", "SECRET-TOKEN", "abcdefghijklmnop", "FAKEKEY", "client_test", t, "eyJ"]) assert.ok(!all.includes(bad), bad);
  const parsed = mine.map((l) => JSON.parse(l)[1]);
  assert.deepEqual(parsed.map((p) => p.tool), ["nexus_status", "unknown", "whoami", "nexus_status", "list_dashboards"]);
  assert.ok(parsed.every((p) => /^c_[0-9a-f]{16}$/.test(p.client) && p.user === "user_alice" && p.org === "org_a"));
  assert.equal(parsed[0].client, clientLabel(nasty)); assert.equal(parsed[4].client, clientLabel("client_test"));
  assert.deepEqual(Object.keys(parsed[0]).sort(), ["client", "org", "tool", "user"]);
  // The same label is used by the dry-run record, so the two can be correlated without the raw id.
  records.length = 0; await observer.flush(); await tool(on.resource, t, "nexus_status"); await observer.flush();
  assert.equal(records.at(-1).client, parsed[0].client);
});

test("F6: unusual bodies and a throwing observer never make the helper fail a request", async () => {
  // A body the SDK would choke on, and odd actors, cannot make the helper throw into the request.
  const weird = await start(18953, { chat: { egressDryRun: () => { throw new Error("x"); } } });
  try { for (const b of [null, [], {}, [null], [1, 2], "str", 5]) { const r = await post(weird, sign(weird.resource), b); await r.text(); assert.ok(r.status >= 200 && r.status < 500); } }
  finally { await weird.close(); rmSync(weird.dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- B-5.2.3

const hostile = {
  "a throwing then getter": () => Object.defineProperty({}, "then", { get() { throw new Error("hostile getter"); } }),
  "a Proxy that throws on access": () => new Proxy({}, { get() { throw new Error("hostile proxy"); } }),
  "a revoked Proxy": () => { const p = Proxy.revocable({}, {}); p.revoke(); return p.proxy; },
};

test("F-A: a sink result whose then cannot be read is a failed delivery, and delivery carries on", async () => {
  for (const [name, make] of Object.entries(hostile)) {
    const seen = []; let n = 0;
    const o = createDryRunObserver({ sink: (r) => { if (n++ === 0) return make(); seen.push(r.tool); }, maxQueue: 5 });
    o(ID, "nexus_status"); o(ID, "whoami"); // the second is queued behind the hostile one
    await o.flush(); // never resolves, or the run fails on an uncaught exception, if the pump stays busy
    o(ID, "schema_get"); await o.flush();
    assert.deepEqual(seen, ["whoami", "schema_get"], name);
    const s = accounted(o, 3); assert.deepEqual([s.failed, s.delivered, s.timedOut, s.abandoned], [1, 2, 0, 0], name);
  }
});

test("F-A: then is read once, and hostile results do not disturb abandoned deliveries", async () => {
  let reads = 0;
  const o = createDryRunObserver({ sink: () => Object.defineProperty({}, "then", { get() { if (reads++) throw new Error("second read"); return (ok) => ok(); } }) });
  o(ID, "whoami"); await o.flush(); assert.equal(reads, 1); assert.equal(accounted(o, 1).delivered, 1);
  const late = []; let n = 0;
  const a = createDryRunObserver({ sink: () => (n++ === 0 ? { then: (ok) => { late.push(ok); } } : hostile["a throwing then getter"]()), deliverTimeoutMs: 15, maxAbandoned: 3 });
  a(ID, "whoami"); a(ID, "whoami"); await tick(60); await a.flush();
  let s = accounted(a, 2); assert.deepEqual([s.timedOut, s.failed, s.abandoned], [1, 1, 1]);
  late[0](); assert.equal(a.stats().abandoned, 0);
});

test("a batch with a schema-invalid sibling: the SDK refuses the whole body, nothing runs, the valid-looking call is still recorded", () => fresh(async () => {
  const body = [call(1, "create_dashboard", { definition: demoDashboard() }), { jsonrpc: "2.0", id: 2 }];
  const [b1, b0] = [on.store.list().length, off.store.list().length];
  const [r1, r0] = [await post(on, alice, body), await post(off, sign(off.resource), body)];
  const [t1, t0] = [await r1.text(), await r0.text()]; await observer.flush();
  assert.equal(r0.status, 400); assert.equal(r1.status, 400); assert.equal(t1, t0);
  assert.equal(on.store.list().length - b1, 0); assert.equal(off.store.list().length - b0, 0);
  assert.deepEqual(records.map((r) => r.tool), ["create_dashboard"]); // documented limitation: "attempted" is not "executed"
}));

test("F-B: admin.mjs label prints exactly clientLabel(id), echoes nothing on bad input and touches no stored data", () => {
  const script = fileURLToPath(new URL("../src/admin.mjs", import.meta.url));
  const data = fileURLToPath(new URL("../data/store.json", import.meta.url));
  const stamp = () => (existsSync(data) ? [statSync(data).mtimeMs, statSync(data).size] : null);
  const run = (...args) => spawnSync(process.execPath, [script, "label", ...args], { encoding: "utf8", timeout: 20000 });
  const was = stamp();
  for (const id of ["client_test", "unknown", "https://client.example/meta.json?token=SECRETQ&u=1#fragmentX", "x".repeat(512)]) {
    const r = run(id);
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), clientLabel(id)); assert.equal(r.stderr, "");
  }
  for (const args of [[], ["has space SECRETQ"], ["y".repeat(513)], ["client_a", "extra"]]) {
    const r = run(...args);
    assert.equal(r.status, 2); assert.equal(r.stdout, ""); assert.ok(!r.stderr.includes("SECRETQ") && !r.stderr.includes("yyyy") && !r.stderr.includes("client_a"), r.stderr);
  }
  assert.deepEqual(stamp(), was);
});
