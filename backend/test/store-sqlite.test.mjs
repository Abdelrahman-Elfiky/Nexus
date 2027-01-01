// The SQLite store: migration from the JSON store, rollback, interruption, concurrency, integrity and isolation. Everything runs on temporary folders with synthetic data.
import { test as nodeTest } from "node:test";
// These exercise the real engine selection, so they do not run in the suite-wide NEXUS_STORE_FORCE=sqlite mode.
const test = (name, fn) => nodeTest(name, { skip: process.env.NEXUS_STORE_FORCE ? "engine-selection tests" : false }, fn);
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../src/store.mjs";
import { SqliteBacking, canonicalDigest } from "../src/store-sqlite.mjs";
import { currentBackend, migrateToSqlite, prepareStore, rehearse, rollbackToJson, verifyStore } from "../src/store-migrate.mjs";

const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const W = join(import.meta.dirname, "fixtures", "store-writer.mjs");
const dirOf = () => mkdtempSync(join(tmpdir(), "nx-sqlite-"));
const def = (id, mark) => ({ nds: 2, id, revision: 1, title: `${mark} ${id}`, data: {}, widgets: [{ id: "w", type: "text", markdown: `${mark} body` }], layout: { wide: [["w"]] } });
/** A realistic multi-customer JSON store: every top-level collection the application uses, many customers, proposals, deletions and scalars. */
function dataset(customers) {
  const d = { dashboards: {}, roles: {}, revoked: {}, seeded: {}, workspaces: {}, proposals: {}, connectDecided: {}, connectionEpochs: {}, deletions: { ref1: { status: "pending", purgeAfter: 99 } }, connectMigrated: true };
  for (let c = 0; c < customers; c++) {
    const u = `user_c${c}`, o = `org_c${c}`;
    d.workspaces[u] = o; d.roles[`${u}|${o}`] = "editor"; d.seeded[`${u}|${o}`] = true; d.connectDecided[`${u}|c`] = true; d.revoked[`${u}|client_x`] = c % 7 === 0;
    for (let k = 0; k < 3; k++) d.dashboards[`d${c}_${k}`] = { ownerId: u, orgId: o, definition: def(`d${c}_${k}`, `MARK_${c}`) };
    if (c % 5 === 0) d.proposals[`p${c}`] = { ownerId: u, orgId: o, status: "pending", createdAt: 1, expiresAt: 9e15, definition: def(`p${c}`, `MARK_${c}`), csv: "a,b\n1,2\n" };
  }
  return d;
}
const seed = (dir, doc) => writeFileSync(join(dir, "store.json"), JSON.stringify(doc, null, 2));

test("migration: backup first and identical, the original JSON untouched, every record equal, the app reads the same data afterwards", () => {
  const dir = dirOf(), doc = dataset(200); seed(dir, doc);
  const before = sha(join(dir, "store.json"));
  const r = migrateToSqlite(dir);
  assert.equal(r.status, "migrated");
  assert.equal(sha(join(dir, "store.json")), before, "the original JSON is byte-identical: never deleted, never rewritten");
  assert.equal(sha(r.backup), before, "the backup is a byte-for-byte copy");
  assert.equal(currentBackend(dir), "sqlite");
  assert.equal(r.digest, canonicalDigest(doc));
  const s = new Store(join(dir, "store.json"));
  assert.equal(s.backend, "sqlite");
  assert.equal(canonicalDigest(s.read()), canonicalDigest(doc), "every collection, record and scalar equal");
  assert.equal(s.workspaceOf("user_c7"), "org_c7");
  assert.equal(s.isRevoked("user_c7", "client_x"), true); assert.equal(s.isRevoked("user_c8", "client_x"), false);
  assert.equal(s.role("user_c3", "org_c3"), "editor");
  assert.equal(s.proposals().length, 40);
  s.close();
});

test("migration is repeatable: a second run changes nothing, and a leftover from an interrupted attempt is discarded, never used", () => {
  const dir = dirOf(); seed(dir, dataset(30));
  writeFileSync(join(dir, "store.sqlite.migrating"), "half written garbage");
  const first = migrateToSqlite(dir);
  assert.equal(first.status, "migrated");
  const marker = readFileSync(join(dir, "store-backend.json"), "utf8");
  assert.equal(migrateToSqlite(dir).status, "already_sqlite");
  assert.equal(readFileSync(join(dir, "store-backend.json"), "utf8"), marker);
});

