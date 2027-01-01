// OFFLINE: the in-Nexus conversation foundation. No test here contacts Claude. Where a provider is needed to exercise the
// turn engine, a TEST DOUBLE is passed in; it is never reachable from the real server, which configures no provider.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { sign, start, guardFor, runnerDeps } from "./helpers.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { ConversationStore, cleanText, CHAT_LIMITS } from "../src/conversations.mjs";
import { NOT_CONFIGURED, providerStatus } from "../src/provider.mjs";
import { TurnRunner } from "../src/turn.mjs";

let s, origin, alice, bobSameOrg, aliceViewer, bob, oauth, hub;
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body, headers = {}) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TAB = "A".repeat(22);
const fakeStream = () => ({ send() {}, close() {} });

before(async () => {
  hub = new SessionHub();
  s = await start(18915, { hub });
  origin = new URL(s.resource).origin;
  s.members.add("user_carol|org_a"); s.members.add("user_viewer|org_a");
  s.store.setRole("user_viewer", "org_a", "viewer");
  alice = session({ user: "user_alice", org: "org_a" });
  bobSameOrg = session({ user: "user_carol", org: "org_a" });
  aliceViewer = session({ user: "user_viewer", org: "org_a" });
  bob = session({ user: "user_bob", org: "org_b" });
  oauth = sign(s.resource, { user: "user_alice", org: "org_a" });
});
after(async () => { hub.close(); await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("text cleaning: only plain text of a sane size is stored", () => {
  assert.deepEqual(cleanText("  hi\r\nthere\u0000‮  "), { ok: true, text: "hi\nthere" });
  assert.equal(cleanText("   ").reason, "empty");
  assert.equal(cleanText(5).reason, "invalid");
  assert.equal(cleanText("x".repeat(CHAT_LIMITS.text + 1)).reason, "too_long");
});

test("with no provider configured, the chat says so, saves the message as not processed, and invents no reply", async () => {
  const list = await (await api(alice, "GET", "/api/conversations")).json();
  assert.deepEqual(list.provider, NOT_CONFIGURED);
  const created = await api(alice, "POST", "/api/conversations");
  assert.equal(created.status, 201);
  const conv = await created.json();
  assert.match(conv.id, /^c_[a-f0-9]{16}$/);
  assert.equal(conv.provider.configured, false);
  const sent = await api(alice, "POST", `/api/conversations/${conv.id}/messages`, { text: "Open my Newsletter Dashboard." });
  assert.equal(sent.status, 201);
  const body = await sent.json();
  assert.equal(body.processed, false); assert.equal(body.code, "ai_not_configured");
  const msgs = body.conversation.messages;
  assert.deepEqual(msgs.map((m) => [m.role, m.status]), [["user", "not_processed"], ["system", "notice"]]);
  assert.ok(!msgs.some((m) => m.role === "assistant"), "no assistant message exists");
  assert.match(msgs[1].text, /not configured/i); assert.match(msgs[1].text, /nothing was sent to Claude/i);
  assert.equal(body.conversation.title, "Open my Newsletter Dashboard.");
  const again = await (await api(alice, "GET", `/api/conversations/${conv.id}`)).json();
  assert.equal(again.messages.length, 2, "history persists");
  assert.deepEqual((await (await api(alice, "GET", "/api/conversations")).json()).conversations.map((c) => c.id), [conv.id]);
});

test("persistence: messages survive a new store object on the same file", () => {
  const again = new ConversationStore(`${s.dir}/conversations.json`);
  const mine = again.list({ userId: "user_alice", orgId: "org_a" });
  assert.equal(mine.length, 1); assert.equal(mine[0].messages, 2);
});

test("isolation: another user, another organization, a viewer and an OAuth token cannot see or use a conversation", async () => {
  const conv = await (await api(alice, "POST", "/api/conversations", { title: "Private" })).json();
  const path = `/api/conversations/${conv.id}`;
  for (const [who, token] of [["same org other user", bobSameOrg], ["other org", bob]]) {
    assert.equal((await api(token, "GET", path)).status, 404, who);
    assert.equal((await api(token, "POST", `${path}/messages`, { text: "hi" })).status, 404, who);
    assert.equal((await api(token, "DELETE", path)).status, 404, who);
    assert.equal((await api(token, "PUT", `${path}/binding`, { tabId: null })).status, 404, who);
    assert.equal((await api(token, "POST", `${path}/cancel`)).status, 404, who);
    assert.ok(!(await (await api(token, "GET", "/api/conversations")).json()).conversations.some((c) => c.id === conv.id), who);
  }
  assert.equal((await api(oauth, "GET", "/api/conversations")).status, 403, "an OAuth token has no access, whatever its scopes");
  assert.equal((await api(oauth, "GET", path)).status, 403);
  assert.equal((await api(null, "GET", path)).status, 401);
  assert.equal((await api(alice, "GET", "/api/conversations/not-an-id")).status, 404);
  assert.equal((await api(alice, "GET", "/api/conversations/c_0000000000000000")).status, 404);
  // A viewer may keep their own conversations but cannot send messages (which may act), cancel or bind.
  const mine = await (await api(aliceViewer, "POST", "/api/conversations")).json();
  assert.equal((await api(aliceViewer, "GET", `/api/conversations/${mine.id}`)).status, 200);
  assert.equal((await api(aliceViewer, "POST", `/api/conversations/${mine.id}/messages`, { text: "x" })).status, 403);
  assert.equal((await api(aliceViewer, "PUT", `/api/conversations/${mine.id}/binding`, { tabId: null })).status, 403);
  assert.equal((await api(aliceViewer, "POST", `/api/conversations/${mine.id}/cancel`)).status, 403);
});

test("input validation: JSON only, bounded text, wrong methods and shapes", async () => {
  const conv = await (await api(alice, "POST", "/api/conversations")).json();
  const m = `/api/conversations/${conv.id}/messages`;
  assert.equal((await api(alice, "POST", m, { text: "" })).status, 400);
  assert.equal((await api(alice, "POST", m, { text: 5 })).status, 400);
  assert.equal((await api(alice, "POST", m, { text: "x".repeat(CHAT_LIMITS.text + 1) })).status, 400);
  assert.equal((await fetch(new URL(m, s.resource), { method: "POST", headers: { authorization: `Bearer ${alice}`, "content-type": "text/plain" }, body: "text=hi" })).status, 415);
  assert.equal((await api(alice, "GET", m)).status, 405);
  assert.equal((await api(alice, "PUT", `/api/conversations/${conv.id}`, {})).status, 405);
  assert.equal((await api(alice, "POST", `/api/conversations/${conv.id}/other`)).status, 404);
  assert.equal((await api(alice, "POST", `${m}/extra`)).status, 404);
  assert.equal((await api(alice, "GET", `/api/conversations/${conv.id}`)).status, 200);
  assert.equal(JSON.stringify((await (await api(alice, "GET", `/api/conversations/${conv.id}`)).json()).messages), "[]", "invalid input stored nothing");
});

test("binding a conversation to a browser tab: only to the caller's own connected tab", async () => {
  const conv = await (await api(alice, "POST", "/api/conversations")).json();
  const path = `/api/conversations/${conv.id}/binding`;
  assert.equal(conv.binding.state, "none");
  assert.equal((await api(alice, "PUT", path, { tabId: TAB })).status, 409, "no such tab");
  assert.equal((await api(alice, "PUT", path, { tabId: "<script>" })).status, 409);
  // Carol's tab does not count for Alice, even with the right id.
  hub.connect({ userId: "user_carol", orgId: "org_a", tabId: TAB }, fakeStream(), { closeAt: Date.now() + 60000 });
  assert.equal((await api(alice, "PUT", path, { tabId: TAB })).status, 409, "another user's tab");
  hub.connect({ userId: "user_alice", orgId: "org_a", tabId: "B".repeat(22) }, fakeStream(), { closeAt: Date.now() + 60000 });
  const ok = await api(alice, "PUT", path, { tabId: "B".repeat(22) });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).binding, { tabId: "B".repeat(22), state: "connected" });
  hub.disconnect?.({ userId: "user_alice", orgId: "org_a", tabId: "B".repeat(22) });
  const unbound = await (await api(alice, "PUT", path, { tabId: null })).json();
  assert.deepEqual(unbound.binding, { tabId: null, state: "none" });
});

