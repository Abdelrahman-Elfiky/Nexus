// In-flight replies and organization membership. Synthetic users, temporary folders, a scripted stand-in provider and a
// membership lookup the test controls: no Clerk, no provider, no network beyond this machine's loopback. The operator switch
// is a stub object, so no global or organization switch is turned on anywhere.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp, listen } from "../src/app.mjs";
import { createSessionVerifier, createVerifier, membershipIn } from "../src/auth.mjs";
import { admit } from "../src/authz.mjs";
import { createConsent } from "../src/consent.mjs";
import { ConversationStore } from "../src/conversations.mjs";
import { Store } from "../src/store.mjs";
import { TurnRunner } from "../src/turn.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, browserToken } from "./helpers.mjs";
import { folder, result, start, stopChildren } from "./store-process.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHILD = fileURLToPath(new URL("./store-child.mjs", import.meta.url));
const made = [];
after(() => { stopChildren(); for (const d of made) rmSync(d, { recursive: true, force: true }); });

const USER = "synthetic-user", ORG = "synthetic-org", OLD = "orgmem_first", NEW = "orgmem_second";
const stubSwitches = { stamp: () => "synthetic", on: () => true };
const TOOL = { type: "tool_call", id: "1", name: "destination_list", args: {} };
const text = (t) => ({ type: "text_delta", text: t });
const hang = (signal) => new Promise((res) => { if (signal.aborted) res(); else signal.addEventListener("abort", res, { once: true }); });

/** One conversation, one reply. `w.member` is what the lookup answers: an ID, null, an Error, "hang", or a function. */
function world(script, options = {}) {
  const dir = folder(); made.push(dir);
  const store = new Store(`${dir}/store.json`);
  store.setRole(USER, ORG, "editor");
  const chats = new ConversationStore(`${dir}/conversations.json`);
  const consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: stubSwitches });
  const actor = { userId: USER, orgId: ORG, clientId: "nexus-web", scopes: ["nexus:dashboards.read"], viaSession: true, role: "editor", membershipId: OLD };
  const give = (who = actor) => consent.grant(who, { kind: "chat", tier: "T0", revision: consent.describe(who, "chat").revision });
  assert.equal(give().ok, true);
  assert.equal(consent.grant(actor, { kind: "chat", tier: "T1", revision: consent.describe(actor, "chat").revision }).ok, true); // tools need T1
  const w = { dir, store, chats, consent, actor, give, member: OLD, lookups: 0, results: [], requests: 0, toolCalls: 0 };
  const membership = async (a) => {
    w.lookups++;
    const answer = typeof w.member === "function" ? await w.member() : w.member;
    if (answer === "hang") return new Promise(() => {});
    if (answer instanceof Error) throw answer;
    consent.membership(a.userId, a.orgId, answer); // as createApp does with every answer
    return answer;
  };
  const provider = { name: "stand-in", test: true, async *send(ctx) { w.requests++; yield* script(w, ctx); } };
  const tools = { list: () => [{ name: "destination_list", description: "", inputSchema: {} }], call: async () => { w.toolCalls++; await w.duringTool?.(); return { ok: true, value: [{ secretRow: "ROWDATA" }] }; } };
  w.runner = new TurnRunner({ chats, provider, store, membership, toolsFor: () => tools, batchMs: 0, watchMs: 100000, lookupTimeoutMs: 150, ...options });
  const conv = chats.create(actor).value;
  const question = chats.append(conv.id, { role: "user", text: "synthetic question", status: "saved" }).value;
  const guard = consent.chatTurn(actor);
  guard.remember(question.id);
  w.id = conv.id; w.guard = guard;
  w.start = () => w.runner.start({ actor, conversation: chats.get(conv.id), guard });
  w.finish = async () => { for (let i = 0; i < 1000 && w.runner.isActive(conv.id); i++) await sleep(10); assert.equal(w.runner.isActive(conv.id), false, "the reply ended"); return w; };
  w.run = async () => { assert.deepEqual(w.start(), { ok: true }); return w.finish(); };
  w.messages = () => chats.get(conv.id).messages;
  w.reply = () => w.messages().find((m) => m.role === "assistant");
  w.stored = () => JSON.stringify(w.messages());
  w.reusable = () => !!w.reply() && guard.eligible(w.reply().id);
  w.granted = () => consent.describe(actor, "chat").active;
  return w;
}

