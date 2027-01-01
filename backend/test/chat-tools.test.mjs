// OFFLINE: the conversation tool bridge and live updates, on the REAL server stack (authorization, hub, tools, store, streams).
// The only fake parts: a TEST-DOUBLE provider (named "test-double", reachable only from this file) and simulated browser tabs.
// Nothing here contacts Claude, and no provider output here is ever a Claude response.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sign, start, allowChat, approvePending } from "./helpers.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { createToolBridge, CHAT_TOOLS } from "../src/bridge.mjs";
import { ConversationStore } from "../src/conversations.mjs";

let s, origin, hub, script = null, sessionOf, toolsSeen = [];
let alice, carol, bobT, viewer, oauth;
const TAB_A = "A".repeat(22), TAB_B = "B".repeat(22), TAB_C = "C".repeat(22);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (p) => (await p).json();
const provider = { name: "test-double", async *send(ctx) { toolsSeen.push(ctx.tools.map((t) => t.name)); return yield* script(ctx); } };

/** A simulated browser tab. `answer` decides what the tab reports for each command (default: shows the page, frame loaded). */
const commands = [];
function tab(user, org, tabId, answer) {
  const who = { userId: user, orgId: org, tabId };
  const stream = { send(e) { if (e.type !== "command") return; commands.push({ tabId, ...e }); if (answer === null) return;
    setTimeout(() => hub.ack(who, e.id, answer ? answer(e) : { ok: true, view: e.command === "open" ? "destination" : "home", ...(e.command === "open" ? { destinationId: e.destinationId, frame: "loaded" } : {}), rendered: true }), 10); }, close() {} };
  return hub.connect(who, stream, { closeAt: Date.now() + 120000 });
}
const newConv = async (token = alice, bindTab) => { const c = await json(api(token, "POST", "/api/conversations")); if (bindTab) await api(token, "PUT", `/api/conversations/${c.id}/binding`, { tabId: bindTab }); return c; };
const say = (token, id, text) => api(token, "POST", `/api/conversations/${id}/messages`, { text });
const settle = async (token, id) => { for (let i = 0; i < 200; i++) { const c = await json(api(token, "GET", `/api/conversations/${id}`)); await approvePending(s.resource, token, c); if (!c.turn.active && c.messages.some((m) => m.role === "assistant")) return c; await sleep(25); } throw new Error("turn did not finish"); };
const tools = (c) => c.messages.filter((m) => m.role === "tool").map((m) => [m.tool, m.status]);
const mkDest = async (token, name, url) => (await json(api(token, "POST", "/api/destinations", { name, url })));

before(async () => {
  hub = new SessionHub({ commandTtlMs: 5000 });
  s = await start(18916, { hub, chat: { provider, turnTimeoutMs: 5000, streamBeatMs: 100 } });
  origin = new URL(s.resource).origin;
  for (const m of ["user_carol|org_a", "user_viewer|org_a"]) s.members.add(m);
  s.store.setRole("user_viewer", "org_a", "viewer");
  for (const [user, org] of [["user_alice", "org_a"], ["user_carol", "org_a"], ["user_bob", "org_b"]]) allowChat(s.consent, user, org);
  alice = session({ user: "user_alice", org: "org_a" }); carol = session({ user: "user_carol", org: "org_a" });
  bobT = session({ user: "user_bob", org: "org_b" }); viewer = session({ user: "user_viewer", org: "org_a" });
  oauth = sign(s.resource, { user: "user_alice", org: "org_a" });
});
after(async () => { hub.close(); await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("full lifecycle on the real stack: read tools, then a navigation through the BOUND tab only, results stored, reply complete", async () => {
  const mine = await mkDest(alice, "Sales Board", "https://sales.example.com/dash");
  const theirs = await mkDest(bobT, "Bob Secret", "https://bob.example.com/");
  tab("user_alice", "org_a", TAB_A); tab("user_alice", "org_a", TAB_B);   // two linked tabs: the MCP path would refuse to guess
  const conv = await newConv(alice, TAB_B);
  let listResult, openResult;
  script = async function* () {
    listResult = yield { type: "tool_call", id: "t1", name: "destination_list", args: {} };
    openResult = yield { type: "tool_call", id: "t2", name: "destination_open", args: { destinationId: mine.id } };
    yield { type: "text_delta", text: "Opened it." }; yield { type: "done" };
  };
  commands.length = 0;
  assert.equal((await say(alice, conv.id, "Open the sales board")).status, 202);
  const done = await settle(alice, conv.id);
  assert.deepEqual(tools(done), [["destination_list", "ok"], ["destination_open", "ok"]]);
  assert.deepEqual(done.messages.map((m) => m.role), ["user", "tool", "tool", "assistant"]);
  assert.equal(done.messages.at(-1).status, "complete"); assert.equal(done.messages.at(-1).text, "Opened it.");
  assert.deepEqual(listResult.value.map((d) => d.name), ["Sales Board"], "only the caller's own destinations, and never another tenant's");
  assert.ok(!JSON.stringify(listResult).includes(theirs.id) && !JSON.stringify(listResult).includes("sales.example.com/dash"), "no other tenant's id and no full address");
  assert.equal(openResult.ok, true); assert.equal(openResult.value.frame, "loaded"); assert.equal(openResult.value.contentVerified, false);
  assert.deepEqual(commands.map((c) => [c.tabId, c.command, c.destinationId]), [[TAB_B, "open", mine.id]], "exactly one command, to the bound tab, none to the other tab");
  assert.ok(!JSON.stringify(commands).includes("http"), "no address ever reaches a tab");
  // the MCP-style path still refuses to guess between two tabs
  const amb = await hub.issue({ userId: "user_alice", orgId: "org_a", scopes: ["nexus:dashboards.write"], role: "editor" }, { type: "home" });
  assert.equal(amb.code, "multiple_active_sessions");
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_A }); hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_B });
});

