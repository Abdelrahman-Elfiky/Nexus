// OFFLINE: the real Anthropic adapter, pointed at a LOCAL fake, running as the provider of the REAL Nexus stack (authorization, hub, bridge,
// turn runner, conversation store, streams). Nothing here contacts Anthropic; the provider is flagged as a loopback test double, so every
// assistant message carries the TEST label, never "Claude (API)".
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sign, start, allowChat, approvePending } from "./helpers.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { createToolBridge, CHAT_TOOLS } from "../src/bridge.mjs";
import { admit } from "../src/authz.mjs";
import { TEST_LABEL } from "../src/provider.mjs";
import { createAnthropicProvider } from "../src/providers/anthropic.mjs";
import { message, startFake, respond, text, toolUse } from "./fake-anthropic.mjs";

const KEY = "sk-ant-dummy-key-for-local-tests-0000";
const TAB = "A".repeat(22);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let s, origin, hub, fake, alice, bobT, boundTab = TAB, callTimeoutMs = 20000;
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body) => fetch(new URL(path, s.resource), { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), origin }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (p) => (await p).json();
const commands = [];
function tab(user, org, tabId, answer) {
  const who = { userId: user, orgId: org, tabId };
  hub.connect(who, { send(e) { if (e.type !== "command") return; commands.push(e); if (answer === null) return; setTimeout(() => hub.ack(who, e.id, { ok: true, view: e.command === "open" ? "destination" : "home", ...(e.command === "open" ? { destinationId: e.destinationId, frame: "loaded" } : {}), rendered: true }), 10); }, close() {} }, { closeAt: Date.now() + 120000 });
}
const newConv = async (token = alice) => { const c = await json(api(token, "POST", "/api/conversations")); await api(token, "PUT", `/api/conversations/${c.id}/binding`, { tabId: TAB }); return c; };
const say = (token, id, t) => api(token, "POST", `/api/conversations/${id}/messages`, { text: t });
const settle = async (token, id) => { for (let i = 0; i < 300; i++) { const c = await json(api(token, "GET", `/api/conversations/${id}`)); await approvePending(s.resource, token, c); if (!c.turn.active && c.messages.some((m) => m.role === "assistant")) return c; await sleep(30); } throw new Error("turn did not settle"); };
const toolRows = (c) => c.messages.filter((m) => m.role === "tool").map((m) => [m.tool, m.status]);
const mkDest = async (token, name, url) => json(api(token, "POST", "/api/destinations", { name, url }));
const resultsIn = (req) => req.body.messages.at(-1).content.filter((b) => b.type === "tool_result").map((b) => ({ id: b.tool_use_id, error: b.is_error, body: JSON.parse(b.content) }));

