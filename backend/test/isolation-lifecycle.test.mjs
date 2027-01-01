// Revocation during a session, view links, open requests and streams, and concurrent tenants.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { rpc } from "./helpers.mjs";
import { A, B, TENANTS, mentions, tenants } from "./tenants.mjs";

let s;
before(async () => { s = await tenants(19104, { chat: { streamBeatMs: 100 } }); });
after(() => s.close());
const A_KEY = `${A.user}|${A.org}`;
const rejoin = () => { s.members.add(A_KEY); s.store.setRevoked(A.user, "nexus-web", false); };
// Every test starts with A a connected editor member, even if the one before it failed half way.
beforeEach(() => { rejoin(); s.store.setRole(A.user, A.org, "editor"); });
let n = 0;
const viewLink = async () => {
  n += 1;
  const made = (await s.api(A, "POST", "/api/destinations", { name: `view ${n}`, url: `https://view${n}.example.com` })).json;
  return (await s.api(A, "POST", `/api/destinations/${made.id}/view`, {})).json.src;
};
const open = async (path) => (await fetch(new URL(path, s.resource))).status;

test("a view link works once, and not after membership removal or disconnect", async () => {
  const ok = await viewLink();
  assert.equal(await open(ok), 200);
  assert.equal(await open(ok), 404, "single use");
  const removed = await viewLink();
  s.members.delete(A_KEY);
  assert.equal(await open(removed), 404);
  rejoin();
  const disconnected = await viewLink();
  s.store.setRevoked(A.user, "nexus-web", true);
  assert.equal(await open(disconnected), 404);
  rejoin();
  const reconnected = await viewLink();
  s.store.setRevoked(A.user, "nexus-web", true);
  s.store.setRevoked(A.user, "nexus-web", false);
  assert.equal(await open(reconnected), 404, "a link from before a disconnect stays dead after reconnect");
});

test("a write already in progress does not complete after membership removal or disconnect", async () => {
  const chat = (await s.api(A, "POST", "/api/conversations", {})).json;
  for (const [label, revoke] of [["removed", () => s.members.delete(A_KEY)], ["disconnected", () => s.store.setRevoked(A.user, "nexus-web", true)]]) {
    for (const [method, path, body] of [["POST", "/api/destinations", { name: `${label} late`, url: `https://${label}.example.com` }], ["POST", "/api/groups", { name: `${label} late` }],
      ["POST", `/api/conversations/${chat.id}/messages`, { text: `${label} late message` }], ["POST", "/api/conversations", { title: `${label} late` }]]) {
      const before = s.store.read();
      const r = await s.slowWrite(A, method, path, body, revoke);
      assert.equal(r.status, 403, `${label}: ${method} ${path}`);
      const now = s.store.read();
      assert.equal(JSON.stringify([now.destinations, now.groups]), JSON.stringify([before.destinations, before.groups]));
      rejoin();
      assert.ok(!(await s.api(A, "GET", "/api/conversations")).text.includes(`${label} late`));
      assert.ok(!(await s.api(A, "GET", `/api/conversations/${chat.id}`)).text.includes(`${label} late`));
    }
  }
});

test("a role reduced while a write is in progress is applied to that write", async () => {
  const r = await s.slowWrite(A, "POST", "/api/groups", { name: "late viewer" }, () => s.store.setRole(A.user, A.org, "viewer"));
  s.store.setRole(A.user, A.org, "editor");
  assert.equal(r.status, 403);
});

test("an open conversation stream is closed at the next recheck after membership removal; B's stays open", async () => {
  const follow = async (t) => {
    const chat = (await s.api(t, "POST", "/api/conversations", {})).json;
    const stop = new AbortController();
    const res = await fetch(new URL(`/api/conversations/${chat.id}/events`, s.resource), { headers: { authorization: `Bearer ${s.browser(t)}` }, signal: stop.signal });
    const out = { text: "", done: false, stop };
    out.finished = (async () => { try { for await (const c of res.body) out.text += Buffer.from(c); } catch { /* aborted */ } out.done = true; })();
    return out;
  };
  const a = await follow(A), b = await follow(B);
  s.members.delete(A_KEY);
  const from = Date.now();
  await a.finished;
  assert.ok(Date.now() - from < 3000);
  assert.match(a.text, /not_authorized/);
  assert.ok(!mentions(a.text, B));
  assert.equal(b.done, false);
  b.stop.abort();
  rejoin();
});