test("navigation needs a bound, connected tab: unbound and vanished tabs do nothing", async () => {
  const d = await mkDest(alice, "Docs", "https://docs.example.com/");
  commands.length = 0;
  script = async function* () {
    const r1 = yield { type: "tool_call", id: "a", name: "destination_open", args: { destinationId: d.id } };
    const r2 = yield { type: "tool_call", id: "b", name: "nexus_status", args: {} };
    yield { type: "text_delta", text: JSON.stringify([r1.error, r2.value.code]) }; yield { type: "done" };
  };
  const unbound = await newConv();
  await say(alice, unbound.id, "open docs");
  assert.equal((await settle(alice, unbound.id)).messages.at(-1).text, JSON.stringify(["no_bound_tab", "no_bound_tab"]));
  tab("user_alice", "org_a", TAB_C);
  const bound = await newConv(alice, TAB_C);
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_C });
  await say(alice, bound.id, "open docs");
  assert.equal((await settle(alice, bound.id)).messages.at(-1).text, JSON.stringify(["bound_tab_unavailable", "bound_tab_unavailable"]));
  assert.equal(commands.length, 0, "nothing was sent to any tab");
});

test("authorization: unknown, identity and unlisted tools, bad arguments, other tenants' ids and addresses are all refused", async () => {
  const mine = await mkDest(alice, "Mine", "https://mine.example.com/");
  const theirs = await mkDest(bobT, "Theirs", "https://theirs.example.com/");
  tab("user_alice", "org_a", TAB_A);
  commands.length = 0;
  const seen = [];
  script = async function* () {
    for (const [i, [name, args]] of [["whoami", {}], ["delete_everything", {}], ["destination_open", { destinationId: theirs.id }], ["destination_open", { url: "https://evil.example" }],
      ["destination_open", { destinationId: mine.id, extra: 1 }], ["destination_open", { destinationId: "../x" }], ["get_dashboard", { dashboardId: "d_nope" }], ["source_query", { sourceId: "x", select: [] }]].entries())
      seen.push(yield { type: "tool_call", id: `c${i}`, name, args });
    yield { type: "done" };
  };
  const conv = await newConv(alice, TAB_A);
  await say(alice, conv.id, "try things");
  await settle(alice, conv.id);
  assert.deepEqual(seen.map((r) => r.error), ["unknown_tool", "unknown_tool", "not_found", "not_found", "invalid_arguments", "not_found", "unknown_tool", "unknown_tool"]);
  assert.ok(seen.every((r) => r.ok === false));
  assert.equal(commands.length, 0, "no refused request reached a tab");
  assert.ok(!JSON.stringify(seen).includes("theirs.example.com"), "another tenant's address never appears");
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_A });
});

