// OFFLINE behavior tests of the consent boundary. The provider is a test double or a LOCAL fake; nothing contacts Anthropic.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { ROOT } from "../src/config.mjs";
import { createConsent, providerIdentityKey } from "../src/consent.mjs";
import { createSwitches } from "../src/switches.mjs";
import { createAudit } from "../src/audit.mjs";
import { acquireInstanceLock } from "../src/instance-lock.mjs";
import { hasSecret, minimizeResult } from "../src/content.mjs";
import { createToolBridge } from "../src/bridge.mjs";
import { admit } from "../src/authz.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { Store } from "../src/store.mjs";
import { createAnthropicProvider } from "../src/providers/anthropic.mjs";
import { message, respond, startFake, text, toolUse } from "./fake-anthropic.mjs";
import { memberId, TEST_IDENTITY, allowChat, allowMcp, enableOrg, rpc, sign, start, tool, editors } from "./helpers.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = "sk-ant-api03-abcdefghijklmnop";
const dirs = [];
const tmp = () => { mkdirSync(`${ROOT}.state`, { recursive: true }); const d = mkdtempSync(`${ROOT}.state/test-consent-`); dirs.push(d); return d; };
const ALICE = { userId: "user_alice", orgId: "org_a", clientId: "nexus-web", membershipId: memberId("user_alice", "org_a") };
const CLIENT = { userId: "user_alice", orgId: "org_a", clientId: "client_test", membershipId: memberId("user_alice", "org_a") };

/** A consent service on its own folder, with switchable lock, clock, provider identity and audit. */
function service({ dir = tmp(), enable = true } = {}) {
  const state = { time: Date.now(), lock: true, identity: { ...TEST_IDENTITY }, auditOk: true };
  const store = new Store(`${dir}/store.json`);
  editors(store);
  const real = createAudit(`${dir}/audit.jsonl`);
  const audit = { append: (e, f) => state.auditOk && real.append(e, f) };
  const switches = createSwitches(`${dir}/switches.json`, { audit, now: () => state.time });
  const consent = createConsent({ store, lock: { held: () => state.lock }, providerIdentity: () => state.identity, now: () => state.time, audit, switches });
  if (enable) enableOrg(consent);
  const revision = (kind = "chat", actor = ALICE) => consent.describe(actor, kind, actor.clientId)?.revision;
  const give = (tier, kind = "chat", actor = ALICE) => consent.grant(actor, { kind, clientId: actor.clientId, tier, revision: revision(kind, actor) });
  return { dir, state, store, consent, switches, revision, give };
}

test("default OFF: no grant, and nothing to send with", () => {
  const s = service({ enable: false });
  assert.equal(s.consent.chatTurn(ALICE), null);
  assert.equal(s.consent.describe(ALICE, "chat").active, false);
  assert.deepEqual(s.give("T0"), { ok: false, reason: "organization_off" });
});

test("grants: T0 and T1 are separate choices, T1 needs T0, T2 to T5 and unknown recipients are refused", () => {
  const s = service();
  assert.equal(s.give("T1").reason, "t0_required");
  for (const tier of ["T2", "T3", "T4", "T5", "T9", undefined]) assert.equal(s.give(tier).reason, "tier_unavailable", String(tier));
  assert.equal(s.give("T0").ok, true);
  assert.equal(s.consent.chatTurn(ALICE).allows("destination_list"), false, "T0 offers no tool");
  assert.equal(s.give("T1").ok, true);
  const g = s.consent.chatTurn(ALICE);
  assert.equal(g.allows("destination_list"), true);
  for (const t of ["list_dashboards", "get_dashboard", "source_query", "source_describe", "workspace_home", "create_dashboard", "whoami"]) assert.equal(g.allows(t), false, t);
  for (const t of ["schema_get", "propose_dashboard"]) assert.equal(g.allows(t), true, `${t}: R1 offers the static schema and the pending-only proposal at T1`);
  for (const clientId of ["unknown", "nexus-web", "never-seen", "", undefined]) {
    const actor = { ...CLIENT, clientId };
    s.consent.mcpGuard(clientId === "never-seen" ? CLIENT : actor);
    assert.equal(s.consent.grant(actor, { kind: "mcp", clientId, tier: "T0", revision: "x" }).reason, "unknown_recipient", String(clientId));
  }
});

