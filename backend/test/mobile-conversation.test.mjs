// The conversation contract the mobile app will use, proved on the REAL server stack (authorization, consent, turn engine, internal
// bridge, tool registry, live stream) with a TEST-DOUBLE provider and synthetic people and data. Nothing here reaches Claude or any
// provider, no real account exists, and sharing switches are the test stand-ins. Existing chat tests are not repeated; this file adds
// the mobile-facing evidence: the order of live events, what a provider is handed, what a client can ever see, and the refusal paths.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sign, start, allowChat, memberId } from "./helpers.mjs";
import { Store } from "../src/store.mjs";
import { TOOL_REGISTRY, toolsOn } from "../src/tool-registry.mjs";

let s, origin, script = null, provided = [], calls = 0, alice, bobT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (p) => (await p).json();
const provider = { name: "test-double", async *send(ctx) { calls++; provided.push({ tools: ctx.tools.map((t) => t.name), signal: ctx.signal }); return yield* script(ctx); } };
const ALICE = { userId: "user_alice", orgId: "org_a" };

async function openStream(token, id) {
  const ac = new AbortController();
  const res = await fetch(new URL(`/api/conversations/${id}/events`, s.resource), { headers: { authorization: `Bearer ${token}` }, signal: ac.signal });
  const events = [], raw = [];
  const done = (async () => {
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = "";
    try { for (;;) { const { done: d, value } = await reader.read(); if (d) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l) { raw.push(l); events.push(JSON.parse(l)); } } } } catch {}
  })();
  const until = async (pred, ms = 4000) => { for (let t = 0; t < ms; t += 20) { if (events.some(pred)) return true; await sleep(20); } return false; };
  return { res, events, raw, until, close: () => ac.abort(), done };
}
const settle = async (id, token = alice) => { for (let i = 0; i < 200; i++) { const c = await json(api(token, "GET", `/api/conversations/${id}`)); if (!c.turn.active && c.messages.some((m) => m.role === "assistant" || m.role === "system")) return c; await sleep(25); } throw new Error("turn did not settle"); };