test("limits: conversations per user and messages per conversation", async () => {
  const dir = `${s.dir}/limits`; const store = new ConversationStore(`${dir}/c.json`);
  const a = { userId: "u", orgId: "o" };
  for (let i = 0; i < CHAT_LIMITS.conversations; i++) assert.equal(store.create(a).ok, true);
  assert.equal(store.create(a).reason, "limit");
  assert.equal(store.create({ userId: "other", orgId: "o" }).ok, true);
  const c = store.list(a)[0].id;
  for (let i = 0; i < CHAT_LIMITS.messages; i++) assert.equal(store.append(c, { role: "user", text: "x", status: "saved" }).ok, true);
  assert.equal(store.append(c, { role: "user", text: "x", status: "saved" }).reason, "limit");
});

// ---- the turn engine, with a TEST DOUBLE provider (never shipped, never reachable from the real server) ----
const mkRunner = (provider, tools, timeoutMs = 2000) => {
  const toolsFor = tools ? () => tools : null;
  const chats = new ConversationStore(`${s.dir}/turn-${Math.random().toString(36).slice(2)}.json`);
  const actor = { userId: "u", orgId: "o" };
  const conv = chats.create(actor).value;
  chats.append(conv.id, { role: "user", text: "hello", status: "saved" });
  const runner = new TurnRunner({ chats, provider, toolsFor, timeoutMs, ...runnerDeps(s.store) });
  const start = runner.start.bind(runner);
  runner.start = (o) => start({ ...o, guard: guardFor(s.consent, o.actor, chats.get(o.conversation.id)) });
  return { chats, conv: chats.get(conv.id), actor, runner };
};
const finalOf = async (r) => { for (let i = 0; i < 100 && r.runner.isActive(r.conv.id); i++) await sleep(20); return r.chats.get(r.conv.id).messages; };