test("roles and scopes: a viewer's provider is offered read tools only, and a write tool is refused even if asked for", async () => {
  tab("user_viewer", "org_a", TAB_A);
  const conv = await json(api(viewer, "POST", "/api/conversations"));
  assert.equal((await say(viewer, conv.id, "hi")).status, 403, "a viewer cannot send messages at all");
  // the bridge itself, for a viewer and an editor
  const mk = (role) => createToolBridge({ actor: { userId: "user_viewer", orgId: "org_a", scopes: ["nexus:dashboards.read"], role }, store: s.store, hub, tabId: TAB_A, recheck: async () => ({ userId: "user_viewer", orgId: "org_a", scopes: ["nexus:dashboards.read"], role }) });
  const v = mk("viewer"), e = mk("editor");
  assert.ok(v.list().every((t) => !["destination_open", "create_dashboard", "workspace_home", "navigate_back", "update_dashboard", "workspace_create", "workspace_update"].includes(t.name)));
  assert.ok(v.list().some((t) => t.name === "destination_list"));
  assert.deepEqual(await v.call("destination_open", { destinationId: "dst_a" }), { ok: false, error: "forbidden" });
  assert.ok(e.list().some((t) => t.name === "destination_open"));
  assert.ok(!e.list().some((t) => t.name === "whoami") && CHAT_TOOLS.every((n) => n !== "whoami"));
  assert.ok(e.list().every((t) => typeof t.inputSchema === "object"));
  hub.disconnect({ userId: "user_viewer", orgId: "org_a", tabId: TAB_A });
});

test("authorization is re-checked at every call: a revoked membership stops tools mid-turn", async () => {
  const d = await mkDest(alice, "Late", "https://late.example.com/");
  tab("user_alice", "org_a", TAB_A);
  commands.length = 0;
  let release; const gate = new Promise((r) => { release = r; });
  const got = [];
  script = async function* () {
    got.push(yield { type: "tool_call", id: "1", name: "destination_list", args: {} });
    await gate;
    got.push(yield { type: "tool_call", id: "2", name: "nexus_status", args: {} });
    yield { type: "done" };
  };
  const conv = await newConv(alice, TAB_A);
  await say(alice, conv.id, "go");
  await sleep(150);
  s.members.delete("user_alice|org_a");
  release();
  await sleep(200);
  s.members.add("user_alice|org_a");
  const done = await json(api(alice, "GET", `/api/conversations/${conv.id}`));
  assert.equal(got.length, 1, "the reply stopped: the second tool was never run and the provider was given nothing more");
  assert.equal(got[0].ok, true);
  assert.equal(done.turn.active, false);
  assert.deepEqual(tools(done), [["destination_list", "ok"]]);
  assert.equal(commands.length, 0, "the navigation never happened");
  assert.equal(s.consent.describe({ userId: "user_alice", orgId: "org_a" }, "chat").active, false, "the grant ended with the membership, and re-adding does not revive it");
  allowChat(s.consent, "user_alice", "org_a"); // the person chooses again, for the tests below
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_A });
});

test("timeout, cancellation and unknown outcomes are reported as unknown and never re-run", async () => {
  const mkBridge = (h, callTimeoutMs) => createToolBridge({ actor: { userId: "u", orgId: "o", scopes: ["r"], role: "editor" }, store: s.store, hub: h, tabId: TAB_A, callTimeoutMs,
    recheck: async () => ({ userId: "u", orgId: "o", scopes: ["r"], role: "editor" }) });
  const dest = { id: "dst_a", orgId: "o", ownerId: "u", definition: { id: "dst_a", name: "X", aliases: [], description: "", groupIds: [], mode: "unknown", url: "https://x.example.com/" } };
  const fake = new SessionHub({ commandTtlMs: 5000 }); const sent = [];
  fake.connect({ userId: "u", orgId: "o", tabId: TAB_A }, { send: (e) => e.type === "command" && sent.push(e), close() {} }, { closeAt: Date.now() + 60000 });
  // a store that knows the destination
  const store = { destination: () => dest, destinations: () => [dest], group: () => null, get: () => null, workspace: () => null, workspaces: () => [], list: () => [] };
  const bridge = createToolBridge({ actor: { userId: "u", orgId: "o", scopes: ["r"], role: "editor" }, store, hub: fake, tabId: TAB_A, callTimeoutMs: 150, recheck: async () => ({ userId: "u", orgId: "o", scopes: ["r"], role: "editor" }) });
  const r1 = await bridge.call("destination_open", { destinationId: "dst_a" });
  assert.deepEqual([r1.ok, r1.error, r1.outcomeUnknown], [false, "tool_timeout", true], "the tab never answered");
  const ac = new AbortController();
  const p = bridge.call("destination_open", { destinationId: "dst_a" }, { signal: ac.signal });
  await sleep(30); ac.abort();
  const r2 = await p;
  assert.deepEqual([r2.ok, r2.error, !!r2.outcomeUnknown], [false, "cancelled", false], "withdrawn before it was sent: known to have done nothing");
  // The first command was sent (and its outcome is unknown). The second was cancelled while still queued: it was withdrawn, so it is
  // never sent later either, even after the first one expires.
  assert.equal(sent.length, 1);
  await sleep(300); fake.status("u", "o");
  assert.equal(sent.length, 1, "a cancelled, unsent command is never delivered afterwards");
  // Cancelling a command that WAS sent cannot recall it: the outcome is reported as unknown.
  const ac2 = new AbortController();
  const fake2 = new SessionHub({ commandTtlMs: 5000 }); const sent2 = [];
  fake2.connect({ userId: "u", orgId: "o", tabId: TAB_A }, { send: (e) => e.type === "command" && sent2.push(e), close() {} }, { closeAt: Date.now() + 60000 });
  const b2 = createToolBridge({ actor: { userId: "u", orgId: "o", scopes: ["r"], role: "editor" }, store, hub: fake2, tabId: TAB_A, recheck: async () => ({ userId: "u", orgId: "o", scopes: ["r"], role: "editor" }) });
  const p2 = b2.call("destination_open", { destinationId: "dst_a" }, { signal: ac2.signal });
  await sleep(30); ac2.abort();
  const r4 = await p2;
  assert.deepEqual([r4.ok, r4.error, r4.outcomeUnknown], [false, "cancelled", true]); assert.equal(sent2.length, 1);
  fake2.close();
  const r3 = await bridge.call("destination_list", {});
  assert.equal(r3.ok, true, "read tools still work");
  fake.close();
});

