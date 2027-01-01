// The repair for M7: decisions made again under the lock, crashes, Windows rename refusals and failing closed.
// Every other writer here is a real, separate Node.js process. Synthetic data only; no network beyond this computer.
import assert from "node:assert/strict";
// These test the JSON file itself (damaged text, temp-file rename, file-level races). Under NEXUS_STORE_FORCE=sqlite there is no such file; test/store-sqlite.test.mjs holds the equivalent SQLite tests.
const JSON_ONLY = process.env.NEXUS_STORE_FORCE === "sqlite" ? "JSON-file mechanics; SQLite equivalents are in store-sqlite.test.mjs" : false;
import { spawn } from "node:child_process";
import { cpSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { after, afterEach, before, test } from "node:test";
import { createCommit } from "../src/commit.mjs";
import { ROOT } from "../src/config.mjs";
import { ConversationStore } from "../src/conversations.mjs";
import { replaceFile, withLock } from "../src/file-lock.mjs";
import { Store } from "../src/store.mjs";
import { createSwitches } from "../src/switches.mjs";
import { browserToken, directTool, sign, start as startApp } from "./helpers.mjs";
import { appears, folder, result, sleep, start, stopChildren } from "./store-process.mjs";

const bytes = (path) => readFileSync(path, "utf8");
const temporaries = (dir) => readdirSync(dir).filter((n) => n.endsWith(".tmp"));
const synthetic = () => { const dir = folder(), s = new Store(`${dir}/store.json`); s.setRole("synthetic-user", "synthetic-org", "editor"); return { dir, s }; };

// ---- authorization is decided again inside the lock ----------------------------------------------------------------------
let s;
before(async () => { s = await startApp(18961); });
after(async () => { await s.close(); });
afterEach(stopChildren);

const origin = () => new URL(s.resource).origin;
const http = (method, path, body) => fetch(`${origin()}${path}`, { method, headers: { authorization: `Bearer ${browserToken(s.resource)}`, origin: origin(), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const restore = () => s.store.change((d) => { delete d.revoked["user_alice|nexus-web"]; delete d.revoked["user_alice|client_test"]; d.roles["user_alice|org_a"] = "editor"; });

/** Another process takes the store lock, `send` is started and must wait; `meanwhile` happens; the holder changes and lets go. */
async function whileLocked(change, send, meanwhile = () => {}) {
  for (const name of ["entered", "go"]) remove(`${s.dir}/${name}`);
  const holder = start(["hold", s.dir, change]);
  await appears(`${s.dir}/entered`, holder);
  let settled = false;
  const pending = send().finally(() => { settled = true; });
  await sleep(600);
  assert.equal(settled, false, "the request is waiting for the lock");
  meanwhile();
  writeFileSync(`${s.dir}/go`, "");
  await result(holder);
  return pending;
}
function remove(path) { try { unlinkSync(path); } catch { /* not there */ } }
const groups = () => s.store.groups().length;

for (const [label, change, meanwhile, status] of /** @type {any[]} */ ([
  ["disconnected", "disconnect:user_alice:nexus-web", undefined, 403],
  ["disconnected and reconnected", "reconnected:user_alice:nexus-web", undefined, 403],
  ["demoted", "demote:user_alice:org_a", undefined, 403],
  ["removed from the organization", "nothing", () => s.members.delete("user_alice|org_a"), 403],
])) {
  test(`a request admitted before waiting for the lock writes nothing once its user is ${label}`, async () => {
    s.store.seed("user_alice", "org_a"); restore(); s.members.add("user_alice|org_a");
    const count = groups(), chats = new ConversationStore(`${s.dir}/conversations.json`);
    const actor = { userId: "user_alice", orgId: "org_a" };
    const res = await whileLocked(change, () => http("POST", "/api/groups", { name: `g-${label}` }), meanwhile);
    assert.equal(res.status, status);
    assert.equal(groups(), count);
    restore(); s.members.add("user_alice|org_a");
    const conversations = chats.list(actor).length;
    const chat = await whileLocked(change, () => http("POST", "/api/conversations", {}), meanwhile);
    assert.equal(chat.status, label === "demoted" ? 201 : status, "a viewer may still start a conversation; nobody else may");
    assert.equal(chats.list(actor).length, conversations + (label === "demoted" ? 1 : 0));
    restore(); s.members.add("user_alice|org_a");
  });
}

test("ownership is read again under the lock: a change or delete of what is no longer yours does nothing", async () => {
  restore(); s.members.add("user_alice|org_a");
  for (const method of ["PUT", "DELETE"]) {
    const made = await (await http("POST", "/api/groups", { name: `own-${method}` })).json();
    const res = await whileLocked(`chown:${made.id}`, () => http(method, `/api/groups/${made.id}`, method === "PUT" ? { revision: 1, name: "taken" } : undefined));
    assert.equal(res.status, 404);
    assert.equal(s.store.group(made.id).definition.name, `own-${method}`);
  }
});

test("a document tool waiting for the lock writes nothing after a demotion or disconnect", async () => {
  const token = sign(s.resource), tool = directTool(s);
  const definition = { nds: 2, id: "x", revision: 1, title: "synthetic", widgets: [] };
  const { sampleDashboard } = await import("../src/dashboards.mjs");
  for (const change of ["demote:user_alice:org_a", "disconnect:user_alice:client_test"]) {
    restore(); s.store.seed("user_alice", "org_a");
    const count = s.store.list().length;
    const answer = await whileLocked(change, () => tool(s.resource, token, "create_dashboard", { definition: sampleDashboard(definition.id, definition.title, "synthetic") }));
    assert.match(answer.error, /forbidden/);
    assert.equal(s.store.list().length, count);
  }
  restore();
});

test("a first visit is not recorded for someone disconnected while it waited", async () => {
  restore(); s.members.add("user_alice|org_a");
  s.store.change((d) => { delete d.seeded["user_alice|org_a"]; });
  const res = await whileLocked("disconnect:user_alice:nexus-web", () => http("GET", "/api/dashboards"));
  assert.equal(res.status, 403);
  assert.equal(s.store.isSeeded("user_alice", "org_a"), false);
  restore();
});

test("an expired session, a silent membership service and a busy or damaged store all refuse the write", { skip: JSON_ONLY }, async () => {
  const { dir, s: store } = synthetic();
  const principal = { userId: "synthetic-user", orgId: "synthetic-org", clientId: "client_test", scopes: [] };
  let wrote = 0;
  const run = (extra = {}, target = store) => createCommit({ store: target, isMember: async () => true, principal, epoch: "", ...extra })(() => ({ ok: true }), () => { wrote++; return { ok: true }; });
  assert.equal((await run()).ok, true);
  assert.equal((await run({ expiresAt: Math.floor(Date.now() / 1000) - 1 })).reason, "forbidden");
  assert.equal((await run({ isMember: () => new Promise(() => {}), membershipTimeoutMs: 100 })).reason, "temporarily_unavailable");
  assert.equal((await run({ isMember: async () => { throw new Error("down"); } })).reason, "temporarily_unavailable");

  const holder = start(["hold", dir]);
  await appears(`${dir}/entered`, holder);
  const impatient = new Store(store.path, { lockTimeoutMs: 300 }), held = bytes(store.path);
  assert.throws(() => impatient.setRevoked("synthetic-user", "client_test", true), { code: "lock_timeout" });
  assert.equal((await run({}, impatient)).reason, "store_unavailable");
  assert.equal(bytes(store.path), held);
  await holder.kill();

  for (const damage of ["{nope", "{}", "[]", "null"]) {
    writeFileSync(store.path, damage);
    assert.throws(() => store.setRevoked("synthetic-user", "client_test", true), damage);
    assert.equal((await run()).reason, "store_unavailable");
    assert.equal(bytes(store.path), damage, "never reset or written over");
  }
  assert.equal(wrote, 1);
});

test("a stream of slow requests does not keep another process from disconnecting their user", async () => {
  const { dir, s: store } = synthetic();
  const principal = { userId: "synthetic-user", orgId: "synthetic-org", clientId: "client_test", scopes: [] };
  const commit = createCommit({ store, isMember: async () => { await sleep(40); return true; }, principal, epoch: "" });
  let stop = false, written = 0;
  const flood = Array.from({ length: 4 }, async () => { while (!stop) { if ((await commit(() => ({ ok: true }), () => { store.change((d) => { d.seeded.flood = true; }); return { ok: true }; })).ok) written++; else await sleep(5); } });
  await sleep(300);
  const began = Date.now();
  await result(start(["disconnect", dir]));
  const took = Date.now() - began;
  const after = written;
  await sleep(300);
  stop = true; await Promise.all(flood);
  assert.ok(took < 15000, `disconnect took ${took} ms`);
  assert.equal(store.isRevoked("synthetic-user", "client_test"), true);
  assert.equal(written, after, "nothing more was written for the disconnected user");
});

// ---- crashes ---------------------------------------------------------------------------------------------------------------
test("crash: a process killed while holding the lock leaves the store as it was and the lock free", async () => {
  const { dir, s: store } = synthetic(), was = bytes(store.path);
  const holder = start(["hold", dir]);
  await appears(`${dir}/entered`, holder);
  await holder.kill();
  assert.equal(bytes(store.path), was);
  new Store(store.path, { lockTimeoutMs: 1000 }).setRevoked("synthetic-user", "client_test", true);
  assert.equal(store.isRevoked("synthetic-user", "client_test"), true);
});

test("crash: a process killed between writing its temporary file and renaming it changes nothing", { skip: JSON_ONLY }, async () => {
  const { dir, s: store } = synthetic(), was = bytes(store.path);
  const holder = start(["die-mid-replace", dir]);
  await appears(`${dir}/entered`, holder);
  await holder.kill();
  assert.equal(bytes(store.path), was);
  assert.equal(temporaries(dir).length, 1, "the dead process left its temporary file");
  store.setRevoked("synthetic-user", "client_test", true);
  assert.deepEqual(temporaries(dir), []);
  assert.equal(store.isRevoked("synthetic-user", "client_test"), true);
});

test("crash: writers killed at arbitrary moments never leave a store that cannot be read or written", async () => {
  const { dir, s: store } = synthetic();
  store.change((d) => { d.pad = "p".repeat(200000); });
  writeFileSync(`${dir}/start`, "");
  for (let i = 0; i < 20; i++) {
    const writer = start(["churn", dir, "", "100000"]);
    await sleep(120 + i * 7);
    await writer.kill();
    assert.equal(store.role("synthetic-user", "synthetic-org"), "editor");
    new Store(store.path, { lockTimeoutMs: 2000 }).change((d) => { d.seeded[`after-${i}`] = true; });
  }
  assert.equal(Object.keys(store.read().seeded).filter((k) => k.startsWith("after-")).length, 20);
  assert.deepEqual(temporaries(dir), []);
});

// ---- replacing a file on Windows -------------------------------------------------------------------------------------------
const refusal = () => Object.assign(new Error("refused"), { code: "EPERM" });
test("a refused rename is retried, and one that stays refused is reported with the old file intact", () => {
  const { dir, s: store } = synthetic(), was = bytes(store.path);
  let tries = 0;
  assert.throws(() => withLock(store.path, () => replaceFile(store.path, "{}", { retryMs: 100, rename: () => { tries++; throw refusal(); } })), { code: "EPERM" });
  assert.ok(tries > 1);
  assert.equal(bytes(store.path), was);
  assert.deepEqual(temporaries(dir), []);
});

/** Windows itself refuses the rename while another program holds the file open without sharing deletion. */
function holdOpen(path, ms) {
  const script = `$f=[IO.File]::Open($env:NEXUS_TEST_FILE,'Open','Read','Read'); [Console]::Out.WriteLine('open'); Start-Sleep -Milliseconds ${ms}; $f.Close()`;
  const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, NEXUS_TEST_FILE: path } });
  const closed = new Promise((r) => p.on("close", r));
  return { open: new Promise((resolve, reject) => { p.stdout.once("data", resolve); p.once("error", reject); }), closed };
}
test("windows: a write waits out another program that has the store open, and fails cleanly if it stays open", { skip: process.platform !== "win32" ? "windows only" : JSON_ONLY }, async () => {
  const { dir, s: store } = synthetic();
  const brief = holdOpen(store.path, 700);
  await brief.open;
  const began = Date.now();
  store.setRevoked("synthetic-user", "client_test", true);
  assert.ok(Date.now() - began >= 300, "it had to wait");
  assert.equal(store.isRevoked("synthetic-user", "client_test"), true);
  await brief.closed;

  const long = holdOpen(store.path, 5000), was = bytes(store.path);
  await long.open;
  assert.throws(() => store.setRevoked("synthetic-user", "client_test", false), (e) => ["EPERM", "EACCES", "EBUSY"].includes(e.code));
  assert.equal(bytes(store.path), was);
  assert.deepEqual(temporaries(dir), []);
  await long.closed;
});

// ---- the other files ------------------------------------------------------------------------------------------------------
/** A switch file with organizations listed but the global switch OFF: nothing is on, and nothing here turns anything on. */
function offSwitches(dir, n) {
  const orgs = Object.fromEntries(Array.from({ length: n }, (_, i) => [`org_${i}`, { enabledAt: 1, expiresAt: 2, stamp: "synthetic" }]));
  writeFileSync(`${dir}/switches.json`, JSON.stringify({ version: 1, global: false, globalStamp: "synthetic", orgs }, null, 2));
  return createSwitches(`${dir}/switches.json`, { audit: { append: () => true }, lockTimeoutMs: 300 });
}

test("two operator processes removing organizations lose neither one's removals", async () => {
  const dir = folder(), switches = offSwitches(dir, 60);
  const a = start(["disable-orgs", dir, "0"]), b = start(["disable-orgs", dir, "1"]);
  await sleep(300); writeFileSync(`${dir}/start`, "");
  assert.deepEqual([(await result(a)).done, (await result(b)).done], [30, 30]);
  assert.deepEqual(switches.status().orgs, {});
  assert.equal(switches.status().global, false);
});

test("a switch change that cannot get the lock, or meets a damaged file, is reported and changes nothing", () => {
  const dir = folder(), switches = offSwitches(dir, 1), path = `${dir}/switches.json`, was = bytes(path);
  writeFileSync(path, "{");
  assert.equal(switches.setGlobal(false), false);
  assert.equal(switches.disableOrg("org_0"), false);
  assert.equal(bytes(path), "{", "never written over; a damaged file already means off");
  writeFileSync(path, was);
  assert.equal(switches.disableOrg("org_0"), true);
});

test("a switch-off waits for another process's lock and reports failure if it cannot get it", async () => {
  const dir = folder(), switches = offSwitches(dir, 1), path = `${dir}/switches.json`, was = bytes(path);
  const holder = start(["hold-lock", path], `${ROOT}test/store-lock-holder.mjs`);
  await appears(`${path}.entered`, holder);
  assert.equal(switches.disableOrg("org_0"), false);
  assert.equal(bytes(path), was);
  await holder.kill();
  assert.equal(switches.disableOrg("org_0"), true);
});

test("two processes appending to one conversation keep every message", async () => {
  const dir = folder(), chats = new ConversationStore(`${dir}/conversations.json`);
  const id = chats.create({ userId: "synthetic-user", orgId: "synthetic-org" }).value.id;
  const a = start(["chat-append", dir, id, "60"]), b = start(["chat-append", dir, id, "60"]);
  await sleep(300); writeFileSync(`${dir}/start`, "");
  assert.deepEqual([(await result(a)).errors, (await result(b)).errors], [{}, {}]);
  assert.equal(chats.get(id).messages.length, 120);
});

// ---- the real operator command --------------------------------------------------------------------------------------------
test("admin.mjs waits for the lock, says when a change was applied, and never writes over a damaged store", { skip: JSON_ONLY }, async () => {
  const dir = folder();
  cpSync(`${ROOT}src`, `${dir}/src`, { recursive: true });
  cpSync(`${ROOT}vendor`, `${dir}/vendor`, { recursive: true, filter: (p) => !p.includes("clerk-js") });
  cpSync(`${ROOT}config.json`, `${dir}/config.json`);
  const admin = (...args) => start(args, `${dir}/src/admin.mjs`);
  const data = new Store(`${dir}/data/store.json`);
  data.setRole("synthetic-user", "synthetic-org", "editor");

  const holder = start(["hold", `${dir}/data`]);
  await appears(`${dir}/data/entered`, holder);
  const disconnect = admin("disconnect", "synthetic-user", "client_test");
  await sleep(1500);
  assert.equal(disconnect.exited(), false, "waiting, not overwritten later");
  writeFileSync(`${dir}/data/go`, "");
  await result(holder);
  assert.deepEqual([(await disconnect.done).code, (await disconnect.done).out], [0, "done"]);
  assert.equal(data.isRevoked("synthetic-user", "client_test"), true);
  assert.equal(data.read().seeded.held, true);

  writeFileSync(data.path, "{damaged SYNTHETIC-CONTENT");
  const refused = await admin("reconnect", "synthetic-user", "client_test").done;
  assert.equal(refused.code, 1);
  assert.match(refused.err, /NOT APPLIED: SyntaxError/);
  assert.doesNotMatch(refused.err, /SYNTHETIC-CONTENT/);
  assert.equal(bytes(data.path), "{damaged SYNTHETIC-CONTENT");
});