test("chat consent does not authorize MCP, MCP consent does not authorize chat, and another tenant has nothing", () => {
  const s = service();
  s.consent.mcpGuard(CLIENT);
  assert.equal(s.give("T0").ok, true); assert.equal(s.give("T1").ok, true);
  assert.equal(s.consent.mcpGuard(CLIENT).check("destination_list"), null);
  assert.equal(s.consent.revoke(ALICE, { kind: "chat" }).ok, true);
  assert.equal(s.give("T0", "mcp", CLIENT).ok, true); assert.equal(s.give("T1", "mcp", CLIENT).ok, true);
  assert.equal(s.consent.chatTurn(ALICE), null);
  assert.ok(s.consent.mcpGuard(CLIENT).check("destination_list"));
  assert.equal(s.consent.mcpGuard({ ...CLIENT, clientId: "other_client" }).check("destination_list"), null);
  assert.equal(s.consent.mcpGuard({ ...CLIENT, orgId: "org_b" }).check("destination_list"), null);
  assert.equal(s.consent.mcpGuard({ ...CLIENT, userId: "user_bob" }).check("destination_list"), null);
});

test("what ends a grant: restart, expiry, disconnect (and reconnect), switches, provider identity, lost lock; none of them restores", () => {
  const cases = {
    expiry: (s) => { s.state.time += 9 * 3600 * 1000; },
    clockBack: (s) => { s.state.time -= 1000; },
    disconnectReconnect: (s) => { s.store.setRevoked("user_alice", "nexus-web", true); s.store.setRevoked("user_alice", "nexus-web", false); },
    orgOffOn: (s) => { s.switches.disableOrg("org_a"); enableOrg(s.consent); },
    globalOffOn: (s) => { s.switches.setGlobal(false); s.switches.setGlobal(true); },
    switchFileMalformed: (s) => { writeFileSync(`${s.dir}/switches.json`, "{"); },
    providerModel: (s) => { s.state.identity = { ...TEST_IDENTITY, model: "another-model" }; },
    providerAccount: (s) => { s.state.identity = { ...TEST_IDENTITY, account: "another-account" }; },
    providerGone: (s) => { s.state.identity = null; },
    roleLowered: (s) => { s.store.setRole("user_alice", "org_a", "viewer"); },
    lock: (s) => { s.state.lock = false; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const s = service();
    assert.equal(s.give("T0").ok, true, name);
    const g = s.consent.chatTurn(ALICE);
    g.remember("m_1");
    change(s);
    assert.equal(g.alive(), false, name);
    assert.equal(g.gate("{}"), false, name);
    assert.equal(s.consent.chatTurn(ALICE), null, name);
  }
  // restart: a new process sees the same files and has no grant
  const first = service(); first.give("T0");
  const again = service({ dir: first.dir, enable: false });
  assert.equal(again.consent.chatTurn(ALICE), null);
  assert.equal(again.consent.describe(ALICE, "chat").active, false);
});

test("switch file: expired, over-long or hand-damaged means off", () => {
  const dir = tmp(), path = `${dir}/switches.json`;
  const sw = createSwitches(path, { audit: { append: () => true } });
  assert.equal(sw.on("org_a"), false, "missing");
  const put = (d) => writeFileSync(path, typeof d === "string" ? d : JSON.stringify(d));
  const t = Date.now(), good = { version: 1, global: true, globalStamp: "g", orgs: { org_a: { enabledAt: t - 1000, expiresAt: t + 1000000, stamp: "s" } } };
  put(good); assert.equal(sw.on("org_a"), true); assert.equal(sw.on("org_b"), false); assert.equal(sw.on("__proto__"), false);
  for (const bad of ["", "[]", "null", { ...good, global: "true" }, { ...good, version: 2 }, { ...good, extra: 1 },
    { ...good, orgs: { org_a: { enabledAt: t - 1000, expiresAt: t - 1, stamp: "s" } } },
    { ...good, orgs: { org_a: { enabledAt: t - 1000, expiresAt: t + 90 * 86400000, stamp: "s" } } },
    { ...good, orgs: { org_a: { enabledAt: t + 3600000, expiresAt: t + 7200000, stamp: "s" } } }]) { put(bad); assert.equal(sw.on("org_a"), false, JSON.stringify(bad)); }
  const failing = createSwitches(`${dir}/other.json`, { audit: { append: () => false } });
  assert.equal(failing.setGlobal(true), false); assert.equal(failing.enableOrg("org_a", 1), false); assert.equal(failing.on("org_a"), false, "nothing is switched on without an audit line");
});

test("stale requests never create or recreate a grant", () => {
  const s = service();
  const old = s.revision();
  assert.equal(s.give("T0").ok, true);
  assert.equal(s.consent.grant(ALICE, { kind: "chat", tier: "T0", revision: old }).reason, "stale");
  const beforeRevoke = s.revision();
  s.consent.revoke(ALICE, { kind: "chat" });
  assert.equal(s.consent.grant(ALICE, { kind: "chat", tier: "T0", revision: beforeRevoke }).reason, "stale");
  const afterRevoke = s.revision();
  s.consent.revoke(ALICE, { kind: "chat" }); // revoking with nothing active still cancels a prepared request
  assert.equal(s.consent.grant(ALICE, { kind: "chat", tier: "T0", revision: afterRevoke }).reason, "stale");
  assert.equal(s.consent.chatTurn(ALICE), null);
});

test("a replacement grant starts with no visible messages, and an old handle cannot add to it", () => {
  const s = service(); s.give("T0");
  const old = s.consent.chatTurn(ALICE); old.remember("m_1");
  s.give("T1");
  const fresh = s.consent.chatTurn(ALICE);
  old.remember("m_2");
  assert.deepEqual([fresh.eligible("m_1"), fresh.eligible("m_2"), old.alive()], [false, false, false]);
});

test("audit failure: no grant without it; a revocation still denies, is not reported as success, and blocks that person", () => {
  const s = service();
  s.state.auditOk = false;
  assert.equal(s.give("T0").reason, "audit_unavailable");
  assert.equal(s.consent.chatTurn(ALICE), null);
  s.state.auditOk = true; s.give("T0");
  s.state.auditOk = false;
  assert.deepEqual(s.consent.revoke(ALICE, { kind: "chat" }), { ok: false, reason: "audit_failed" });
  assert.equal(s.consent.chatTurn(ALICE), null);
  s.state.auditOk = true;
  assert.equal(s.give("T0").reason, "blocked_until_restart");
});

test("revocation works while the organization is off, and the audit holds only fixed metadata", () => {
  const s = service(); s.give("T0");
  s.switches.disableOrg("org_a");
  assert.equal(s.consent.revoke(ALICE, { kind: "chat" }).ok, true);
  const lines = readFileSync(`${s.dir}/audit.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.event), ["global_on", "org_enable", "grant", "org_disable", "revoke"]);
  for (const l of lines) assert.ok(Object.keys(l).every((k) => ["ts", "event", "user", "org", "client", "tier", "policy"].includes(k)));
});

test("provider identity needs every field from the server", () => {
  assert.ok(providerIdentityKey(TEST_IDENTITY));
  for (const bad of [null, {}, { ...TEST_IDENTITY, account: "" }, { ...TEST_IDENTITY, extra: "x" }, { vendor: "Claude" }]) assert.equal(providerIdentityKey(bad), null);
});

test("secret screening and result minimizing", () => {
  for (const x of [SECRET, "Authorization: Bearer abcdefghijklmnopqrstuvwx", "eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl", "AKIAABCDEFGHIJKLMNOP", "password = hunter2hunter", "-----BEGIN PRIVATE KEY-----", "Set-Cookie: sid=abcdef123456", JSON.stringify({ text: "client_secret: \"abcdef123\"" })])
    assert.equal(hasSecret(x), true, x);
  assert.equal(hasSecret("Open my sales board and tell me the status."), false);
  assert.equal(hasSecret(undefined), true);
  const listed = minimizeResult("destination_list", { ok: true, value: [{ id: "dst_1", name: "A", aliases: ["x"], host: "h.example", description: "d", url: "https://h.example/?t=1" }] });
  assert.deepEqual(listed, { ok: true, value: [{ id: "dst_1", name: "A" }] });
  assert.deepEqual(minimizeResult("get_dashboard", { ok: true, value: { title: "Secret" } }), { ok: false, error: "failed" });
  assert.deepEqual(minimizeResult("destination_list", { ok: false, error: "Error: boom at C:\\x", message: "stack" }), { ok: false, error: "failed" });
});

test("adapter: no gate, a refusing gate or a throwing gate means no request; the gate is asked before every round", async () => {
  const fake = await startFake();
  try {
    const provider = createAnthropicProvider({ apiKey: "sk-ant-dummy-key-for-local-tests-0000", model: "test-model-name", baseUrl: fake.url });
    const tools = [{ name: "nexus_status", description: "Status", inputSchema: { type: "object", properties: {} } }];
    const run = async (gate) => { const events = []; const it = provider.send({ messages: [{ role: "user", text: "hi" }], tools, signal: new AbortController().signal, subject: "s", gate }); let step = await it.next();
      while (!step.done) { events.push(step.value); step = await it.next(step.value.type === "tool_call" ? { ok: true, value: {} } : undefined); } return events; };
    fake.set((_r, res) => respond(res, message({ blocks: [text("x")] })));
    for (const gate of [undefined, () => false, () => "yes", () => Promise.resolve(true), () => { throw new Error(SECRET); }]) {
      const events = await run(gate);
      assert.deepEqual(events, [{ type: "error", code: "egress_blocked" }]);
    }
    assert.equal(fake.requests.length, 0);
    fake.set((_r, res, n) => respond(res, n === 1 ? message({ stop: "tool_use", blocks: [toolUse("t1", "nexus_status")] }) : message({ blocks: [text("done")] })));
    let asked = 0;
    const events = await run(() => ++asked === 1); // consent ends between the first and second round
    assert.equal(asked, 2); assert.equal(fake.requests.length, 1, "the second request never left");
    assert.equal(events.at(-1).code, "egress_blocked");
  } finally { await fake.close(); }
});

test("single instance: a second holder is refused, a released or dead holder's place can be taken", async () => {
  const dir = tmp();
  const one = await acquireInstanceLock(dir), two = await acquireInstanceLock(dir);
  assert.equal(one.held(), true); assert.equal(two.held(), false);
  await one.release(); assert.equal(one.held(), false);
  const url = new URL("../src/instance-lock.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `const { acquireInstanceLock } = await import(${JSON.stringify(url)}); const l = await acquireInstanceLock(${JSON.stringify(dir)}); console.log(l.held()); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const said = await new Promise((r) => child.stdout.once("data", (d) => r(String(d).trim())));
    assert.equal(said, "true");
    assert.equal((await acquireInstanceLock(dir)).held(), false, "another process holds it");
  } finally { const gone = new Promise((r) => child.once("exit", r)); child.kill(); await gone; }
  const after = await acquireInstanceLock(dir);
  assert.equal(after.held(), true, "no stale state is left behind");
  await after.release();
});

// ---- the whole server ----
let s, origin, hub, script, seen = [];
let alice, bobT;
const TAB = "A".repeat(22);
const commands = [];
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const api = (token, method, path, body, headers = { origin }) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
const json = async (p) => (await p).json();
const newConv = async () => { const c = await json(api(alice, "POST", "/api/conversations")); await api(alice, "PUT", `/api/conversations/${c.id}/binding`, { tabId: TAB }); return c.id; };
const read = (id) => json(api(alice, "GET", `/api/conversations/${id}`));
const until = async (fn) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await sleep(15); } throw new Error("timed out waiting"); };
const say = async (id, t) => { const r = await json(api(alice, "POST", `/api/conversations/${id}/messages`, { text: t })); return r; };
const idle = (id) => until(async () => { const c = await read(id); return !c.turn.active && c; });
const pendingApproval = (id) => until(async () => { const m = (await read(id)).messages.find((x) => x.role === "tool" && x.status === "running" && x.detail?.includes("approvalId")); return m && JSON.parse(m.detail).approvalId; });
const reply = () => (async function* () { yield { type: "text_delta", text: "ok" }; yield { type: "done" }; })();
const consentState = () => json(api(alice, "GET", "/api/consent"));
const share = async (tier) => api(alice, "POST", "/api/consent", { kind: "chat", tier, revision: (await consentState()).chat.revision });
const stop = () => api(alice, "POST", "/api/consent/revoke", { kind: "chat" });
const provider = { name: "test-double", test: true, async *send(ctx) { seen.push(ctx.messages.map((m) => m.text)); return yield* script(ctx); } };