test("a turn: cancel during a navigation leaves the row unconfirmed and the turn cancelled; the command is not replayed", async () => {
  const d = await mkDest(alice, "Slow", "https://slow.example.com/");
  tab("user_alice", "org_a", TAB_A, null);   // this tab never answers
  commands.length = 0;
  script = async function* () { yield { type: "tool_call", id: "n", name: "destination_open", args: { destinationId: d.id } }; yield { type: "text_delta", text: "never" }; yield { type: "done" }; };
  const conv = await newConv(alice, TAB_A);
  await say(alice, conv.id, "open slow");
  const asked = async () => (await json(api(alice, "GET", `/api/conversations/${conv.id}`)));
  for (let i = 0; i < 300 && !(await asked()).messages.some((m) => m.role === "tool" && /approvalId/.test(m.detail ?? "")); i++) await sleep(10);
  await approvePending(s.resource, alice, await asked());
  for (let i = 0; i < 300 && commands.length === 0; i++) await sleep(10);
  assert.deepEqual((await json(api(alice, "POST", `/api/conversations/${conv.id}/cancel`))), { cancelled: true });
  const done = await settle(alice, conv.id);
  assert.deepEqual(tools(done), [["destination_open", "unconfirmed"]]);
  assert.equal(done.messages.at(-1).status, "cancelled");
  assert.match(done.messages.find((m) => m.role === "tool").text, /outcome unknown/);
  await sleep(150);
  assert.equal(commands.length, 1, "one command, never replayed");
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_A });
});

test("a repeated tool call id runs once; a restart marks a running tool unconfirmed and never re-runs it", async () => {
  const d = await mkDest(alice, "Once", "https://once.example.com/");
  tab("user_alice", "org_a", TAB_A);
  commands.length = 0;
  const results = [];
  script = async function* () {
    for (let i = 0; i < 3; i++) results.push(yield { type: "tool_call", id: "same", name: "destination_open", args: { destinationId: d.id } });
    yield { type: "done" };
  };
  const conv = await newConv(alice, TAB_A);
  await say(alice, conv.id, "open once");
  const done = await settle(alice, conv.id);
  assert.equal(commands.length, 1);
  assert.deepEqual(results.map((r) => !!r.duplicate), [false, true, true]);
  assert.equal(tools(done).length, 1, "one stored tool row");
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB_A });
  const chats = new ConversationStore(`${s.dir}/restart-tools.json`);
  const c = chats.create({ userId: "u", orgId: "o" }).value;
  chats.append(c.id, { role: "tool", text: "destination_open: running", status: "running", tool: "destination_open" });
  assert.equal(new ConversationStore(`${s.dir}/restart-tools.json`).markInterrupted(), 1);
  const row = chats.get(c.id).messages[0];
  assert.equal(row.status, "unconfirmed"); assert.match(row.text, /outcome unknown/);
});

