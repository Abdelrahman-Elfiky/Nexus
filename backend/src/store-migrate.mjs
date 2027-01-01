// JSON -> SQLite migration and its rollback. The original store.json is never deleted or rewritten by the migration; the switch is one small marker file
// written LAST, so an interruption at any point leaves the system on the engine it was on. Everything is verified before the marker moves.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { SqliteBacking, canonicalDigest } from "./store-sqlite.mjs";
import { replaceFile, withLock } from "./file-lock.mjs";

const BASE = ["dashboards", "roles", "revoked", "seeded"];
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
const withBase = (doc) => { for (const k of BASE) doc[k] ??= {}; return doc; };
const counts = (doc) => Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, v !== null && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).length : 1]));
export const paths = (dir) => ({ json: join(dir, "store.json"), sqlite: join(dir, "store.sqlite"), tmp: join(dir, "store.sqlite.migrating"), marker: join(dir, "store-backend.json"), request: join(dir, "store-backend-request.json"), backups: join(dir, "backups") });
export function currentBackend(dir) { try { return JSON.parse(readFileSync(paths(dir).marker, "utf8")).backend === "sqlite" ? "sqlite" : "json"; } catch { return "json"; } }
const dropDb = (file) => { for (const s of ["", "-wal", "-shm"]) rmSync(file + s, { force: true }); };

