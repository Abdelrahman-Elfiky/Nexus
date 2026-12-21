// OFFLINE: the Claude link end to end over real HTTP: a simulated browser tab (stream + acknowledgements) and the real MCP tools.
// Tokens are signed with a local test key. Nothing here opens or fetches any destination address.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sign, start, rpc, directTool } from "./helpers.mjs";

const tool = (...a) => directTool(s, hub)(...a);
import { SessionHub } from "../src/sessions.mjs";
import { SCOPE_READ, SCOPES } from "../src/config.mjs";

let s, hub, origin, oauth, oauthRead;
const tabIds = { a: "a".repeat(22), b: "b".repeat(22), c: "c".repeat(22), d: "d".repeat(22) };
const session = ({ user, org, exp }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org }, ...(exp ? { exp } : {}) } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A pretend browser tab: it opens the stream like web/link.js does and records every event.
async function tab(token, id = tabIds.a, { expect = 200 } = {}) {
  const abort = new AbortController();
  const res = await fetch(new URL(`/api/session/events?tab=${id}`, s.resource), { headers: { authorization: `Bearer ${token}` }, signal: abort.signal });
  const t = { status: res.status, events: [], closed: false, id, abort, token };
  if (res.status !== expect || !res.ok) { await res.text().catch(() => ""); return t; }
  t.done = (async () => {
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = "";
    try { for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf("\n")) >= 0) { t.events.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } } } catch { /* aborted */ }
    t.closed = true;
  })();
  t.commands = () => t.events.filter((e) => e.type === "command");
  t.ack = (cid, body, as = token) => api(as, "POST", `/api/session/commands/${cid}/ack`, { tabId: id, ...body });
  t.leave = async () => { abort.abort(); await t.done; };
  for (let i = 0; i < 50 && !t.events.length && !t.closed; i++) await sleep(20);
  return t;
}
const waitCmd = async (t, n = 1) => { for (let i = 0; i < 100 && t.commands().length < n; i++) await sleep(20); return t.commands()[n - 1]; };
const okOpen = (id) => ({ ok: true, view: "destination", destinationId: id, frame: "loaded", rendered: true });
const mkDest = (token, name, url = "https://newsletter.example.com") => api(token, "POST", "/api/destinations", { name, url }).then((r) => r.json());
let alice, aliceB, bob, carol, viewer;