// ---- live updates ----
async function openStream(token, id) {
  const ac = new AbortController();
  const res = await fetch(new URL(`/api/conversations/${id}/events`, s.resource), { headers: { authorization: `Bearer ${token}` }, signal: ac.signal });
  const events = [];
  const done = (async () => {
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
    try { for (;;) { const { done: d, value } = await reader.read(); if (d) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l) events.push(JSON.parse(l)); } } } catch { /* closed */ }
  })();
  const until = async (pred, ms = 3000) => { for (let t = 0; t < ms; t += 20) { if (events.some(pred)) return true; await sleep(20); } return false; };
  return { res, events, until, close: () => ac.abort(), ended: done };
}

test("live updates: snapshot first, then upserts; no duplicates; reconnection gets a consistent snapshot", async () => {
  script = async function* () { yield { type: "text_delta", text: "Hel" }; await sleep(60); yield { type: "text_delta", text: "lo" }; yield { type: "done" }; };
  const conv = await newConv();
  const st = await openStream(alice, conv.id);
  assert.equal(st.res.status, 200); assert.match(st.res.headers.get("content-type"), /ndjson/);
  assert.ok(await st.until((e) => e.type === "snapshot"));
  assert.equal(st.events[0].type, "snapshot");
  await say(alice, conv.id, "hello");
  assert.ok(await st.until((e) => e.type === "turn" && e.active === false));
  const types = st.events.map((e) => e.type);
  assert.ok(types.includes("turn") && types.includes("message"));
  // applying upserts by id yields exactly the stored conversation
  const view = new Map(); for (const e of st.events) { if (e.type === "snapshot") e.conversation.messages.forEach((m) => view.set(m.id, m)); if (e.type === "message") view.set(e.message.id, e.message); }
  const stored = await json(api(alice, "GET", `/api/conversations/${conv.id}`));
  assert.deepEqual([...view.values()].map((m) => [m.id, m.text, m.status]), stored.messages.map((m) => [m.id, m.text, m.status]));
  assert.equal(new Set(stored.messages.map((m) => m.id)).size, stored.messages.length, "no duplicate messages");
  st.close(); await st.ended;
  // reconnect: a fresh snapshot with everything, nothing missed
  const again = await openStream(alice, conv.id);
  assert.ok(await again.until((e) => e.type === "snapshot"));
  assert.deepEqual(again.events[0].conversation.messages.map((m) => m.id), stored.messages.map((m) => m.id));
  again.close(); await again.ended;
});

test("live updates: isolation, conversation switching, deletion and loss of authorization", async () => {
  const c1 = await newConv(), c2 = await newConv();
  for (const [who, tok] of [["same-org other user", carol], ["other org", bobT]]) assert.equal((await fetch(new URL(`/api/conversations/${c1.id}/events`, s.resource), { headers: { authorization: `Bearer ${tok}` } })).status, 404, who);
  assert.equal((await fetch(new URL(`/api/conversations/${c1.id}/events`, s.resource), { headers: { authorization: `Bearer ${oauth}` } })).status, 403);
  assert.equal((await fetch(new URL(`/api/conversations/${c1.id}/events`, s.resource))).status, 401);
  script = async function* () { yield { type: "text_delta", text: "x" }; yield { type: "done" }; };
  const s1 = await openStream(alice, c1.id), s2 = await openStream(alice, c2.id);   // switching = a second stream for another conversation
  await s1.until((e) => e.type === "snapshot"); await s2.until((e) => e.type === "snapshot");
  await say(alice, c1.id, "only the first");
  assert.ok(await s1.until((e) => e.type === "turn" && e.active === false));
  await sleep(100);
  assert.ok(!s2.events.some((e) => e.type === "message" || e.type === "turn"), "another conversation's events never arrive here");
  // a second tab (stream) of the same conversation sees the same events
  const s1b = await openStream(alice, c1.id);
  await s1b.until((e) => e.type === "snapshot");
  assert.equal(s1b.events[0].conversation.messages.length, 2);
  // deletion ends every stream of it
  await api(alice, "DELETE", `/api/conversations/${c1.id}`);
  assert.ok(await s1.until((e) => e.type === "closed")); assert.ok(await s1b.until((e) => e.type === "closed"));
  await s1.ended; await s1b.ended;
  // losing the organization membership ends the stream
  s.members.delete("user_alice|org_a");
  assert.ok(await s2.until((e) => e.type === "closed" && e.reason === "not_authorized", 3000));
  s.members.add("user_alice|org_a");
  await s2.ended; s1.close(); s2.close(); s1b.close();
});