test("a migration killed halfway leaves the system on JSON with nothing lost, and the next run succeeds", async () => {
  const dir = dirOf(); const doc = dataset(3000); seed(dir, doc);
  const before = sha(join(dir, "store.json"));
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { migrateToSqlite } from ${JSON.stringify(new URL("../src/store-migrate.mjs", import.meta.url).href)}; migrateToSqlite(${JSON.stringify(dir)});`], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 400)); child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r));
  assert.equal(sha(join(dir, "store.json")), before, "the JSON store is untouched");
  const interrupted = currentBackend(dir) === "json"; // the kill may land after the marker: then the migration had fully finished, which is also correct
  if (interrupted) assert.equal(new Store(join(dir, "store.json")).backend, "json");
  const r = migrateToSqlite(dir);
  assert.ok(["migrated", "already_sqlite"].includes(r.status));
  const s = new Store(join(dir, "store.json")); assert.equal(canonicalDigest(s.read()), canonicalDigest(doc)); s.close();
});

test("migration refuses to switch when verification fails, and says why", () => {
  const dir = dirOf(); seed(dir, dataset(5));
  const real = SqliteBacking.prototype.exportDoc;
  SqliteBacking.prototype.exportDoc = function () { const d = real.call(this); delete d.dashboards[Object.keys(d.dashboards)[0]]; return d; };
  try { assert.throws(() => migrateToSqlite(dir), { code: "verify_failed" }); } finally { SqliteBacking.prototype.exportDoc = real; }
  assert.equal(currentBackend(dir), "json");
  assert.equal(existsSync(join(dir, "store.sqlite")), false, "no database was put in place");
  assert.equal(new Store(join(dir, "store.json")).backend, "json");
});

test("rollback: changes made on SQLite come back into store.json, the marker returns to JSON, and the earlier JSON is kept aside", () => {
  const dir = dirOf(); seed(dir, dataset(20)); migrateToSqlite(dir);
  const s = new Store(join(dir, "store.json"));
  s.change((d) => { d.roles["user_new|org_new"] = "editor"; d.workspaces.user_new = "org_new"; delete d.dashboards.d0_0; });
  const digest = canonicalDigest(s.read()); s.close();
  const r = rollbackToJson(dir);
  assert.equal(r.status, "rolled_back"); assert.equal(currentBackend(dir), "json");
  const back = JSON.parse(readFileSync(join(dir, "store.json"), "utf8"));
  assert.equal(canonicalDigest(back), digest);
  assert.equal(back.workspaces.user_new, "org_new"); assert.equal(back.dashboards.d0_0, undefined);
  assert.ok(readdirSync(join(dir, "backups")).some((f) => f.startsWith("store-pre-rollback-")), "the earlier JSON is kept");
  assert.equal(new Store(join(dir, "store.json")).backend, "json");
  assert.equal(rollbackToJson(dir).status, "already_json");
  assert.equal(migrateToSqlite(dir).status, "migrated", "and it can migrate again afterwards");
});

test("the server's startup switch honors a request, and a failed attempt keeps the current engine", () => {
  const dir = dirOf(); seed(dir, dataset(10));
  writeFileSync(join(dir, "store-backend-request.json"), JSON.stringify({ want: "sqlite" }));
  const events = []; prepareStore(dir, (e, f) => events.push(e));
  assert.equal(currentBackend(dir), "sqlite"); assert.equal(existsSync(join(dir, "store-backend-request.json")), false);
  writeFileSync(join(dir, "store-backend-request.json"), "{not json");
  prepareStore(dir, (e) => events.push(e)); assert.equal(currentBackend(dir), "sqlite", "an unreadable request changes nothing");
  writeFileSync(join(dir, "store-backend-request.json"), JSON.stringify({ want: "json" }));
  prepareStore(dir); assert.equal(currentBackend(dir), "json");
});

test("copy-on-write: unrelated records are untouched, deletes and nested edits persist, and a failing change writes nothing", () => {
  const dir = dirOf(); seed(dir, dataset(10)); migrateToSqlite(dir);
  const s = new Store(join(dir, "store.json"));
  const sibling = JSON.stringify(s.read().dashboards.d1_0);
  s.change((d) => { d.dashboards.d0_0.definition.title = "renamed"; delete d.proposals.p0; (d.deletions ??= {}).ref1.status = "purging"; d.connectMigrated = false; d.brandNew ??= {}; d.brandNew.k = { a: 1 }; });
  assert.equal(JSON.stringify(s.read().dashboards.d1_0), sibling);
  assert.equal(s.read().dashboards.d0_0.definition.title, "renamed");
  assert.equal(s.read().proposals.p0, undefined); assert.equal(s.read().deletions.ref1.status, "purging");
  assert.equal(s.read().connectMigrated, false); assert.deepEqual(s.read().brandNew.k, { a: 1 });
  const digest = canonicalDigest(s.read());
  assert.throws(() => s.change((d) => { d.roles["x|y"] = "editor"; throw new Error("boom"); }), /boom/);
  assert.equal(canonicalDigest(s.read()), digest, "nothing from the failed change is visible");
  s.close();
  const again = new Store(join(dir, "store.json")); assert.equal(canonicalDigest(again.read()), digest, "and nothing was written to disk"); again.close();
  assert.throws(() => { s.read().roles.hacked = "x"; }, TypeError, "what read() returns cannot be modified in place");
});

test("two processes and this one write at the same time: every write lands, none is lost or torn", async () => {
  const dir = dirOf(); seed(dir, dataset(5)); migrateToSqlite(dir);
  const run = (prefix) => new Promise((res, rej) => { const c = spawn(process.execPath, [W, dir, prefix, "60"], { stdio: "inherit" }); c.on("exit", (code) => code === 0 ? res() : rej(new Error(`writer ${prefix} exited ${code}`))); });
  const s = new Store(join(dir, "store.json"));
  const mine = (async () => { for (let i = 0; i < 60; i++) { s.change((d) => { d.roles[`me${i}|org`] = "editor"; }); await new Promise((r) => setTimeout(r, 1)); } })();
  await Promise.all([run("a"), run("b"), mine]);
  const roles = Object.keys(s.read().roles);
  for (const p of ["a", "b", "me"]) assert.equal(roles.filter((k) => k.startsWith(p) && k.endsWith("|org")).length, 60, `all 60 writes of ${p}`);
  assert.equal(verifyStore(dir).ok, true);
  s.close();
});

test("a process killed in the middle of writing leaves a database that opens, passes its integrity check, and holds only whole changes", async () => {
  const dir = dirOf(); seed(dir, dataset(5)); migrateToSqlite(dir);
  for (let round = 0; round < 3; round++) {
    const c = spawn(process.execPath, [W, dir, `k${round}_`, "400", "pairs"], { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 250 + round * 100)); c.kill("SIGKILL"); await new Promise((r) => c.on("exit", r));
    const s = new Store(join(dir, "store.json")); // opening runs PRAGMA integrity_check and throws on damage
    const seen = s.read().seeded;
    for (const k of Object.keys(seen)) if (k.endsWith("|a")) assert.equal(seen[k.replace(/\|a$/, "|b")], true, `change ${k} was applied whole`);
    s.close();
  }
  assert.equal(verifyStore(dir).ok, true);
});

test("a damaged database file is refused at startup, not served", () => {
  const dir = dirOf(); seed(dir, dataset(5)); migrateToSqlite(dir);
  const f = join(dir, "store.sqlite"); const buf = readFileSync(f); for (let i = 4096; i < Math.min(buf.length, 8192); i++) buf[i] = 0xff;
  for (const s of ["-wal", "-shm"]) rmSync(f + s, { force: true });
  writeFileSync(f, buf);
  assert.throws(() => new Store(join(dir, "store.json")), (e) => /integrity|malformed|not a database|damaged|corrupt/i.test(String(e?.message)) || e?.code === "store_damaged" || /ERR_SQLITE/.test(String(e?.code)));
});

test("isolation and speed at 1,000 customers: the owner index returns only one person's records; reads are instant and a point change stays cheap", () => {
  const dir = dirOf(); seed(dir, dataset(1000)); migrateToSqlite(dir);
  const s = new Store(join(dir, "store.json"));
  const mine = s.db.recordsOf("user_c42");
  assert.ok(mine.length >= 3 && mine.every((r) => (r.value.ownerId ?? r.value.userId) === "user_c42"), "only this person's records");
  assert.ok(!JSON.stringify(mine).includes("MARK_43"));
  let t = process.hrtime.bigint(); for (let i = 0; i < 200; i++) s.read(); const read = Number(process.hrtime.bigint() - t) / 200e6;
  t = process.hrtime.bigint(); for (let i = 0; i < 20; i++) s.change((d) => { d.roles["user_c1|org_c1"] = "editor"; d.dashboards.d1_0.definition.revision = i + 2; }); const write = Number(process.hrtime.bigint() - t) / 20e6;
  // Wall-clock limits: generous enough for a loaded machine (the full suite runs many processes at once; alone a point change takes ~45 ms here), tight enough to catch a scan-the-whole-store regression.
  assert.ok(read < 5, `read ${read.toFixed(2)} ms`); assert.ok(write < 250, `point change ${write.toFixed(1)} ms`);
  console.log(`# 1000 customers on SQLite: read ${read.toFixed(3)} ms, point change ${write.toFixed(1)} ms`);
  s.close();
});