before(async () => {
  hub = new SessionHub({ commandTtlMs: 3000 });
  const chat = { provider, turnTimeoutMs: 8000, chatToolsFor: (actor) => createToolBridge({ actor, store: s.store, hub, tabId: () => TAB, callTimeoutMs: 3000,
    recheck: async () => { const a = await admit(actor, { store: s.store, isMember: async (u, o) => s.members.has(`${u}|${o}`) }); return a.ok ? a.actor : null; } }) };
  s = await start(18930, { hub, chat });
  origin = new URL(s.resource).origin;
  alice = session({ user: "user_alice", org: "org_a" }); bobT = session({ user: "user_bob", org: "org_b" });
  const who = { userId: "user_alice", orgId: "org_a", tabId: TAB };
  hub.connect(who, { send(e) { if (e.type !== "command") return; commands.push(e); setTimeout(() => hub.ack(who, e.id, { ok: true, view: "destination", destinationId: e.destinationId, frame: "loaded", rendered: true }), 5); }, end() {} }, { closeAt: Date.now() + 600000 });
  enableOrg(s.consent);
});
after(async () => { hub.close(); await s.close(); for (const d of [s.dir, ...dirs]) rmSync(d, { recursive: true, force: true }); });

test("consent routes: the person's own browser session from this origin only, exact fields, never an MCP token", async () => {
  const revision = (await consentState()).chat.revision;
  const body = { kind: "chat", tier: "T0", revision };
  assert.equal((await api(sign(s.resource), "POST", "/api/consent", body)).status, 403, "OAuth token");
  assert.equal((await api(sign(s.resource), "GET", "/api/consent")).status, 403);
  assert.equal((await api(alice, "POST", "/api/consent", body, {})).status, 403, "no Origin");
  assert.equal((await api(alice, "POST", "/api/consent", body, { origin: "http://evil.example" })).status, 403);
  assert.equal((await api(alice, "POST", "/api/consent", { ...body, userId: "user_bob" })).status, 400, "identity cannot be passed");
  assert.equal((await api(null, "POST", "/api/consent", body)).status, 401);
  assert.equal((await consentState()).chat.active, false);
  const state = await consentState();
  assert.deepEqual(state.provider, { vendor: "test-vendor", endpoint: "http://127.0.0.1/fake", model: "test-model-name", account: "test-account" });
});