export function migrateToSqlite(dir, opts = {}) {
  // The JSON store stays locked from the snapshot until the marker moves, so no other program (admin.mjs) can write a change that would be left behind.
  return withLock(paths(dir).json, () => migrate(dir, opts), { timeoutMs: 60000 });
}
function migrate(dir, { log = () => {} } = {}) {
  const p = paths(dir);
  if (currentBackend(dir) === "sqlite") return { status: "already_sqlite" };
  mkdirSync(p.backups, { recursive: true });
  // One consistent snapshot: nothing else may write the JSON store while it is read and copied.
  const snap = existsSync(p.json) ? (() => { const bytes = readFileSync(p.json); const backup = join(p.backups, `store-pre-sqlite-${stamp()}.json`); copyFileSync(p.json, backup); return { bytes, backup }; })() : { bytes: Buffer.from("{}"), backup: null };
  if (snap.backup && sha(readFileSync(snap.backup)) !== sha(snap.bytes)) throw Object.assign(new Error("the backup does not match the store: migration stopped, nothing changed"), { code: "backup_mismatch" });
  const doc = withBase(JSON.parse(snap.bytes.toString("utf8")));
  dropDb(p.tmp); // a leftover of an interrupted earlier attempt (never a live database: that name is only used here)
  const db = new SqliteBacking(p.tmp);
  try {
    db.importDoc(doc);
    const back = db.exportDoc();
    if (canonicalDigest(back) !== canonicalDigest(doc)) throw Object.assign(new Error("the migrated database does not match the original store: nothing was switched"), { code: "verify_failed" });
    const n = counts(doc), m = counts(back);
    for (const k of Object.keys(n)) if (n[k] !== m[k]) throw Object.assign(new Error(`record count differs in ${k}`), { code: "verify_failed" });
    db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch (e) { db.close(); dropDb(p.tmp); throw e; }
  db.close();
  if (existsSync(p.sqlite)) renameSync(p.sqlite, `${p.sqlite}.old-${stamp()}`); // an earlier, abandoned database: kept, never reused
  for (const s of ["-wal", "-shm"]) rmSync(p.sqlite + s, { force: true });
  renameSync(p.tmp, p.sqlite);
  // Verify again from the file now in place, opened fresh: what the server will open is what was checked.
  { const fin = new SqliteBacking(p.sqlite); let again; try { again = fin.exportDoc(); } finally { fin.close(); }
    if (canonicalDigest(again) !== canonicalDigest(doc)) { renameSync(p.sqlite, `${p.sqlite}.failed-${stamp()}`); throw Object.assign(new Error("the database in place does not match the original store: nothing was switched"), { code: "verify_failed" }); } }
  const info = { backend: "sqlite", migratedAt: new Date().toISOString(), originalSha256: sha(snap.bytes), digest: canonicalDigest(doc), counts: counts(doc), backup: snap.backup };
  replaceFile(p.marker, JSON.stringify(info, null, 2)); // LAST: from here on the server opens SQLite
  log("store_migrated", { counts: info.counts });
  return { status: "migrated", ...info };
}

/** Exports SQLite back into store.json (the previous JSON file is copied aside first) and points the marker back at JSON. The database file is kept. */
export function rollbackToJson(dir, { log = () => {} } = {}) {
  const p = paths(dir);
  if (currentBackend(dir) !== "sqlite") return { status: "already_json" };
  mkdirSync(p.backups, { recursive: true });
  const db = new SqliteBacking(p.sqlite);
  let doc; try { doc = db.exportDoc(); } finally { db.close(); }
  const aside = existsSync(p.json) ? join(p.backups, `store-pre-rollback-${stamp()}.json`) : null;
  if (aside) copyFileSync(p.json, aside);
  withLock(p.json, () => replaceFile(p.json, JSON.stringify(doc, null, 2)), { timeoutMs: 30000 });
  if (canonicalDigest(JSON.parse(readFileSync(p.json, "utf8"))) !== canonicalDigest(doc)) throw Object.assign(new Error("the exported JSON does not match the database: the marker was not changed"), { code: "verify_failed" });
  replaceFile(p.marker, JSON.stringify({ backend: "json", rolledBackAt: new Date().toISOString(), digest: canonicalDigest(doc), previousJson: aside }, null, 2));
  renameSync(p.sqlite, `${p.sqlite}.rolledback-${stamp()}`);
  for (const s of ["-wal", "-shm"]) rmSync(p.sqlite + s, { force: true });
  log("store_rolled_back", {});
  return { status: "rolled_back", counts: counts(doc), previousJson: aside };
}

/** Integrity report of whichever engine is current. */
export function verifyStore(dir) {
  const p = paths(dir), backend = currentBackend(dir);
  if (backend === "sqlite") { const db = new SqliteBacking(p.sqlite); try { const d = db.exportDoc(); return { backend, ok: true, digest: canonicalDigest(d), counts: counts(d) }; } finally { db.close(); } }
  const d = existsSync(p.json) ? JSON.parse(readFileSync(p.json, "utf8")) : {};
  return { backend, ok: true, digest: canonicalDigest(withBase(d)), counts: counts(d) };
}

/** Called by the server at startup, under the instance lock (so nothing else writes). Honors a request file; a failed attempt is logged and the current engine stays. */
export function prepareStore(dir, log = () => {}) {
  const p = paths(dir);
  if (!existsSync(p.request)) return;
  let want; try { want = JSON.parse(readFileSync(p.request, "utf8")).want; } catch { want = null; }
  try {
    if (want === "sqlite") migrateToSqlite(dir, { log });
    else if (want === "json") rollbackToJson(dir, { log });
    else { log("store_request_ignored", { reason: "unreadable request" }); }
    rmSync(p.request, { force: true });
  } catch (e) { log("store_switch_failed", { want, code: e?.code ?? "error", message: String(e?.message ?? e).slice(0, 200) }); rmSync(p.request, { force: true }); }
}

/** Read-only rehearsal: copies the JSON store into a scratch folder, migrates it there, verifies, rolls it back, and verifies again. Touches nothing in `dir`. */
export function rehearse(dir) {
  const p = paths(dir), scratch = mkdtempSync(join(tmpdir(), "nx-rehearse-"));
  try {
    if (existsSync(p.json)) copyFileSync(p.json, join(scratch, "store.json"));
    const originalSha = sha(existsSync(p.json) ? readFileSync(p.json) : Buffer.from(""));
    const m = migrateToSqlite(scratch);
    const back = rollbackToJson(scratch);
    const after = withBase(JSON.parse(readFileSync(join(scratch, "store.json"), "utf8")));
    const source = withBase(existsSync(p.json) ? JSON.parse(readFileSync(p.json, "utf8")) : {});
    return { ok: m.status === "migrated" && back.status === "rolled_back" && canonicalDigest(after) === canonicalDigest(source), counts: m.counts, digest: m.digest, backupIdentical: m.backup ? sha(readFileSync(m.backup)) === originalSha : null, liveJsonSha256: originalSha };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