test("concurrent tenants: hundreds of interleaved API and MCP requests never cross", async () => {
  const jobs = [];
  for (let i = 0; i < 60; i++) {
    for (const t of TENANTS) {
      jobs.push([t, s.api(t, "GET", ["/api/dashboards", "/api/workspaces", `/api/dashboards/${t.dash[0]}`, `/api/workspaces/${t.ws}`][i % 4])]);
      if (i % 3 === 0) jobs.push([t, rpc(s.resource, s.oauth(t), "tools/list").then((r) => ({ status: r.status, text: JSON.stringify(r.body) }))]);
    }
  }
  for (const [t, job] of jobs) {
    const r = await job;
    assert.equal(r.status, 200);
    for (const other of TENANTS.filter((x) => x !== t)) assert.ok(!mentions(r.text, other), `${t.user} saw ${other.marker}`);
  }
});

// Up to 20 requests in flight at once, interleaved: A's reads, B's writes and everyone's reads of one record. (An unbounded burst of ~70 brand-new connections
// made the loaded Windows loopback refuse some sockets at random: "fetch failed" from the client pool, never behavior under test.)
const inFlight = async (thunks, limit = 20) => {
  const out = new Array(thunks.length); let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => { while (next < thunks.length) { const i = next++; out[i] = await thunks[i](); } }));
  return out;
};
test("concurrent writes by B while A reads, and many principals asking for one record", async () => {
  const kinds = [];
  const writes = Array.from({ length: 15 }, (_, i) => () => s.api(B, "POST", "/api/groups", { name: `B_PRIVATE_DATA ${i}` }));
  const reads = Array.from({ length: 15 }, () => () => s.api(A, "GET", "/api/groups"));
  const same = TENANTS.flatMap((t) => Array.from({ length: 10 }, () => async () => [t, await s.api(t, "GET", `/api/dashboards/${A.dash[0]}`)]));
  const all = []; for (let i = 0; i < Math.max(writes.length, reads.length, same.length); i++) for (const [k, list] of [["w", writes], ["r", reads], ["s", same]]) if (list[i]) { all.push(list[i]); kinds.push(k); }
  const results = await inFlight(all);
  results.forEach((r, i) => {
    if (kinds[i] === "r") assert.ok(!mentions(r.text, B));
    else if (kinds[i] === "w") assert.equal(r.status, 201);
  });
  for (const [t, r] of results.filter((_, i) => kinds[i] === "s")) assert.equal(r.status, t === A ? 200 : 404);
  assert.equal(s.store.groups().filter((g) => g.ownerId === B.user && g.orgId === B.org).length, 15);
});

test("membership removed between two bursts: later requests are refused and B is unaffected", async () => {
  for (const r of await Promise.all(Array.from({ length: 20 }, () => s.api(A, "GET", "/api/dashboards")))) assert.equal(r.status, 200);
  s.members.delete(A_KEY);
  const [a, b] = await Promise.all([Promise.all(Array.from({ length: 20 }, () => s.api(A, "GET", "/api/dashboards"))), Promise.all(Array.from({ length: 20 }, () => s.api(B, "GET", "/api/dashboards")))]);
  assert.ok(a.every((r) => r.status === 403 && !mentions(r.text, A)));
  assert.ok(b.every((r) => r.status === 200 && !mentions(r.text, A)));
  rejoin();
});

test("an open tab link is closed at the next recheck after membership removal or disconnect; B's stays open", async () => {
  const follow = async (t, tabId) => {
    const stop = new AbortController();
    const res = await fetch(new URL(`/api/session/events?tab=${tabId}`, s.resource), { headers: { authorization: `Bearer ${s.browser(t)}` }, signal: stop.signal });
    const out = { text: "", done: false, stop };
    out.finished = (async () => { try { for await (const c of res.body) out.text += Buffer.from(c); } catch { /* aborted */ } out.done = true; })();
    return out;
  };
  const b = await follow(B, "tab-synthetic-b-222222222222");
  let i = 0;
  for (const revoke of [() => s.members.delete(A_KEY), () => s.store.setRevoked(A.user, "nexus-web", true)]) {
    const a = await follow(A, `tab-synthetic-a-22222222222${++i}`);
    revoke();
    await Promise.race([a.finished, new Promise((r) => setTimeout(r, 3000))]);
    const closed = a.done;
    a.stop.abort();
    rejoin();
    assert.ok(closed, "the stream stayed open");
  }
  assert.equal(b.done, false);
  b.stop.abort();
});

test("an MCP request whose body arrives after membership removal is refused", async () => {
  const data = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }));
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: 19104, method: "POST", path: "/mcp", headers: { host: "localhost:19104", authorization: `Bearer ${s.oauth(A)}`, "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": data.length } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.write(data.subarray(0, 1));
    setTimeout(() => { s.members.delete(A_KEY); req.end(data.subarray(1)); }, 300);
  });
  assert.equal(status, 403);
});