test("busy store (equivalent of the JSON 'busy store refuses the write' test): a write that cannot get the database fails cleanly, changes nothing, and works once it is free", () => {
  const dir = dirOf(); seed(dir, dataset(5)); migrateToSqlite(dir);
  const file = join(dir, "store.sqlite");
  const holder = new SqliteBacking(file, { busyMs: 100 }), writer = new SqliteBacking(file, { busyMs: 100 });
  const digest = canonicalDigest(writer.read());
  holder.db.exec("BEGIN IMMEDIATE"); // another program has the database open for writing
  try { assert.throws(() => writer.change((d) => { d.roles["busy|org"] = "editor"; }), /locked|busy/i); } finally { holder.db.exec("ROLLBACK"); }
  assert.equal(canonicalDigest(writer.read()), digest, "the refused write left nothing behind");
  writer.change((d) => { d.roles["busy|org"] = "editor"; });
  assert.equal(writer.read().roles["busy|org"], "editor", "and the next one succeeds");
  holder.close(); writer.close();
});

test("race (equivalent of the JSON race test): while two processes write continuously, a reader never fails and never goes backwards, and every write is there at the end", async () => {
  const dir = dirOf(); seed(dir, dataset(5)); migrateToSqlite(dir);
  const run = (prefix) => new Promise((res, rej) => { const c = spawn(process.execPath, [W, dir, prefix, "150"], { stdio: "inherit" }); c.on("exit", (code) => code === 0 ? res() : rej(new Error(`writer ${prefix} exited ${code}`))); });
  const reader = new Store(join(dir, "store.json"));
  let last = 0, reads = 0, done = false;
  const watching = (async () => { while (!done) { const n = Object.keys(reader.read().roles).length; assert.ok(n >= last, "a read never shows fewer records than an earlier read"); last = n; reads++; await new Promise((r) => setTimeout(r, 2)); } })();
  await Promise.all([run("x"), run("y")]); done = true; await watching;
  const roles = Object.keys(reader.read().roles);
  for (const p of ["x", "y"]) assert.equal(roles.filter((k) => k.startsWith(p) && k.endsWith("|org")).length, 150);
  assert.ok(reads > 10, `the reader ran ${reads} times during the writes`);
  reader.close();
});