test("without consent the message stays in Nexus; history holds only what was written under the current grant", async () => {
  const id = await newConv(); seen = []; script = reply;
  assert.equal((await say(id, "before any consent")).code, "consent_required");
  assert.equal(seen.length, 0);
  assert.equal((await share("T0")).status, 200);
  await say(id, "first under grant one"); await idle(id);
  assert.deepEqual(seen.at(-1), ["first under grant one"]);
  await say(id, "second"); await idle(id);
  assert.deepEqual(seen.at(-1), ["first under grant one", "ok", "second"]);
  assert.equal((await stop()).status, 200);
  assert.equal((await say(id, "while off")).code, "consent_required");
  await share("T0"); await say(id, "new grant"); await idle(id);
  assert.deepEqual(seen.at(-1), ["new grant"], "nothing earlier returns");
  await share("T1"); await say(id, "after upgrading"); await idle(id);
  assert.deepEqual(seen.at(-1), ["after upgrading"], "a replaced grant starts empty too");
  await stop();
});

test("a secret is not sent and does not poison what follows", async () => {
  const id = await newConv(); seen = []; script = reply;
  await share("T0");
  assert.equal((await say(id, `my key is ${SECRET}`)).code, "secret_detected");
  assert.equal(seen.length, 0);
  await say(id, "a normal question"); await idle(id);
  assert.deepEqual(seen, [["a normal question"]]);
  script = () => (async function* () { yield { type: "text_delta", text: `here: ${SECRET}` }; yield { type: "done" }; })();
  await say(id, "say something"); await idle(id);
  script = reply; await say(id, "and again"); await idle(id);
  assert.ok(!JSON.stringify(seen.at(-1)).includes(SECRET), "a reply holding a secret never goes back");
  assert.ok(!s.logs.join().includes(SECRET));
  await stop();
});