test("1. removed before the first request: the provider is never asked", async () => {
  const w = world(async function* () { yield text("NEVER"); });
  w.member = null;
  await w.run();
  assert.equal(w.requests, 0);
  assert.equal(w.messages().length, 1, "nothing new was saved");
  assert.equal(w.granted(), false);
});

test("2. removed between two pieces of text: the second is neither saved nor shown", async () => {
  const shown = [];
  const w = world(async function* (w) { yield text("[first]"); w.member = null; yield text("[SECOND]"); yield { type: "done" }; });
  w.chats.subscribe(w.id, (e) => shown.push(JSON.stringify(e)));
  await w.run();
  assert.equal(w.reply().text, "[first]");
  assert.equal(w.reply().status, "cancelled");
  assert.ok(!w.stored().includes("SECOND") && !shown.join().includes("SECOND"));
  assert.ok(shown.some((e) => e.includes("not_authorized")), "open live streams are told to close");
  assert.equal(w.reusable(), false);
  assert.equal(w.granted(), false);
});

test("buffering: text is neither stored nor emitted until a lookup begun after it arrived succeeds", async () => {
  let allow;
  const w = world(async function* (w) { w.member = () => new Promise((r) => { allow = () => r(OLD); }); yield text("HELD"); yield { type: "done" }; }, { lookupTimeoutMs: 5000 });
  const shown = [];
  w.chats.subscribe(w.id, (e) => shown.push(JSON.stringify(e)));
  assert.deepEqual(w.start(), { ok: true });
  for (let i = 0; i < 200 && !allow; i++) await sleep(5);
  await sleep(100);
  assert.ok(!w.stored().includes("HELD") && !shown.join().includes("HELD"), "unverified text is nowhere");
  w.member = OLD; allow();
  await w.finish();
  assert.equal(w.reply().text, "HELD");
});

test("3. removed during a tool: no result is saved or handed back, and no further request or tool", async () => {
  const w = world(async function* (w) { w.results.push(yield TOOL); w.results.push(yield { ...TOOL, id: "2" }); yield text("NEVER"); });
  w.duringTool = () => { w.member = null; };
  await w.run();
  assert.equal(w.toolCalls, 1);
  assert.deepEqual(w.results, [], "the provider got nothing");
  const row = w.messages().find((m) => m.role === "tool");
  assert.deepEqual([row.status, row.text], ["unconfirmed", "destination_list: outcome unknown (reply stopped)"]);
  assert.ok(!w.stored().includes("items") && !w.stored().includes("ROWDATA") && !w.stored().includes("NEVER"));
  assert.equal(w.guard.eligible(row.id), false);
  assert.equal(w.granted(), false);
});

test("a tool is not run when membership is already gone at the request for it", async () => {
  const w = world(async function* (w) { w.member = null; yield TOOL; });
  await w.run();
  assert.equal(w.toolCalls, 0);
  assert.equal(w.messages().length, 1);
});

test("4. a quiet provider: the watcher notices the removal and stops the reply", async () => {
  let gate;
  const w = world(async function* (w, ctx) { yield text("[first]"); gate = ctx.gate; w.member = null; await hang(ctx.signal); }, { watchMs: 30 });
  await w.run();
  assert.equal(w.reply().status, "cancelled");
  assert.equal(gate("{}"), false);
  assert.equal(w.granted(), false);
});

test("5. removed just before completion: not complete and not reusable", async () => {
  const w = world(async function* (w) { yield text("[all of it]"); w.member = null; yield { type: "done" }; });
  await w.run();
  assert.equal(w.reply().status, "cancelled");
  assert.equal(w.reusable(), false);
});

test("6. the gate refuses a confirmation that is too old", async () => {
  const seen = [];
  const w = world(async function* (w, ctx) { seen.push(ctx.gate("{}")); await sleep(120); seen.push(ctx.gate("{}")); yield { type: "done" }; }, { freshMs: 60 });
  await w.run();
  assert.deepEqual(seen, [true, false]);
});