before(async () => {
  fake = await startFake();
  hub = new SessionHub({ commandTtlMs: 5000 });
  const provider = createAnthropicProvider({ apiKey: KEY, model: "test-model-name", baseUrl: fake.url });
  const chat = { provider, turnTimeoutMs: 8000, streamBeatMs: 100,
    chatToolsFor: (actor) => createToolBridge({ actor, store: s.store, hub, tabId: () => boundTab, callTimeoutMs,
      recheck: async () => { const a = await admit(actor, { store: s.store, isMember: async (u, o) => s.members.has(`${u}|${o}`) }); return a.ok ? a.actor : null; } }) };
  s = await start(18920, { hub, chat });
  origin = new URL(s.resource).origin;
  allowChat(s.consent); allowChat(s.consent, "user_bob", "org_b");
  alice = session({ user: "user_alice", org: "org_a" }); bobT = session({ user: "user_bob", org: "org_b" });
});
after(async () => { hub.close(); await fake.close(); await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("end to end: text and tools through the real stack, tenant isolation, the TEST label, and history carried into the next request", async () => {
  const mine = await mkDest(alice, "Sales Board", "https://sales.example.com/dash");
  await mkDest(bobT, "Bob Secret", "https://bob.example.com/");
  tab("user_alice", "org_a", TAB); commands.length = 0; fake.requests.length = 0;
  fake.set((_r, res, n) => respond(res, n === 1
    ? message({ stop: "tool_use", blocks: [text("Checking. "), toolUse("t1", "destination_list"), toolUse("t2", "destination_open", JSON.stringify({ destinationId: mine.id }))] })
    : message({ blocks: [text("Opened ", "the board.")] })));
  const conv = await newConv();
  assert.equal((await say(alice, conv.id, "Open the sales board")).status, 202);
  const done = await settle(alice, conv.id);
  assert.deepEqual(toolRows(done), [["destination_list", "ok"], ["destination_open", "ok"]]);
  const reply = done.messages.filter((m) => m.role === "assistant").map((m) => m.text).join("");
  assert.match(reply, /Checking\. .*Opened the board\./s);
  assert.ok(done.messages.filter((m) => m.role === "assistant").every((m) => m.provider === TEST_LABEL), "a loopback double is never labelled Claude (API)");
  assert.equal(commands.length, 1); assert.equal(commands[0].destinationId, mine.id, "one navigation, to the bound tab");
  const sentBack = JSON.stringify(fake.requests.map((r) => r.body));
  assert.ok(sentBack.includes("Sales Board"), "the caller's own destination reached the provider"); assert.ok(!sentBack.includes("Bob Secret") && !sentBack.includes("bob.example.com"), "another organization's data never leaves the tenant");
  assert.deepEqual(fake.requests[0].body.tools.map((t) => t.name).sort(), ["destination_list", "destination_open", "nexus_status", "schema_get"], "exactly the consented tools are offered (R1: plus the static schema, which names no source or field)");
  for (const banned of ["create_dashboard", "update_dashboard", "workspace_create", "workspace_update", "whoami"]) assert.ok(!fake.requests[0].body.tools.some((t) => t.name === banned), banned);
  assert.ok(fake.requests[0].body.metadata.user_id.match(/^[0-9a-f]{32}$/) && !fake.requests[0].body.metadata.user_id.includes("alice"), "an opaque subject, not the user id");
  // second turn in the same conversation: earlier turns and tool outcomes are in the next request
  fake.requests.length = 0; fake.set((_r, res) => respond(res, message({ blocks: [text("Yes.")] })));
  await say(alice, conv.id, "And what did you do?"); await sleep(50);
  for (let i = 0; i < 100 && !fake.requests.length; i++) await sleep(30);
  const hist = JSON.stringify(fake.requests[0].body.messages);
  assert.match(hist, /Open the sales board/); assert.match(hist, /Opened the board/); assert.match(hist, /Nexus record, written by Nexus/); assert.match(hist, /destination_open: ok/);
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});

test("tool authorization: unlisted, identity and cross-tenant calls are refused and reported to the model as errors; nothing runs", async () => {
  const theirs = (await json(api(bobT, "GET", "/api/destinations"))).destinations?.[0] ?? (await mkDest(bobT, "Bob Two", "https://bob2.example.com/"));
  tab("user_alice", "org_a", TAB); commands.length = 0; fake.requests.length = 0;
  fake.set((_r, res, n) => respond(res, n === 1
    ? message({ stop: "tool_use", blocks: [toolUse("a", "create_dashboard", "{\"title\":\"x\"}"), toolUse("b", "whoami"), toolUse("c", "destination_open", JSON.stringify({ destinationId: theirs.id })), toolUse("d", "destination_open", "{\"url\":\"https://evil.example\"}")] })
    : message({ blocks: [text("I could not do that.")] })));
  const conv = await newConv(); await say(alice, conv.id, "do things");
  const done = await settle(alice, conv.id);
  const got = resultsIn(fake.requests[1]);
  assert.deepEqual(got.map((g) => g.error), [true, true, true, true]);
  assert.deepEqual(got.map((g) => g.body.error).slice(0, 2), ["unknown_tool", "unknown_tool"]);
  assert.equal(commands.length, 0, "no command reached any tab"); assert.equal(done.messages.at(-1).status, "complete");
  assert.ok(!JSON.stringify(fake.requests[1].body).includes("bob2.example.com"));
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});

test("unknown outcome: the model is told in words; repeating the same action is blocked and runs nothing again", async () => {
  const d = await mkDest(alice, "Slow Site", "https://slow.example.com/");
  tab("user_alice", "org_a", TAB, null); commands.length = 0; fake.requests.length = 0; callTimeoutMs = 200;
  try {
    const args = JSON.stringify({ destinationId: d.id });
    fake.set((_r, res, n) => respond(res, n === 1 ? message({ stop: "tool_use", blocks: [toolUse("u1", "destination_open", args)] })
      : n === 2 ? message({ stop: "tool_use", blocks: [toolUse("u2", "destination_open", args), toolUse("u1", "destination_open", args)] }) : message({ blocks: [text("Please check the tab.")] })));
    const conv = await newConv(); await say(alice, conv.id, "open slow");
    const done = await settle(alice, conv.id);
    const first = resultsIn(fake.requests[1])[0].body;
    assert.deepEqual([first.error, first.outcomeUnknown], ["tool_timeout", true]); assert.match(first.note, /do not repeat it/i);
    const second = resultsIn(fake.requests[2]);
    assert.deepEqual(second.map((r) => [r.id, r.body.error ?? "ok", !!r.body.outcomeUnknown]), [["u2", "replay_blocked", true], ["u1", "tool_timeout", true]], "same action, new id: blocked; same id: first result returned");
    assert.equal(commands.length, 1, "the command was sent exactly once"); assert.ok(second[1].body.duplicate);
    assert.equal(done.messages.filter((m) => m.role === "assistant").at(-1).text.includes("check the tab"), true);
    assert.ok(toolRows(done).some(([, st]) => st === "unconfirmed"));
  } finally { callTimeoutMs = 20000; hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB }); }
});

