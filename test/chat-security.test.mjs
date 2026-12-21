// OFFLINE regression tests for the Phase 4 security corrections. Same real stack as chat-tools.test.mjs; the only fakes are a
// TEST-DOUBLE provider (flagged test: true, so every reply it "writes" is labelled TEST PROVIDER — NOT CLAUDE) and simulated tabs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { sign, start, allowChat, approvePending, guardFor, runnerDeps } from "./helpers.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { createToolBridge, chatActor, CHAT_TOOLS } from "../src/bridge.mjs";
import { allowedDestination, NEEDS } from "../src/authz.mjs";
import { SCOPE_READ, SCOPE_WRITE } from "../src/config.mjs";
import { ConversationStore } from "../src/conversations.mjs";
import { TurnRunner, Presence } from "../src/turn.mjs";
import { TEST_LABEL, providerStatus } from "../src/provider.mjs";

let s, origin, hub, script = null, alice, seenMessages = [];
const TAB = "T".repeat(22);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const session = (user, org) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" }, claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (p) => (await p).json();
const provider = { name: "Claude", test: true, async *send(ctx) { seenMessages.push(ctx.messages); return yield* script(ctx); } };
const commands = [];
function tab(answer = true) {
  const who = { userId: "user_alice", orgId: "org_a", tabId: TAB };
  return hub.connect(who, { send(e) { if (e.type !== "command") return; commands.push(e); if (answer) setTimeout(() => hub.ack(who, e.id, { ok: true, view: "destination", destinationId: e.destinationId, frame: "loaded", rendered: true }), 10); }, close() {} }, { closeAt: Date.now() + 120000 });
}
const newConv = async (bind) => { const c = await json(api(alice, "POST", "/api/conversations")); if (bind) await api(alice, "PUT", `/api/conversations/${c.id}/binding`, { tabId: TAB }); return c; };
const get = (id) => json(api(alice, "GET", `/api/conversations/${id}`));
const say = (id, text) => api(alice, "POST", `/api/conversations/${id}/messages`, { text });
const finished = async (id, assistants = 1) => { for (let i = 0; i < 300; i++) { const c = await get(id); await approvePending(s.resource, alice, c); if (!c.turn.active && c.messages.filter((m) => m.role === "assistant").length >= assistants) return c; await sleep(25); } throw new Error("turn did not finish"); };
const openStream = async (id) => { const ac = new AbortController(); const res = await fetch(new URL(`/api/conversations/${id}/events`, s.resource), { headers: { authorization: `Bearer ${alice}` }, signal: ac.signal }); res.body.pipeTo(new WritableStream()).catch(() => {}); return () => ac.abort(); };
const mkDest = async (name, url) => json(api(alice, "POST", "/api/destinations", { name, url }));