before(async () => {
  s = await start(18961, { chat: { provider, turnTimeoutMs: 5000, streamBeatMs: 100 } });
  origin = new URL(s.resource).origin;
  s.members.add("user_viewer|org_a");
  for (const [u, o] of [["user_alice", "org_a"], ["user_bob", "org_b"]]) allowChat(s.consent, u, o);
  alice = session({ user: "user_alice", org: "org_a" }); bobT = session({ user: "user_bob", org: "org_b" });
  // Synthetic destinations carrying private detail that must never leave the backend.
  const w = new Store(s.store.path);
  assert.equal(w.createDestination(ALICE, { name: "Sales Board", url: "https://board.alice.example.test/private-path-xyz?view=1", description: "alice-internal-note", aliases: ["synthetic-alias"] }).ok, true);
  assert.equal(w.createDestination({ userId: "user_bob", orgId: "org_b" }, { name: "Bob Secret Board", url: "https://board.bob.example.test/" }).ok, true);
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

const PRIVATE = ["private-path-xyz", "view=1", "alice-internal-note", "synthetic-alias", "board.alice.example.test", "Bob Secret Board", "board.bob.example.test"];
const leaks = (text) => PRIVATE.filter((p) => text.includes(p));

test("a full turn: events arrive in order, the provider sees only the registry-minimized result, the client sees no private detail", async () => {
  provided = []; calls = 0;
  let handed;
  script = async function* (ctx) {
    handed = yield { type: "tool_call", id: "t1", name: "destination_list", args: {} };
    yield { type: "text_delta", text: "You have one board: " }; await sleep(30); yield { type: "text_delta", text: "Sales Board." }; yield { type: "done" };
  };
  const conv = await json(api(alice, "POST", "/api/conversations", { title: "Mobile test" }));
  const st = await openStream(alice, conv.id);
  assert.ok(await st.until((e) => e.type === "snapshot"));
  const sent = await api(alice, "POST", `/api/conversations/${conv.id}/messages`, { text: "What boards do I have?" });
  assert.equal(sent.status, 202);
  assert.equal((await sent.json()).processed, "pending");
  const done = await settle(conv.id);
  assert.ok(await st.until((e) => e.type === "turn" && e.active === false));
  st.close();
  // order: snapshot first; the turn becomes active before the tool row; the tool row exists before the assistant text completes; the turn ends last
  const types = st.events.map((e) => e.type === "message" ? `message:${e.message.role}:${e.message.status}` : e.type === "turn" ? `turn:${e.active}` : e.type);
  assert.equal(types[0], "snapshot");
  const at = (p) => types.findIndex((t) => p.test(t));
  assert.ok(at(/^turn:true/) < at(/^message:tool/), types.join(" "));
  assert.ok(at(/^message:tool/) < at(/^message:assistant:complete/), types.join(" "));
  assert.ok(at(/^message:assistant:complete/) < types.lastIndexOf("turn:false"), types.join(" "));
  // the tool row is an upsert by message id: never two rows for one call
  const toolIds = new Set(st.events.filter((e) => e.type === "message" && e.message.role === "tool").map((e) => e.message.id));
  assert.equal(toolIds.size, 1);
  // what the provider was handed: exactly the declared fields, nothing else
  const declared = Object.keys(TOOL_REGISTRY.find((e) => e.name === "destination_list").result.fields);
  assert.equal(handed.ok, true);
  assert.deepEqual(handed.value.map((d) => Object.keys(d)), [declared]);
  assert.deepEqual(handed.value.map((d) => d.name), ["Sales Board"]);
  // the provider was offered only the registry's chat surface, and no write tool
  assert.ok(provided[0].tools.every((n) => toolsOn("chat").includes(n)));
  assert.ok(!provided[0].tools.some((n) => TOOL_REGISTRY.find((e) => e.name === n).access === "write"));
  // the final answer reached the client, and no private detail or other tenant reached it on any path
  assert.equal(done.messages.at(-1).text, "You have one board: Sales Board.");
  assert.deepEqual(leaks(st.raw.join("\n") + JSON.stringify(done)), []);
  assert.ok(!/"url"|"ownerId"|"orgId"|sk-ant|authorization|bearer/i.test(st.raw.join("\n") + JSON.stringify(done)));
  t_diag(types);
});
const t_diag = (types) => console.log(`# EVENTS ${types.join(" > ")}`);

test("without consent nothing is sent and no tool runs; revoking mid-turn stops the provider's work and the next tool", async () => {
  provided = []; calls = 0;
  const conv = await json(api(alice, "POST", "/api/conversations"));
  const actor = { ...ALICE, clientId: "nexus-web", membershipId: memberId(ALICE.userId, ALICE.orgId) };
  assert.equal(s.consent.revoke(actor, { kind: "chat" }).ok, true);
  const r = await api(alice, "POST", `/api/conversations/${conv.id}/messages`, { text: "hello" });
  const body = await r.json();
  assert.equal(r.status, 201); assert.equal(body.processed, false); assert.equal(body.code, "consent_required");
  assert.equal(calls, 0, "the provider was never called");
  assert.equal(body.conversation.messages.at(0).status, "not_processed");
  // the person chooses again; then revokes while the provider is waiting
  allowChat(s.consent, "user_alice", "org_a");
  let aborted = false, ran = 0;
  script = async function* (ctx) {
    ctx.signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    await sleep(400);
    const r2 = yield { type: "tool_call", id: "t9", name: "destination_list", args: {} };
    ran++; yield { type: "text_delta", text: JSON.stringify(r2) }; yield { type: "done" };
  };
  const c2 = await json(api(alice, "POST", "/api/conversations"));
  assert.equal((await api(alice, "POST", `/api/conversations/${c2.id}/messages`, { text: "go" })).status, 202);
  await sleep(100);
  assert.equal(s.consent.revoke(actor, { kind: "chat" }).ok, true);
  const out = await settle(c2.id);
  assert.equal(aborted, true, "revoking aborted the provider request");
  assert.equal(out.messages.filter((m) => m.role === "tool").length, 0, "no tool ran after the revocation");
  assert.ok(out.messages.every((m) => !String(m.text).includes("Sales Board")));
  allowChat(s.consent, "user_alice", "org_a");
});

test("membership removal during an active turn stops it: provider aborted, no tool, the client gets only a short safe notice", async () => {
  s.members.add("user_dana|org_a"); s.store.setRole("user_dana", "org_a", "editor");
  allowChat(s.consent, "user_dana", "org_a");
  const dana = session({ user: "user_dana", org: "org_a" });
  let aborted = false, toolRan = false;
  script = async function* (ctx) {
    ctx.signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    await sleep(3000);
    toolRan = true; yield { type: "tool_call", id: "t1", name: "destination_list", args: {} }; yield { type: "done" };
  };
  const conv = await json(api(dana, "POST", "/api/conversations"));
  assert.equal((await api(dana, "POST", `/api/conversations/${conv.id}/messages`, { text: "go" })).status, 202);
  await sleep(150);
  s.members.delete("user_dana|org_a");
  for (let i = 0; i < 100 && !aborted; i++) await sleep(50);
  assert.equal(aborted, true, "the provider work was cancelled once the membership ended");
  assert.equal(toolRan, false);
  const after = await api(dana, "GET", `/api/conversations/${conv.id}`);
  assert.ok([401, 403, 404].includes(after.status), "a removed member can no longer read the conversation");
  assert.ok(!(await after.text()).includes("Sales Board"));
});

test("a provider failure and a client-side cancel give the client safe, short outcomes: no provider text, key or stack", async () => {
  script = async function* () { throw new Error("upstream said: key sk-ant-api03-SYNTHETICSECRET0123456789 at C:\\internal\\path\\file.mjs:12"); };
  const conv = await json(api(alice, "POST", "/api/conversations"));
  assert.equal((await api(alice, "POST", `/api/conversations/${conv.id}/messages`, { text: "hi" })).status, 202);
  const out = await settle(conv.id);
  const text = JSON.stringify(out);
  assert.ok(!/SYNTHETICSECRET|sk-ant|internal\\|\.mjs|upstream said/.test(text));
  assert.notEqual(out.messages.at(-1).status, "complete");
  // cancel: the response reports whether a turn was cancelled; the provider is aborted; a second cancel is a harmless no
  let sawAbort = false;
  script = async function* (ctx) { ctx.signal.addEventListener("abort", () => { sawAbort = true; }, { once: true }); await sleep(2000); yield { type: "done" }; };
  const c2 = await json(api(alice, "POST", "/api/conversations"));
  await api(alice, "POST", `/api/conversations/${c2.id}/messages`, { text: "slow" });
  await sleep(100);
  assert.deepEqual(await json(api(alice, "POST", `/api/conversations/${c2.id}/cancel`)), { cancelled: true });
  for (let i = 0; i < 60 && !sawAbort; i++) await sleep(25);
  assert.equal(sawAbort, true);
  assert.deepEqual(await json(api(alice, "POST", `/api/conversations/${c2.id}/cancel`)), { cancelled: false });
});

test("the mobile error contract: expired or missing sessions, other tenants, other people's conversations and bad requests", async () => {
  const conv = await json(api(alice, "POST", "/api/conversations"));
  const expired = sign(s.resource, { user: "user_alice", header: { typ: "JWT", cat: "cl_B7d4PD111AAA" }, claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: "org_a" }, exp: Math.floor(Date.now() / 1000) - 60 } });
  const table = [];
  const probe = async (label, token, method, path, body) => { const r = await api(token, method, path, body); const b = await r.text(); table.push([label, r.status, (() => { try { return JSON.parse(b).error ?? "-"; } catch { return "-"; } })()]); return { status: r.status, body: b, headers: r.headers }; };
  const none = await probe("no token", null, "GET", "/api/conversations");
  const old = await probe("expired token", expired, "GET", "/api/conversations");
  assert.equal(none.status, 401); assert.equal(old.status, 401);
  assert.match(none.headers.get("www-authenticate") ?? "", /Bearer/);
  const other = await probe("another tenant's conversation", bobT, "GET", `/api/conversations/${conv.id}`);
  assert.equal(other.status, 404); assert.ok(!other.body.includes(conv.id) || other.body.includes("not_found"));
  assert.equal((await probe("other tenant sends", bobT, "POST", `/api/conversations/${conv.id}/messages`, { text: "x" })).status, 404);
  assert.equal((await probe("other tenant cancels", bobT, "POST", `/api/conversations/${conv.id}/cancel`)).status, 404);
  assert.equal((await probe("other tenant opens stream", bobT, "GET", `/api/conversations/${conv.id}/events`)).status, 404);
  assert.equal((await probe("empty text", alice, "POST", `/api/conversations/${conv.id}/messages`, { text: "" })).status, 400);
  assert.equal((await probe("bad id", alice, "GET", "/api/conversations/not-an-id")).status, 404);
  assert.equal((await probe("wrong method", alice, "PATCH", `/api/conversations/${conv.id}`)).status, 405);
  const viewer = session({ user: "user_viewer", org: "org_a" }); s.store.setRole("user_viewer", "org_a", "viewer");
  assert.equal((await probe("viewer sends", viewer, "POST", `/api/conversations/${conv.id}/messages`, { text: "x" })).status, 403);
  console.log(`# CONTRACT ${JSON.stringify(table)}`);
  for (const [, , code] of table) assert.ok(code === "-" || /^[a-z_]{1,40}$/.test(code), "error codes are short fixed codes");
});

test("no second authorization system and no write exposure: the conversation tools come from the registry's chat surface", async () => {
  const { CHAT_TOOLS } = await import("../src/bridge.mjs");
  assert.deepEqual([...CHAT_TOOLS].sort(), [...toolsOn("chat")].sort());
  assert.ok(CHAT_TOOLS.every((n) => TOOL_REGISTRY.find((e) => e.name === n).access !== "write"));
});