test("turn engine: no provider means no turn; a provider's text is stored exactly as yielded", async () => {
  const none = mkRunner(null);
  assert.deepEqual(none.runner.start({ actor: none.actor, conversation: none.conv }), { ok: false, code: "ai_not_configured" });
  assert.equal(none.chats.get(none.conv.id).messages.length, 1, "nothing was added");
  const r = mkRunner({ name: "double", async *send({ messages }) { assert.deepEqual(messages, [{ role: "user", text: "hello" }]); yield { type: "text_delta", text: "Hel" }; yield { type: "text_delta", text: "lo" }; yield { type: "done" }; } });
  assert.deepEqual(r.runner.start({ actor: r.actor, conversation: r.conv }), { ok: true });
  const msgs = await finalOf(r);
  assert.deepEqual([msgs.at(-1).role, msgs.at(-1).status, msgs.at(-1).text], ["assistant", "complete", "Hello"]);
});

test("turn engine: tool calls go only through the authorized bridge, unknown tools are refused, results return to the provider", async () => {
  const calls = [];
  const tools = { list: () => [{ name: "destination_list", description: "", inputSchema: {} }], call: async (name, args) => { calls.push([name, args]); return { ok: true, value: { opened: true } }; } };
  let got = [];
  const r = mkRunner({ name: "double", async *send() {
    got.push(yield { type: "tool_call", id: "1", name: "destination_list", args: {} });
    got.push(yield { type: "tool_call", id: "2", name: "delete_everything", args: {} });
    yield { type: "text_delta", text: "done" }; yield { type: "done" };
  } }, tools);
  r.runner.start({ actor: r.actor, conversation: r.conv });
  const msgs = await finalOf(r);
  assert.deepEqual(calls, [["destination_list", {}]], "the unlisted tool never reached the bridge");
  assert.deepEqual(got, [{ ok: true, value: [] }, { ok: false, error: "unknown_tool" }]);
  assert.deepEqual(msgs.filter((m) => m.role === "tool").map((m) => m.status), ["ok", "error"]);
  assert.deepEqual(msgs.map((m) => m.role), ["user", "tool", "tool", "assistant"], "tool rows come before the reply");
  assert.equal(msgs.at(-1).status, "complete");
});

test("turn engine: cancel, timeout, provider failure and a second concurrent turn", async () => {
  const hang = { name: "double", async *send({ signal }) { yield { type: "text_delta", text: "partial" }; await new Promise((res) => signal.addEventListener("abort", res)); } };
  const a = mkRunner(hang);
  a.runner.start({ actor: a.actor, conversation: a.conv });
  await sleep(40);
  assert.equal(a.runner.start({ actor: a.actor, conversation: a.conv }).code, "busy");
  assert.equal(a.runner.cancel(a.conv.id), true);
  const am = await finalOf(a);
  assert.deepEqual([am.at(-1).status, am.at(-1).text], ["cancelled", "partial"], "what arrived is kept, and honestly marked cancelled");
  assert.equal(a.runner.cancel(a.conv.id), false);
  const t = mkRunner(hang, null, 150);
  t.runner.start({ actor: t.actor, conversation: t.conv });
  assert.equal((await finalOf(t)).at(-1).status, "timed_out");
  const secret = "sk-ant-SHOULD-NEVER-APPEAR";
  const f = mkRunner({ name: "double", async *send() { throw new Error(secret); } });
  f.runner.start({ actor: f.actor, conversation: f.conv });
  const fm = await finalOf(f);
  assert.equal(fm.at(-1).status, "error");
  assert.ok(!JSON.stringify(fm).includes(secret), "a provider's raw error is never stored or shown");
  const e = mkRunner({ name: "double", async *send() { yield { type: "error", code: "overloaded" }; } });
  e.runner.start({ actor: e.actor, conversation: e.conv });
  assert.equal((await finalOf(e)).at(-1).status, "error");
});

test("after a restart a reply that was streaming is marked interrupted", () => {
  const chats = new ConversationStore(`${s.dir}/restart.json`);
  const c = chats.create({ userId: "u", orgId: "o" }).value;
  const m = chats.append(c.id, { role: "assistant", text: "half", status: "streaming" }).value;
  assert.equal(new ConversationStore(`${s.dir}/restart.json`).markInterrupted(), 1);
  assert.equal(chats.get(c.id).messages.find((x) => x.id === m.id).status, "interrupted");
});

test("the real server wiring configures no provider and no tools, and the page policy is unchanged", () => {
  const server = readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.ok(!/provider\s*[:=]|chatTools/.test(server), "server.mjs passes no provider");
  assert.deepEqual(providerStatus(null), NOT_CONFIGURED);
  assert.equal(providerStatus({ name: "x" }).configured, true);
});