before(async () => {
  hub = new SessionHub({ commandTtlMs: 5000 });
  s = await start(18917, { hub, chat: { provider, turnTimeoutMs: 8000, streamBeatMs: 100, sessionGraceMs: 700 } });
  origin = new URL(s.resource).origin;
  alice = session("user_alice", "org_a");
  allowChat(s.consent);
});
after(async () => { hub.close(); await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("the conversation bridge can never create, update or delete a destination or group", async () => {
  for (const role of ["editor", "viewer"]) {
    const who = chatActor({ userId: "u", orgId: "o", role, scopes: [SCOPE_READ], viaSession: true });
    for (const action of ["create", "update", "delete"]) assert.equal(allowedDestination(who, action).ok, false, `${role} ${action}`);
    assert.equal(allowedDestination(who, "list").ok, true, "reading is still fine");
  }
  assert.equal(chatActor({ userId: "u", orgId: "o", role: "editor", scopes: [SCOPE_READ], viaSession: true }).viaSession, false);
  assert.ok(CHAT_TOOLS.every((n) => !/destination_(create|update|delete)|group|registry/.test(n)), "no registry-writing tool is offered");
});

test("every offered chat tool carries the right required authorization; the document-write tools are gone", async () => {
  const READ = ["destination_list", "nexus_status", "list_dashboards", "get_dashboard", "workspace_list", "workspace_get", "schema_get", "source_list", "source_describe", "source_query"];
  const NAV = ["destination_open", "workspace_home", "navigate_back"];
  assert.deepEqual([...CHAT_TOOLS].sort(), [...READ, ...NAV].sort());
  for (const n of READ) assert.equal(NEEDS[n], SCOPE_READ, n);
  for (const n of NAV) assert.equal(NEEDS[n], SCOPE_WRITE, n);
  const mk = (role) => { const a = { userId: "u", orgId: "o", role, scopes: [SCOPE_READ], viaSession: true }; return createToolBridge({ actor: a, store: s.store, hub, tabId: TAB, recheck: async () => a }); };
  assert.deepEqual(mk("editor").list().map((t) => t.name).sort(), [...CHAT_TOOLS].sort());
  assert.deepEqual(mk("viewer").list().map((t) => t.name).sort(), [...READ].sort());
  // the MCP requirements are NOT weakened: the removed tools still need the write scope there
  for (const n of ["create_dashboard", "update_dashboard", "workspace_create", "workspace_update"]) assert.equal(NEEDS[n], SCOPE_WRITE, `${n} still needs OAuth write scope`);
});

test("whoami and the removed document-write tools cannot be called, directly or through a turn", async () => {
  const a = { userId: "user_alice", orgId: "org_a", role: "editor", scopes: [SCOPE_READ], viaSession: true };
  const bridge = createToolBridge({ actor: a, store: s.store, hub, tabId: TAB, recheck: async () => a });
  for (const n of ["whoami", "create_dashboard", "update_dashboard", "workspace_create", "workspace_update"]) {
    assert.deepEqual(await bridge.call(n, {}), { ok: false, error: "unknown_tool" }, n);
    assert.ok(!bridge.list().some((t) => t.name === n), `${n} is not offered`);
  }
  const results = [];
  script = async function* () { for (const [i, n] of ["whoami", "create_dashboard", "update_dashboard", "workspace_create", "workspace_update"].entries()) results.push(yield { type: "tool_call", id: `x${i}`, name: n, args: { title: "x" } }); yield { type: "done" }; };
  const c = await newConv();   // signing in seeds the sample dashboard; compare after that
  const before = JSON.stringify(s.store.read());
  const unwatch = await openStream(c.id); // a watched conversation, as in the page: a slow run is not "nobody is there"
  await say(c.id, "write things"); await finished(c.id); unwatch();
  assert.deepEqual(results.map((r) => r.error), Array(5).fill("unknown_tool"));
  assert.equal(JSON.stringify(s.store.read()), before, "nothing was written");
});

test("a test provider is never presented as Claude, even if it names itself Claude", async () => {
  assert.equal(providerStatus(provider).name, TEST_LABEL);
  assert.equal(providerStatus({ name: "Claude", test: true }).test, true);
  assert.equal(providerStatus({ name: "Some real adapter" }).name, "Some real adapter", "a real provider keeps its own name");
  script = async function* () { yield { type: "text_delta", text: "hi" }; yield { type: "done" }; };
  const c = await newConv(); await say(c.id, "hello");
  const done = await finished(c.id);
  const reply = done.messages.find((m) => m.role === "assistant");
  assert.equal(reply.provider, "TEST PROVIDER — NOT CLAUDE");
  assert.equal(done.provider.name, "TEST PROVIDER — NOT CLAUDE"); assert.equal(done.provider.test, true);
  assert.ok(done.messages.every((m) => m.provider === undefined || m.provider === TEST_LABEL), "no message carries any other provider name");
  const ui = readFileSync(new URL("../web/chat.js", import.meta.url), "utf8");
  assert.ok(!/assistant:\s*"Claude"/.test(ui), "the page does not hardcode Claude as the author");
  assert.ok(ui.includes("m.provider"), "the page labels by the provider that wrote the message");
});

test("sensitive tool arguments and results are not written to the stored conversation, but the provider still gets them", async () => {
  const mine = await mkDest("ZZ-PRIVATE-NAME", "https://zz-private.example.com/path?token=SECRET123");
  tab();
  commands.length = 0;
  let got;
  script = async function* () {
    got = yield { type: "tool_call", id: "l", name: "destination_list", args: {} };
    yield { type: "tool_call", id: "o", name: "destination_open", args: { destinationId: mine.id } };
    yield { type: "tool_call", id: "e", name: "destination_open", args: { destinationId: "dst_00000000-000" } };
    yield { type: "done" };
  };
  const c = await newConv(true); await say(c.id, "list and open");
  const done = await finished(c.id);
  assert.ok(got.ok && got.value.some((d) => d.name === "ZZ-PRIVATE-NAME"), "execution is unchanged: the provider received the full result");
  const rows = done.messages.filter((m) => m.role === "tool");
  assert.deepEqual(rows.map((r) => [r.tool, r.status]), [["destination_list", "ok"], ["destination_open", "ok"], ["destination_open", "error"]]);
  assert.equal(rows[1].argNames, "destinationId");
  assert.match(rows[0].detail, /"items":\d+/);
  const file = readFileSync(join(dirname(s.store.path), "conversations.json"), "utf8");
  for (const secret of ["ZZ-PRIVATE-NAME", "zz-private", "SECRET123", mine.id]) assert.ok(!file.includes(secret), `${secret} is not on disk`);
  assert.ok(!JSON.stringify(done).includes("SECRET123"));
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});

test("earlier tool outcomes reach the provider as short summaries: status and outcomeUnknown, no arguments or data", async () => {
  const d = await mkDest("Hist Site", "https://hist.example.com/");
  tab(false);   // this tab never answers
  commands.length = 0;
  script = async function* () { yield { type: "tool_call", id: "a", name: "destination_list", args: {} }; yield { type: "tool_call", id: "b", name: "destination_open", args: { destinationId: d.id } }; yield { type: "done" }; };
  const c = await newConv(true); seenMessages = [];
  await say(c.id, "open hist");
  // Wait for the request to be visible, then for the command to reach the tab: no fixed delays.
  for (let i = 0; i < 300 && !(await get(c.id)).messages.some((m) => m.role === "tool" && m.status === "running" && /approvalId/.test(m.detail ?? "")); i++) await sleep(10);
  await approvePending(s.resource, alice, await get(c.id));
  for (let i = 0; i < 300 && commands.length === 0; i++) await sleep(10);
  await api(alice, "POST", `/api/conversations/${c.id}/cancel`);
  await finished(c.id, 1);
  script = async function* () { yield { type: "text_delta", text: "ok" }; yield { type: "done" }; };
  await say(c.id, "what happened?");
  await finished(c.id, 2);
  const history = seenMessages.at(-1);
  const tools = history.filter((m) => m.role === "tool");
  assert.deepEqual(tools.map((m) => [m.tool, m.status, m.outcomeUnknown]), [["destination_list", "ok", false], ["destination_open", "unconfirmed", true]]);
  const text = JSON.stringify(history);
  assert.ok(!text.includes(d.id) && !text.includes("hist.example.com") && !text.includes("Hist Site") && !/argNames|detail/.test(text), "no arguments, ids or data in the history");
  assert.equal(commands.length, 1, "the unknown-outcome navigation was never re-sent");
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});

test("session loss: a turn whose page is gone for longer than the grace period is stopped and runs nothing further", async () => {
  const d = await mkDest("Late Site", "https://late2.example.com/");
  tab(); commands.length = 0;
  script = async function* () { await sleep(1800); yield { type: "tool_call", id: "n", name: "destination_open", args: { destinationId: d.id } }; yield { type: "done" }; };
  const c = await newConv(true);
  const close = await openStream(c.id);
  await say(c.id, "open late");
  await sleep(150); close();                       // the page goes away and never comes back
  const done = await finished(c.id);
  assert.equal(done.messages.find((m) => m.role === "assistant").status, "cancelled");
  assert.ok(done.messages.some((m) => m.role === "system" && /session ended/.test(m.text)));
  await sleep(300);
  assert.equal(commands.length, 0, "no navigation was run after the session ended");
  assert.equal(done.messages.filter((m) => m.role === "tool").length, 0);
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});

test("session reconnect: a stream that drops and returns within the grace period does not cancel valid work", async () => {
  script = async function* () { await sleep(1300); yield { type: "text_delta", text: "still here" }; yield { type: "done" }; };
  const c = await newConv();
  let close = await openStream(c.id);
  await say(c.id, "slow");
  await sleep(100); close();                       // drop
  await sleep(250); close = await openStream(c.id); // reconnect well inside the 700 ms grace
  const done = await finished(c.id);
  const reply = done.messages.find((m) => m.role === "assistant");
  assert.equal(reply.status, "complete"); assert.equal(reply.text, "still here");
  close();
});

test("a tool call after the session is gone is refused by Nexus before it reaches the bridge", async () => {
  const chats = new ConversationStore(join(s.dir, `presence-${Math.random().toString(36).slice(2)}.json`));
  const actor = { userId: "u", orgId: "o" };
  const conv = chats.create(actor).value; chats.append(conv.id, { role: "user", text: "go", status: "saved" });
  const presence = new Presence(); let alive = true; presence.alive = () => alive;
  let called = 0, result;
  const tools = { list: () => [{ name: "destination_list" }], call: async () => { called++; return { ok: true, value: {} }; } };
  const p = { name: "double", test: true, async *send() { alive = false; result = yield { type: "tool_call", id: "1", name: "destination_list", args: {} }; yield { type: "done" }; } };
  const runner = new TurnRunner({ chats, provider: p, toolsFor: () => tools, presence, graceMs: 30000, timeoutMs: 3000, ...runnerDeps(s.store) });
  runner.start({ actor, conversation: chats.get(conv.id), guard: guardFor(s.consent, actor, chats.get(conv.id)) });
  for (let i = 0; i < 100 && runner.isActive(conv.id); i++) await sleep(20);
  assert.equal(called, 0); assert.deepEqual([result.ok, result.error], [false, "session_ended"]);
});

test("existing protections still hold: other users' tabs, unbound conversations and unknown outcomes", async () => {
  tab(); commands.length = 0;
  const d = await mkDest("Prot", "https://prot.example.com/");
  const bob = session("user_bob", "org_b");
  const other = await json(api(bob, "POST", "/api/conversations"));
  assert.equal((await api(bob, "PUT", `/api/conversations/${other.id}/binding`, { tabId: TAB })).status, 409, "Bob cannot bind Alice's tab");
  assert.equal((await api(alice, "GET", `/api/conversations/${other.id}`)).status, 404, "nor see Bob's conversation");
  let r;
  script = async function* () { r = yield { type: "tool_call", id: "u", name: "destination_open", args: { destinationId: d.id } }; yield { type: "done" }; };
  const c = await newConv(false); await say(c.id, "open"); await finished(c.id);
  assert.equal(r.error, "no_bound_tab"); assert.equal(commands.length, 0);
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});