test("crash recovery (equivalent of the temp-file crash test): a process killed after BEGIN but before COMMIT changes nothing", async () => {
  const dir = dirOf(); seed(dir, dataset(5)); migrateToSqlite(dir);
  const before = canonicalDigest(new SqliteBacking(join(dir, "store.sqlite")).read());
  const code = `import { SqliteBacking } from ${JSON.stringify(new URL("../src/store-sqlite.mjs", import.meta.url).href)}; const b = new SqliteBacking(${JSON.stringify(join(dir, "store.sqlite"))}); b.db.exec("BEGIN IMMEDIATE"); b.q.put.run("roles", "ghost|org", null, '"editor"'); console.log("held"); setInterval(() => {}, 1000);`;
  const c = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => c.stdout.once("data", r)); c.kill("SIGKILL"); await new Promise((r) => c.on("exit", r));
  const after = new SqliteBacking(join(dir, "store.sqlite"));
  assert.equal(canonicalDigest(after.read()), before); assert.equal(after.read().roles["ghost|org"], undefined);
  after.change((d) => { d.roles["next|org"] = "editor"; }); after.close();
});

test("rehearsal: migrates and rolls back a COPY in a scratch folder and never touches the real folder", () => {
  const dir = dirOf(); seed(dir, dataset(50));
  const before = readdirSync(dir).sort().join(",") + sha(join(dir, "store.json"));
  const r = rehearse(dir);
  assert.equal(r.ok, true); assert.equal(r.backupIdentical, true);
  assert.equal(readdirSync(dir).sort().join(",") + sha(join(dir, "store.json")), before, "nothing was created or changed in the real folder");
  assert.equal(currentBackend(dir), "json");
});