test("opening needs the person's approval: decline does nothing, the wrong answer path does nothing, approval opens once", async () => {
  const dest = await json(api(alice, "POST", "/api/destinations", { name: "Board", url: "https://board.example.com/" }));
  await share("T0"); await share("T1");
  let got;
  script = () => (async function* () { got = yield { type: "tool_call", id: "o", name: "destination_open", args: { destinationId: dest.id } }; yield { type: "done" }; })();
  let id = await newConv(); commands.length = 0;
  await say(id, "open the board");
  let approvalId = await pendingApproval(id);
  assert.equal(commands.length, 0, "nothing opens while the question is open");
  const path = `/api/conversations/${id}/approvals`;
  assert.equal((await api(sign(s.resource), "POST", path, { approvalId, decision: "approve" })).status, 403);
  assert.equal((await api(bobT, "POST", path, { approvalId, decision: "approve" })).status, 404);
  assert.equal((await api(alice, "POST", path, { approvalId, decision: "approve" }, {})).status, 403);
  assert.equal((await api(alice, "POST", path, { approvalId: "guess", decision: "approve" })).status, 409);
  assert.equal((await api(alice, "POST", path, { approvalId, decision: "decline" })).status, 200);
  await idle(id);
  assert.deepEqual([got.ok, got.error, commands.length], [false, "declined_by_user", 0]);
  id = await newConv(); await say(id, "open it"); approvalId = await pendingApproval(id);
  await api(alice, "POST", `/api/conversations/${id}/approvals`, { approvalId, decision: "approve" });
  await idle(id);
  assert.deepEqual([got.ok, commands.length], [true, 1]);
  assert.equal((await api(alice, "POST", `/api/conversations/${id}/approvals`, { approvalId, decision: "approve" })).status, 409, "one use");
  await stop();
});