test("cancellation reaches the provider connection; a provider error ends the turn with a safe stored message", async () => {
  tab("user_alice", "org_a", TAB); fake.requests.length = 0;
  fake.set((_r, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("event: ping\ndata: {\"type\":\"ping\"}\n\n"); /* never ends */ });
  const conv = await newConv(); await say(alice, conv.id, "hang");
  for (let i = 0; i < 100 && !fake.requests.length; i++) await sleep(20);
  assert.deepEqual(await json(api(alice, "POST", `/api/conversations/${conv.id}/cancel`)), { cancelled: true });
  const c = await settle(alice, conv.id).catch(async () => json(api(alice, "GET", `/api/conversations/${conv.id}`)));
  assert.equal(c.turn.active, false);
  for (let i = 0; i < 60 && !fake.requests[0].closed; i++) await sleep(25);
  assert.ok(fake.requests[0].closed, "the upstream request was closed on cancel");
  // rate limit with a hostile body
  fake.set((_r, res) => { res.writeHead(429, { "content-type": "application/json" }); res.end("{\"error\":{\"message\":\"SENTINEL-UPSTREAM <script>\"}}"); });
  const c2 = await newConv(); await say(alice, c2.id, "SENTINEL-PROMPT-RL");
  const d2 = await settle(alice, c2.id);
  const last = d2.messages.at(-1);
  assert.equal(last.status, "error"); assert.ok(!JSON.stringify(d2).includes("SENTINEL-UPSTREAM") && !JSON.stringify(d2).includes(KEY), "nothing from the provider body or the key is stored");
  assert.ok(!JSON.stringify(s.logs).includes("SENTINEL-UPSTREAM") && !JSON.stringify(s.logs).includes(KEY) && !JSON.stringify(s.logs).includes("SENTINEL-PROMPT-RL"), "server logs hold no key, prompt or provider body");
  hub.disconnect({ userId: "user_alice", orgId: "org_a", tabId: TAB });
});