test("migration holds the JSON store's lock: a change attempted while it runs waits for it, so no change can be left behind", async () => {
  const dir = dirOf(); seed(dir, dataset(2000));
  const writer = spawn(process.execPath, ["--input-type=module", "-e", `import { Store } from ${JSON.stringify(new URL("../src/store.mjs", import.meta.url).href)}; const s = new Store(${JSON.stringify(join(dir, "store.json"))}, { lockTimeoutMs: 30000 }); for (let i = 0; i < 40; i++) { s.change((d) => { d.roles["w" + i + "|org"] = "editor"; }); await new Promise((r) => setTimeout(r, 5)); }`], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 150));
  const m = migrateToSqlite(dir);
  await new Promise((r) => writer.on("exit", r));
  // Whatever the writer did before the snapshot is in the migrated database; whatever it did after went to the engine that was current for it. Nothing is half-way.
  assert.equal(m.status, "migrated");
  const s = new Store(join(dir, "store.json")); assert.equal(s.backend, "sqlite");
  const inDb = Object.keys(s.read().roles).filter((k) => k.startsWith("w")).length;
  const inJson = Object.keys(JSON.parse(readFileSync(join(dir, "store.json"), "utf8")).roles).filter((k) => k.startsWith("w")).length;
  assert.equal(sha(join(dir, "store.json")), m.originalSha256, "store.json is exactly what was migrated: a program still on JSON could not write after the switch");
  assert.ok(inDb >= inJson);
  assert.equal(verifyStore(dir).ok, true); s.close();
});

test("order: records keep their insertion order across a reload and a restart, exactly as in the JSON file, so API lists do not reshuffle", () => {
  const dir = dirOf();
  const doc = { dashboards: {}, roles: {}, revoked: {}, seeded: {} };
  for (const k of ["zeta", "alpha", "mid", "beta"]) doc.dashboards[k] = { ownerId: "u", orgId: "o", definition: def(k, "M") };
  seed(dir, doc); migrateToSqlite(dir);
  const s = new Store(join(dir, "store.json"));
  assert.deepEqual(Object.keys(s.read().dashboards), ["zeta", "alpha", "mid", "beta"]);
  s.change((d) => { d.dashboards.alpha.definition.title = "edited"; d.dashboards.aaa = { ownerId: "u", orgId: "o", definition: def("aaa", "M") }; delete d.dashboards.mid; });
  const live = Object.keys(s.read().dashboards); s.close();
  assert.deepEqual(live, ["zeta", "alpha", "beta", "aaa"], "an edit keeps its place, a new record goes last, a deleted one is gone");
  const again = new Store(join(dir, "store.json")); assert.deepEqual(Object.keys(again.read().dashboards), live, "same after a restart"); again.close();
});