test("revoking while a reply waits stops it: no tool runs, nothing further is asked of the provider", async () => {
  const dest = (await json(api(alice, "GET", "/api/destinations")))[0];
  await share("T0"); await share("T1");
  let resumed = false;
  script = () => (async function* () { yield { type: "tool_call", id: "o", name: "destination_open", args: { destinationId: dest.id } }; resumed = true; yield { type: "done" }; })();
  const id = await newConv(); commands.length = 0;
  await say(id, "open the board"); await pendingApproval(id);
  await stop();
  const done = await idle(id);
  assert.deepEqual([commands.length, resumed], [0, false]);
  assert.ok(done.messages.some((m) => m.role === "system" && /sharing was turned off/.test(m.text)));
});

test("the operator switch going off stops a running reply", async () => {
  await share("T0");
  let release; const gate = new Promise((r) => (release = r));
  script = () => (async function* () { yield { type: "text_delta", text: "a" }; await gate; yield { type: "text_delta", text: "LATE" }; yield { type: "done" }; })();
  const id = await newConv(); await say(id, "talk");
  await until(async () => (await read(id)).messages.some((m) => m.role === "assistant"));
  s.consent.switches.disableOrg("org_a");
  const done = await idle(id); release(); await sleep(30);
  assert.ok(!JSON.stringify(done.messages).includes("LATE"));
  enableOrg(s.consent);
  assert.equal((await consentState()).chat.active, false, "re-enabling restores nothing");
});