for (const [name, answer] of [["error", new Error("synthetic outage")], ["timeout", "hang"], ["no identity", true]]) {
  test(`7. lookup ${name}: the reply stops, saves nothing new, keeps the grant and never resumes`, async () => {
    const w = world(async function* (w) { yield text("[first]"); w.member = answer; yield text("[SECOND]"); yield TOOL; });
    await w.run();
    const after = w.stored(), lookups = w.lookups;
    assert.equal(w.reply().text, "[first]");
    assert.equal(w.reply().status, "cancelled");
    assert.equal(w.toolCalls, 0);
    assert.equal(w.reusable(), false);
    assert.equal(w.granted(), true);
    w.member = OLD;
    await sleep(200);
    assert.equal(w.stored(), after, "recovery changes nothing");
    assert.equal(w.requests, 1);
    assert.equal(w.lookups, lookups);
  });
}

test("8. removed and added again: the old grant ends and fresh consent is needed", async () => {
  const w = world(async function* (w) { yield text("[first]"); w.member = NEW; yield text("[SECOND]"); });
  await w.run();
  assert.equal(w.reply().text, "[first]");
  const again = { ...w.actor, membershipId: NEW };
  assert.equal(w.consent.chatTurn(again), null);
  assert.equal(w.consent.chatTurn(w.actor), null);
  assert.equal(w.give(again).ok, true);
  assert.equal(w.consent.chatTurn(again).eligible(w.messages()[0].id), false, "earlier messages are not sent under the new grant");
  assert.equal(w.consent.chatTurn(w.actor), null, "and the old membership cannot use it");
});

test("membership identity: no ID means no grant, MCP grants are bound too, and a principal cannot bring its own", async () => {
  const w = world(async function* () {});
  assert.equal(w.consent.grant({ ...w.actor, membershipId: null }, { kind: "chat", tier: "T0", revision: w.consent.describe(w.actor, "chat").revision }).reason, "membership_unknown");
  const client = { ...w.actor, clientId: "client_test" };
  const guard = w.consent.mcpGuard(client);
  for (const tier of ["T0", "T1"]) assert.equal(w.consent.grant(client, { kind: "mcp", clientId: "client_test", tier, revision: w.consent.describe(client, "mcp", "client_test").revision }).ok, true);
  assert.ok(guard.check("destination_list"));
  assert.equal(w.consent.mcpGuard({ ...client, membershipId: NEW }).check("destination_list"), null);
  w.consent.membership(USER, ORG, NEW);
  assert.equal(guard.check("destination_list"), null);
  const forged = await admit({ ...w.actor, membershipId: "orgmem_forged" }, { store: w.store, isMember: async () => true });
  assert.equal(forged.actor.membershipId, null);
  const list = (data, totalCount = data.length) => ({ data, totalCount });
  assert.equal(membershipIn(list([{ id: OLD, organization: { id: ORG } }]), ORG), OLD);
  assert.equal(membershipIn(list([{ organization: { id: ORG } }]), ORG), true);
  assert.equal(membershipIn(list([]), ORG), null);
  assert.throws(() => membershipIn(list([], 101), ORG), /incomplete/);
});

for (const [change, args] of [["demotion", ["demote"]], ["disconnect", ["disconnect", "nexus-web"]]]) {
  test(`9. ${change} by another process between the lookup and the write: nothing is saved`, async () => {
    const w = world(async function* (w) {
      yield text("[first]");
      w.member = () => { w.member = OLD; const [mode, arg = ""] = args; execFileSync(process.execPath, ["--no-warnings", CHILD, mode, w.dir, arg]); return OLD; };
      yield text("[SECOND]");
      yield { type: "done" };
    }, { lookupTimeoutMs: 20000 });
    await w.run();
    assert.equal(w.reply().text, "[first]");
    assert.equal(w.reply().status, "cancelled");
    assert.equal(w.reusable(), false);
  });
}