before(async () => {
  hub = new SessionHub({ commandTtlMs: 4000, reconnectGraceMs: 400 });
  s = await start(18909, { hub }); origin = new URL(s.resource).origin;
  for (const m of ["user_carol|org_a", "user_alice|org_b", "user_viewer|org_a"]) s.members.add(m);
  s.store.setRole("user_viewer", "org_a", "viewer");
  alice = session({ user: "user_alice", org: "org_a" }); aliceB = session({ user: "user_alice", org: "org_b" });
  bob = session({ user: "user_bob", org: "org_b" }); carol = session({ user: "user_carol", org: "org_a" }); viewer = session({ user: "user_viewer", org: "org_a" });
  oauth = sign(s.resource, { user: "user_alice", org: "org_a" });
  oauthRead = sign(s.resource, { user: "user_alice", org: "org_a", scope: SCOPE_READ });
});
after(async () => { hub.close(); await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("the link is off by default: with no tab connected every tool says so and nothing is queued", async () => {
  const st = await tool(s.resource, oauth, "nexus_status");
  assert.deepEqual({ connected: st.value.connected, tabs: st.value.tabs, code: st.value.code }, { connected: false, tabs: 0, code: "no_active_session" });
  const mine = await mkDest(alice, "Sales");
  const open = await tool(s.resource, oauth, "destination_open", { destinationId: mine.id });
  assert.match(open.error, /no_active_session|No Nexus browser tab/);
  for (const name of ["workspace_home", "navigate_back"]) assert.match((await tool(s.resource, oauth, name)).error ?? "", /No Nexus browser tab/);
  assert.equal([...hub.commands.values()].filter((c) => c.state !== "done").length, 0);
});

test("browser routes accept only a verified browser session: OAuth tokens, no token and bad tokens get nothing", async () => {
  for (const [name, token] of [["oauth write", oauth], ["oauth read", oauthRead], ["none", null], ["garbage", "abc.def.ghi"]]) {
    const r = await api(token, "GET", `/api/session/events?tab=${tabIds.a}`);
    assert.ok([401, 403].includes(r.status), `${name} stream -> ${r.status}`);
    await r.text();
    for (const [m, p, b] of [["POST", "/api/session/state", { tabId: tabIds.a }], ["POST", "/api/session/disconnect", { tabId: tabIds.a }], ["POST", `/api/session/commands/${"x".repeat(22)}/ack`, { tabId: tabIds.a, ok: true }]]) {
      const x = await api(token, m, p, b); assert.ok([401, 403].includes(x.status), `${name} ${p} -> ${x.status}`); await x.text();
    }
  }
  assert.equal(hub.status("user_alice", "org_a").tabs, 0);
  // A viewer-role account cannot turn the link on either: the same role rule as the tools.
  const v = await api(viewer, "GET", `/api/session/events?tab=${tabIds.a}`); assert.equal(v.status, 403); await v.text();
  // Methods, tab ids and the token never travel in the URL.
  assert.equal((await api(alice, "POST", `/api/session/events?tab=${tabIds.a}`, {})).status, 404);
  assert.equal((await api(alice, "GET", "/api/session/events?tab=short")).status, 400);
  assert.equal((await api(alice, "GET", "/api/session/events")).status, 400);
  assert.equal((await api(alice, "POST", "/api/session/state", { tabId: "short" })).status, 400);
  assert.equal((await api(alice, "POST", "/api/session/state", { tabId: tabIds.a })).status, 409, "a tab that never connected cannot post state");
});

test("enable, status, list, open: success is reported only after the tab confirms what it showed", async () => {
  const dest = await mkDest(alice, "Sales Board", "https://sales.example.com/dash?x=1");
  const t = await tab(alice);
  assert.equal(t.status, 200); assert.equal(t.events[0].type, "hello"); assert.equal(t.events[0].tabs, 1);
  const st = await tool(s.resource, oauth, "nexus_status");
  assert.equal(st.value.connected, true); assert.equal(st.value.tabs, 1); assert.equal(st.value.ambiguous, false);
  const list = await tool(s.resource, oauthRead, "destination_list");
  assert.ok(list.value.some((d) => d.host === "sales.example.com"));
  assert.ok(!JSON.stringify(list.value).includes("/dash") && !JSON.stringify(list.value).includes("https://") && !JSON.stringify(list.value).includes("x=1"), "list shows the host only");

  const pending = tool(s.resource, oauth, "destination_open", { destinationId: dest.id });
  const c = await waitCmd(t);
  assert.ok(c, "the tab received the command");
  assert.deepEqual(Object.keys(c).sort(), ["command", "destinationId", "id", "ttlMs", "type"]);
  assert.ok(!JSON.stringify(c).includes("sales.example.com"), "the command carries no address");
  let early = false; pending.then(() => { early = true; }); await sleep(150);
  assert.equal(early, false, "not reported before the tab confirms");
  assert.equal((await t.ack(c.id, okOpen(dest.id))).status, 200);
  const r = await pending;
  assert.equal(r.value.status, "opened"); assert.equal(r.value.destinationId, dest.id); assert.equal(r.value.frame, "loaded"); assert.equal(r.value.contentVerified, false); assert.match(r.value.note, /cannot confirm the site itself rendered/); assert.equal(r.value.name, "Sales Board");
  assert.equal((await t.ack(c.id, okOpen(dest.id))).status, 409, "replay");
  await t.leave();
  assert.equal((await tool(s.resource, oauth, "nexus_status")).value.code, "no_active_session", "closing the stream removes the tab at once");
});

test("a tab that reports something else, or that fails, never produces a success", async () => {
  const dest = await mkDest(alice, "Reports");
  const t = await tab(alice);
  const run = async (report) => { const p = tool(s.resource, oauth, "destination_open", { destinationId: dest.id }); const c = await waitCmd(t, t.commands().length + 1); await t.ack(c.id, report); return p; };
  assert.match((await run({ ok: true, view: "home", rendered: true })).error, /something other than what was asked/);
  assert.match((await run({ ok: false, error: "not_found" })).error, /no longer available/);
  assert.match((await run({ ok: true, view: "destination", destinationId: "dst_0000000000000000", rendered: true })).error, /something other than what was asked/);
  await t.leave();
});

test("another tab, user or organization cannot answer a command, and a late answer is refused", async () => {
  const dest = await mkDest(alice, "Private");
  const t = await tab(alice, tabIds.a);
  const p = tool(s.resource, oauth, "destination_open", { destinationId: dest.id });
  const c = await waitCmd(t);
  const body = okOpen(dest.id);
  assert.equal((await api(alice, "POST", `/api/session/commands/${c.id}/ack`, { tabId: tabIds.b, ...body })).status, 404, "other tab, same user");
  assert.equal((await api(aliceB, "POST", `/api/session/commands/${c.id}/ack`, { tabId: tabIds.a, ...body })).status, 404, "same user, other organization");
  assert.equal((await api(carol, "POST", `/api/session/commands/${c.id}/ack`, { tabId: tabIds.a, ...body })).status, 404, "other user, same organization");
  assert.equal((await api(bob, "POST", `/api/session/commands/${c.id}/ack`, { tabId: tabIds.a, ...body })).status, 404, "other user and organization");
  assert.equal((await api(oauth, "POST", `/api/session/commands/${c.id}/ack`, { tabId: tabIds.a, ...body })).status, 403, "an OAuth token");
  assert.equal((await api(alice, "POST", `/api/session/commands/${c.id}/ack`, { ...body })).status, 400, "no tab id");
  assert.equal((await api(alice, "POST", "/api/session/commands/not*valid/ack", { tabId: tabIds.a, ...body })).status, 404);
  assert.equal(hub.commands.get(c.id).state, "delivered", "nothing above changed it");
  assert.equal((await t.ack(c.id, body)).status, 200);
  assert.equal((await p).value.status, "opened");
  await t.leave();
});

test("two tabs: multiple_active_sessions, nothing is sent to either, and the count is reported", async () => {
  const dest = await mkDest(alice, "Two tabs");
  const one = await tab(alice, tabIds.a), two = await tab(alice, tabIds.b);
  const st = (await tool(s.resource, oauth, "nexus_status")).value;
  assert.deepEqual({ connected: st.connected, tabs: st.tabs, ambiguous: st.ambiguous, code: st.code, active: st.active }, { connected: true, tabs: 2, ambiguous: true, code: "multiple_active_sessions", active: undefined });
  for (const [name, args] of [["destination_open", { destinationId: dest.id }], ["workspace_home", {}], ["navigate_back", {}]]) {
    const r = await tool(s.resource, oauth, name, args);
    assert.match(r.error, /More than one Nexus tab/, name);
  }
  assert.equal(one.commands().length + two.commands().length, 0, "no command reached any tab");
  await sleep(100);
  assert.ok(one.events.some((e) => e.type === "hello" && e.tabs >= 1));
  await two.leave();
  const solo = tool(s.resource, oauth, "workspace_home");
  const c = await waitCmd(one);
  assert.equal(c.command, "home");
  await one.ack(c.id, { ok: true, view: "home", rendered: true });
  assert.equal((await solo).value.status, "ok");
  await one.leave();
});

test("tenant isolation: each user sees and moves only their own tab and destinations", async () => {
  const mine = await mkDest(alice, "Alice only");
  const bobs = await mkDest(bob, "Bob only");
  const tb = await tab(bob, tabIds.c);
  const tbOrgA = await tab(carol, tabIds.d);
  // Alice has no tab: Bob's and Carol's tabs are invisible to her.
  assert.equal((await tool(s.resource, oauth, "nexus_status")).value.code, "no_active_session");
  assert.match((await tool(s.resource, oauth, "destination_open", { destinationId: mine.id })).error, /No Nexus browser tab/);
  // Alice cannot open Bob's destination, whether or not she has a tab.
  const ta = await tab(alice, tabIds.a);
  const cross = await tool(s.resource, oauth, "destination_open", { destinationId: bobs.id });
  assert.match(cross.error, /does not exist|not_found/);
  assert.equal(ta.commands().length + tb.commands().length + tbOrgA.commands().length, 0, "nothing was sent anywhere");
  const aliceList = (await tool(s.resource, oauth, "destination_list")).value.map((d) => d.name);
  assert.ok(aliceList.includes("Alice only") && !aliceList.includes("Bob only"));
  const bobList = (await tool(s.resource, sign(s.resource, { user: "user_bob", org: "org_b" }), "destination_list")).value.map((d) => d.name);
  assert.deepEqual(bobList, ["Bob only"]);
  assert.ok(!bobList.includes("Alice only"));
  // Alice in a different organization has a different tab set and different destinations.
  const orgB = sign(s.resource, { user: "user_alice", org: "org_b" });
  assert.equal((await tool(s.resource, orgB, "nexus_status")).value.code, "no_active_session");
  assert.deepEqual((await tool(s.resource, orgB, "destination_list")).value, []);
  await ta.leave(); await tb.leave(); await tbOrgA.leave();
});

test("tool authorization: read tokens cannot navigate, viewers cannot navigate, and the tools take no addresses", async () => {
  const dest = await mkDest(alice, "Auth");
  const t = await tab(alice);
  // A read-only token may look but not move anything.
  for (const [name, args] of [["destination_open", { destinationId: dest.id }], ["workspace_home", {}], ["navigate_back", {}]]) {
    const r = await tool(s.resource, oauthRead, name, args);
    assert.equal(r.status, 403, `${name} with a read-only token must be refused`);
    const outside = await rpc(s.resource, oauthRead, "tools/call", { name, arguments: args });
    assert.ok(outside.body.error || outside.body.result?.isError, `${name} does not exist over MCP`);
  }
  assert.equal((await tool(s.resource, oauthRead, "nexus_status")).value.connected, true);
  assert.equal((await tool(s.resource, oauthRead, "destination_list")).value.length >= 1, true);
  // A viewer-role user holding the write scope is still refused: no role-free navigation.
  const viewerToken = sign(s.resource, { user: "user_viewer", org: "org_a" });
  for (const [name, args] of [["destination_open", { destinationId: dest.id }], ["workspace_home", {}], ["navigate_back", {}]]) {
    const r = await tool(s.resource, viewerToken, name, args);
    assert.ok(r.error, `${name} for a viewer`);
    assert.doesNotMatch(r.error, /opened/);
  }
  // Strict schemas: no address, no extra fields, no wrong types.
  for (const args of [{ destinationId: "https://evil.example.com" }, { destinationId: "../x" }, { destinationId: dest.id, url: "https://evil.example.com" }, { url: "https://evil.example.com" }, {}, { destinationId: 5 }, { destinationId: "a".repeat(65) }]) {
    assert.ok((await tool(s.resource, oauth, "destination_open", args)).error, JSON.stringify(args).slice(0, 60));
  }
  assert.ok((await tool(s.resource, oauth, "workspace_home", { destinationId: dest.id })).error, "home takes no arguments");
  assert.ok((await tool(s.resource, oauth, "nexus_status", { anything: 1 })).error);
  assert.equal(t.commands().length, 0, "no refused call reached the tab");
  await t.leave();
});

test("unanswered commands end as unconfirmed, never as opened", async () => {
  const quick = new SessionHub({ commandTtlMs: 300 });
  const dest = { id: "dst_0123456789abcdef", orgId: "org_a", ownerId: "user_alice", definition: { name: "Quiet" } };
  quick.connect({ userId: "user_alice", orgId: "org_a", tabId: tabIds.a }, { send() {}, end() {} }, { closeAt: Date.now() + 60000 });
  const r = await quick.issue({ userId: "user_alice", orgId: "org_a", scopes: [SCOPE_READ, ...SCOPES], role: "editor" }, { type: "open", destinationId: dest.id }, { destination: dest });
  assert.equal(r.ok, false); assert.equal(r.code, "unconfirmed"); assert.equal(r.delivered, true);
  quick.close();
});

test("the stream ends with 'reconnect' before the session token expires, and a fresh stream carries on", async () => {
  const shortLived = session({ user: "user_carol", org: "org_a", exp: Math.floor(Date.now() / 1000) + 4 });
  const t = await tab(shortLived, tabIds.d);
  assert.equal(t.status, 200);
  for (let i = 0; i < 80 && !t.closed; i++) await sleep(50);
  assert.equal(t.closed, true, "the server closed the stream by itself");
  assert.ok(t.events.some((e) => e.type === "reconnect"));
  const again = await tab(carol, tabIds.d);
  assert.equal(again.status, 200);
  assert.equal(hub.status("user_carol", "org_a").tabs, 1, "the same tab, not two");
  // A token that is about to expire is not given a stream at all.
  const dying = session({ user: "user_carol", org: "org_a", exp: Math.floor(Date.now() / 1000) + 1 });
  assert.equal((await api(dying, "GET", `/api/session/events?tab=${tabIds.c}`)).status, 401);
  await again.leave();
});

test("disconnect turns the link off at once and fails what was waiting; commands do not outlive it", async () => {
  const dest = await mkDest(alice, "Gone");
  const t = await tab(alice);
  const p = tool(s.resource, oauth, "destination_open", { destinationId: dest.id });
  const c = await waitCmd(t);
  assert.equal((await api(alice, "POST", "/api/session/disconnect", { tabId: tabIds.a })).status, 200);
  assert.match((await p).error, /disconnected the Claude link/);
  assert.equal((await t.ack(c.id, okOpen(dest.id))).status, 410, "the answer is refused after disconnecting");
  await sleep(50);
  assert.ok(t.events.some((e) => e.type === "bye"));
  assert.equal((await tool(s.resource, oauth, "nexus_status")).value.code, "no_active_session");
  await t.leave();
});

test("logs and activity hold no tokens and no destination addresses", async () => {
  const all = s.logs.join("\n");
  assert.ok(all.includes("command_issued"));
  const bad = s.logs.filter((l) => /eyJ|Bearer |https?:\/\//.test(l)); assert.deepEqual(bad, [], "no token or address in logs");
  assert.ok(!/sales\.example|newsletter\.example/.test(all));
});