test("a repeated tool call id never discloses a result after the permission for it ended", async () => {
  await share("T0"); await share("T1");
  let first, second, release; const gate = new Promise((r) => (release = r));
  script = () => (async function* () { first = yield { type: "tool_call", id: "d", name: "destination_list", args: {} }; await gate; second = yield { type: "tool_call", id: "d", name: "destination_list", args: {} }; yield { type: "done" }; })();
  const id = await newConv(); await say(id, "list");
  await until(async () => first);
  await stop(); release(); await idle(id); await sleep(30);
  assert.equal(first.ok, true);
  assert.deepEqual(Object.keys(first.value[0]).sort(), ["id", "name"]);
  assert.equal(second, undefined);
});

test("MCP: the write tools and everything above navigation do not exist, directly or listed; consent is needed and is per client", async () => {
  const oauth = sign(s.resource);
  const names = async () => (await rpc(s.resource, oauth, "tools/list")).body.result.tools.map((t) => t.name).sort();
  assert.deepEqual(await names(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"], "R1: two read tools, the static schema and a proposal that only records a pending request; no tool approves");
  const stored = readFileSync(s.store.path, "utf8");
  for (const name of ["create_dashboard", "update_dashboard", "workspace_create", "workspace_update", "get_dashboard", "list_dashboards", "source_query", "approve_proposal", "reject_proposal", "destination_open", "workspace_home", "whoami"]) {
    const r = await rpc(s.resource, oauth, "tools/call", { name, arguments: { definition: {}, dashboardId: "d_x", sourceId: "sales", destinationId: "dst_x" } });
    assert.ok(r.body.error || r.body.result?.isError, name);
  }
  assert.equal(readFileSync(s.store.path, "utf8"), stored);
  assert.match((await tool(s.resource, oauth, "destination_list")).error ?? "", /consent_required/, "having connected implies nothing");
  const state = await consentState();
  const mcp = state.mcp.find((m) => m.clientId === "client_test");
  assert.equal((await api(alice, "POST", "/api/consent", { kind: "mcp", clientId: "client_test", tier: "T0", revision: mcp.revision })).status, 200);
  assert.match((await tool(s.resource, oauth, "destination_list")).error ?? "", /consent_required/, "conversation consent is not navigation consent");
  const next = (await consentState()).mcp.find((m) => m.clientId === "client_test");
  await api(alice, "POST", "/api/consent", { kind: "mcp", clientId: "client_test", tier: "T1", revision: next.revision });
  const listed = await tool(s.resource, oauth, "destination_list");
  assert.deepEqual(Object.keys(listed.value[0]).sort(), ["id", "name"]);
  assert.match((await tool(s.resource, sign(s.resource, { claims: { client_id: "another" } }), "destination_list")).error ?? "", /consent_required/);
  assert.match((await tool(s.resource, sign(s.resource, { claims: { client_id: undefined } }), "destination_list")).error ?? "", /consent_required/);
  assert.match((await tool(s.resource, sign(s.resource, { user: "user_bob", org: "org_b" }), "destination_list")).error ?? "", /consent_required/);
  s.store.setRevoked("user_alice", "client_test", true); s.store.setRevoked("user_alice", "client_test", false);
  assert.match((await tool(s.resource, oauth, "destination_list")).error ?? "", /consent_required/, "reconnecting restores nothing");
  allowMcp(s.consent);
  assert.ok((await tool(s.resource, oauth, "destination_list")).value);
  await api(alice, "POST", "/api/consent/revoke", { kind: "mcp", clientId: "client_test" });
  assert.match((await tool(s.resource, oauth, "destination_list")).error ?? "", /consent_required/);
});