test("10. a long streamed reply does not delay or lose another process's disconnect", async () => {
  let child, took;
  const w = world(async function* (w) {
    for (let i = 0; i < 2000 && !(child?.exited()); i++) {
      if (i === 5) { const t = Date.now(); child = start(["disconnect", w.dir, "nexus-web"]); child.done.then(() => { took = Date.now() - t; }); }
      yield text("x"); await sleep(1);
    }
  });
  await w.run();
  await result(child);
  assert.ok(took < 5000, `the other process took ${took} ms`);
  assert.equal(w.store.isRevoked(USER, "nexus-web"), true);
  assert.equal(w.reply().status, "cancelled");
});

test("writes by other requests during a reply are all kept", async () => {
  const w = world(async function* () { for (let i = 0; i < 20; i++) { yield text("y"); await sleep(1); } yield { type: "done" }; });
  assert.deepEqual(w.start(), { ok: true });
  for (let i = 0; i < 10; i++) await w.store.authorized(async () => w.actor, () => { w.store.change((d) => { d.seeded[`other${i}`] = true; }); return { ok: true }; });
  await w.finish();
  assert.equal(w.reply().text, "y".repeat(20));
  assert.equal(Object.keys(w.store.read().seeded).length, 10);
});

test("11. a current member's reply, with a tool, completes unchanged and is reusable", async () => {
  const w = world(async function* (w) { yield text("Hel"); w.results.push(yield TOOL); yield text("lo"); yield { type: "done" }; }, { batchMs: 1000 });
  await w.run();
  assert.deepEqual([w.reply().text, w.reply().status], ["Hello", "complete"]);
  assert.equal(w.results[0].ok, true);
  assert.equal(w.reusable(), true);
  assert.equal(w.granted(), true);
});

test("cancel keeps held text only for a confirmed member", async () => {
  for (const [member, expected] of [[OLD, "ab"], [null, "a"], [new Error("down"), "a"]]) {
    let w;
    w = world(async function* (w, ctx) { yield text("a"); yield text("b"); await hang(ctx.signal); }, { batchMs: 60000 });
    assert.deepEqual(w.start(), { ok: true });
    await sleep(150);
    assert.equal(w.reply().text, "a", "the second piece is still held");
    w.member = member;
    w.runner.cancel(w.id);
    await w.finish();
    assert.equal(w.reply().text, expected);
    assert.equal(w.reply().status, "cancelled");
  }
});

test("through the server: removal and re-adding leaves sharing off until the person chooses again", async () => {
  const dir = folder(); made.push(dir); mkdirSync(dir, { recursive: true });
  const store = new Store(`${dir}/store.json`);
  store.setRole("user_alice", "org_a", "editor");
  const resource = "http://localhost:18962/mcp", origin = new URL(resource).origin;
  const consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: stubSwitches });
  let member = OLD, requests = 0;
  const provider = { name: "stand-in", test: true, async *send() { requests++; yield text("ok"); yield { type: "done" }; } };
  const close = await listen(createApp({ verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    verifySession: createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin, jwtKey: KEY.publicKey }), publishableKey: PK, isMember: async () => member, store, issuer: ISSUER, resource, consent, provider }), 18962);
  try {
    const api = async (method, path, body) => { const res = await fetch(origin + path, { method, headers: { authorization: `Bearer ${browserToken(resource)}`, origin, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json() }; };
    const agree = async () => api("POST", "/api/consent", { kind: "chat", tier: "T0", revision: (await api("GET", "/api/consent")).body.chat.revision });
    assert.equal((await agree()).status, 200);
    const id = (await api("POST", "/api/conversations", {})).body.id;
    const say = () => api("POST", `/api/conversations/${id}/messages`, { text: "synthetic" });
    assert.equal((await say()).status, 202);
    for (let i = 0; i < 200 && (await api("GET", `/api/conversations/${id}`)).body.turn.active; i++) await sleep(10);
    member = null;
    assert.equal((await api("GET", `/api/conversations/${id}`)).status, 403);
    member = NEW;
    const held = await say();
    assert.deepEqual([held.status, held.body.code], [201, "consent_required"]);
    assert.equal(requests, 1);
    assert.equal((await api("GET", "/api/consent")).body.chat.active, false);
    member = true; // a member, but Clerk named no membership: nothing can be granted
    assert.equal((await agree()).body.error, "membership_unknown");
  } finally { await close(); }
});
