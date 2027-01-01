// SQLite backing for the Nexus store. The whole store is ONE logical document ({ collection: { key: record } } plus a few scalars); on disk every record is
// one row, so a change writes only the rows it touched, in ONE transaction. Reads are served from a frozen in-memory copy that is refreshed only when another
// process has committed (PRAGMA data_version). A change works on a copy-on-write draft: a record is copied the first time code touches it, and only touched
// records are compared and written. Nothing here knows what a dashboard or a proposal is.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";

const META = "__meta", REG = "__collections";
const isTable = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export function deepFreeze(v) { if (v !== null && typeof v === "object" && !Object.isFrozen(v)) { for (const k of Object.keys(v)) deepFreeze(v[k]); Object.freeze(v); } return v; }
const ownerOf = (v) => (isTable(v) && typeof (v.ownerId ?? v.userId) === "string" ? (v.ownerId ?? v.userId) : null);
/** A stable digest of a whole document: used to prove a migration or an export lost nothing. */
export const canonicalDigest = (doc) => {
  const c = (v) => Array.isArray(v) ? `[${v.map(c).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${c(v[k])}`).join(",")}}` : JSON.stringify(v);
  return createHash("sha256").update(c(doc)).digest("hex");
};

export class SqliteBacking {
  /** `ephemeral`: hold the database file open only while an operation runs (used by test runs that delete their folders). Production keeps one connection. */
  constructor(file, { busyMs = 30000, ephemeral = false } = {}) {
    this.file = file; this.busyMs = busyMs; this.ephemeral = ephemeral;
    this.#open();
    this.reload();
    if (ephemeral) this.#shut();
  }
  #checked = false;
  #open() {
    const file = this.file, busyMs = this.busyMs;
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout = ${busyMs};`); // first: opening and switching to WAL must also wait for another process, not fail
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
    this.db.exec(`CREATE TABLE IF NOT EXISTS entries (collection TEXT NOT NULL, key TEXT NOT NULL, owner TEXT, value TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (collection, key)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS entries_seq ON entries (seq);
      CREATE INDEX IF NOT EXISTS entries_owner ON entries (owner, collection) WHERE owner IS NOT NULL;`);
    if (this.#checked && this.ephemeral) {} else { // ephemeral (test-only) reopens check once; production opens once and always checks
    const ok = this.db.prepare("PRAGMA integrity_check").all();
    this.#checked = true;
    if (ok.length !== 1 || Object.values(ok[0])[0] !== "ok") throw Object.assign(new Error("the store database failed its integrity check"), { code: "store_damaged" });
    }
    this.q = {
      all: this.db.prepare("SELECT collection, key, value FROM entries ORDER BY seq"), // insertion order, as in the JSON file: lists keep their order across restarts
      put: this.db.prepare("INSERT INTO entries (collection, key, owner, value, seq) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM entries)) ON CONFLICT (collection, key) DO UPDATE SET owner = excluded.owner, value = excluded.value"),
      del: this.db.prepare("DELETE FROM entries WHERE collection = ? AND key = ?"),
      byOwner: this.db.prepare("SELECT collection, key, value FROM entries WHERE owner = ?"),
    };
  }
  #shut() { try { this.db?.close(); } catch { /* already closed */ } this.db = null; }
  /** Runs fn with a connection (opened and closed around it in ephemeral mode). */
  #depth = 0; #stamp = null;
  #with(fn) {
    if (!this.ephemeral || this.#depth > 0) { this.#depth++; try { return fn(); } finally { this.#depth--; } } // nested (a read inside a change): same connection
    // A new connection numbers its versions afresh, so (test-only) the file stamp says whether anyone changed the database since this object last looked.
    const stamp = () => this.#fileStamp();
    this.#open(); this.#depth = 1;
    if (this.#stamp === stamp() && this.base) this.seen = this.version(); else this.seen = -1;
    try { return fn(); } finally { this.#depth = 0; this.#shut(); this.#stamp = stamp(); }
  }
  version() { return Object.values(this.db.prepare("PRAGMA data_version").get())[0]; }
  reload() {
    const stamp = this.version(); // taken BEFORE the rows are read: a commit that lands while reading makes the next read reload again
    const doc = {}, texts = new Map();
    for (const { collection, key, value } of this.q.all.all()) {
      if (collection === META) { doc[key] = JSON.parse(value); continue; }
      if (collection === REG) { doc[key] ??= {}; continue; }
      (doc[collection] ??= {})[key] = JSON.parse(value);
      (texts.get(collection) ?? texts.set(collection, new Map()).get(collection)).set(key, value);
    }
    this.base = deepFreeze(doc); this.texts = texts; this.seen = stamp;
  }
  /** The current committed document (frozen). Refreshed first if another process committed since. */
  #fileStamp() { return ["", "-wal"].map((x) => { try { const t = statSync(this.file + x); return `${t.mtimeMs}:${t.size}`; } catch { return "-"; } }).join("|"); }
  read() {
    if (this.ephemeral && this.base && this.#stamp === this.#fileStamp()) return this.base; // test-only mode: nothing changed on disk, so no connection is needed at all
    return this.#with(() => { if (this.version() !== this.seen) this.reload(); return this.base; });
  }
  #fresh() { if (this.version() !== this.seen) this.reload(); return this.base; }
  get empty() { return Object.keys(this.base).length === 0; }
  /** Runs fn on a copy-on-write draft and commits what it touched in one transaction. Returns fn's result. Throws (and changes nothing) if fn or the write fails. */
  change(fn, check = () => {}) { return this.#with(() => this.#change(fn, check)); }
  #change(fn, check) {
    const base = this.#fresh(), colls = new Map(), cloned = new Set(), dirty = new Map(), scalars = new Map(), newColls = new Set();
    const mark = (c, k) => (dirty.get(c) ?? dirty.set(c, new Set()).get(c)).add(k);
    const collection = (c) => {
      if (!colls.has(c)) colls.set(c, { ...base[c] });
      const target = colls.get(c);
      return new Proxy(target, {
        get(t, k, r) {
          if (typeof k !== "string") return Reflect.get(t, k, r);
          const v = t[k];
          if (v !== null && typeof v === "object" && !newColls.has(c)) { if (!cloned.has(`${c}\u0000${k}`)) { t[k] = structuredClone(v); cloned.add(`${c}\u0000${k}`); } mark(c, k); return t[k]; }
          return v;
        },
        set(t, k, v) { t[k] = v; cloned.add(`${c}\u0000${String(k)}`); mark(c, String(k)); return true; },
        deleteProperty(t, k) { delete t[k]; mark(c, String(k)); return true; },
      });
    };
    const top = new Proxy({}, {
      get(_, k) {
        if (typeof k !== "string") return undefined;
        if (colls.has(k) || isTable(base[k])) return collection(k);
        return scalars.has(k) ? scalars.get(k) : base[k];
      },
      set(_, k, v) {
        // The caller keeps using the very object it assigned (`const all = d.x ??= {}`), so that object IS the collection; every record in it is written at commit.
        if (isTable(v)) { colls.set(k, v); newColls.add(k); }
        else scalars.set(k, v);
        return true;
      },
      has: (_, k) => colls.has(k) || k in base || scalars.has(k),
      ownKeys: () => [...new Set([...Object.keys(base), ...colls.keys(), ...scalars.keys()])],
      getOwnPropertyDescriptor: (_, k) => (colls.has(k) || k in base || scalars.has(k) ? { enumerable: true, configurable: true, value: undefined } : undefined),
    });
    const out = fn(top);
    check(top);
    const writes = [];
    for (const c of newColls) { const all = dirty.get(c) ?? dirty.set(c, new Set()).get(c); for (const k of Object.keys(colls.get(c))) all.add(k); }
    for (const [c, keys] of dirty) {
      const target = colls.get(c), had = this.texts.get(c);
      for (const k of keys) {
        if (Object.hasOwn(target, k)) { const text = JSON.stringify(target[k]); if (text !== had?.get(k)) writes.push(["put", c, k, text, target[k]]); }
        else if (had?.has(k)) writes.push(["del", c, k]);
      }
    }
    for (const c of newColls) if (!Object.hasOwn(base, c)) writes.push(["reg", c]);
    for (const [k, v] of scalars) if (JSON.stringify(v) !== JSON.stringify(base[k])) writes.push(["meta", k, JSON.stringify(v), v]);
    if (!writes.length) return out;
    let stamp;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Another process may have committed between our read and this lock: if so, our draft is stale. Fail closed; the caller's file lock normally prevents this.
      if (this.version() !== this.seen) { this.db.exec("ROLLBACK"); this.reload(); return this.#change(fn, check); }
      for (const w of writes) {
        if (w[0] === "put") this.q.put.run(w[1], w[2], ownerOf(w[4]), w[3]);
        else if (w[0] === "del") this.q.del.run(w[1], w[2]);
        else if (w[0] === "reg") this.q.put.run(REG, w[1], null, "1");
        else this.q.put.run(META, w[1], null, w[2]);
      }
      stamp = this.version(); // inside the write lock, so no other process can have committed between our check and here
      this.db.exec("COMMIT");
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* already ended */ } throw e; }
    // Committed: advance the in-memory copy by sharing every untouched record.
    const next = { ...base };
    for (const [c, keys] of dirty) {
      const target = colls.get(c), copy = { ...base[c] }, texts = new Map(this.texts.get(c) ?? []);
      for (const k of keys) { if (Object.hasOwn(target, k)) { copy[k] = deepFreeze(structuredClone(target[k])); texts.set(k, JSON.stringify(copy[k])); } else { delete copy[k]; texts.delete(k); } }
      next[c] = Object.freeze(copy); this.texts.set(c, texts);
    }
    for (const c of newColls) if (!next[c]) next[c] = Object.freeze({});
    for (const [k, v] of scalars) next[k] = deepFreeze(structuredClone(v));
    this.base = Object.freeze(next); this.seen = stamp;
    return out;
  }
  /** Every record naming this person as owner, straight from the owner index. */
  recordsOf(owner) { return this.#with(() => this.q.byOwner.all(owner).map((r) => ({ collection: r.collection, key: r.key, value: JSON.parse(r.value) }))); }
  /** Writes a whole document (used by migration into an EMPTY database, in one transaction). */
  importDoc(doc) { return this.#with(() => this.#import(doc)); }
  #import(doc) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [c, v] of Object.entries(doc)) {
        if (isTable(v)) { this.q.put.run(REG, c, null, "1"); for (const [k, rec] of Object.entries(v)) this.q.put.run(c, k, ownerOf(rec), JSON.stringify(rec)); }
        else this.q.put.run(META, c, null, JSON.stringify(v));
      }
      this.db.exec("COMMIT");
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* */ } throw e; }
    this.reload();
  }
  exportDoc() { return structuredClone(this.read()); }
  close() { this.#shut(); }
}
