// Cross-process coordination for the JSON state files. Every read-modify-write of one of them holds its lock.
//
// The lock is a write transaction (BEGIN IMMEDIATE) on a side database, "<file>.lock", which holds no data. The operating system
// releases it when the holding process dies, so there is no age rule and no stale-lock recovery. node:sqlite is still marked
// experimental in Node 22; it needs no flag from Node 22.13 on. Local disks only: network and cloud-synced folders are not supported.
//
// FAIL CLOSED: if the lock cannot be had, or a write cannot be completed, an error is thrown and nothing is changed.
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class LockError extends Error { constructor(code) { super(code); this.name = "LockError"; this.code = code; } }

export const LOCK_TIMEOUT_MS = 5000;
// How long an ASYNCHRONOUS writer (a request waiting its turn behind other requests in this process) may queue for the lock. Waiting here does not block
// the event loop, and every turn costs a durable write (an fsync, ~40 ms on this disk and several times that under load), so a burst of simultaneous
// writers needs a longer bound than the 5 s a blocking caller gets. Still bounded and still fail-closed (lock_timeout -> "store_unavailable, try again");
// it stays below the 30 s request timeout.
export const QUEUE_TIMEOUT_MS = 20000;
// After an asynchronous holder lets go, this process waits this long before taking the same lock again, so that another process
// (the operator disconnecting someone) is not starved by a stream of requests.
const YIELD_MS = 25;
const RENAME_RETRY = new Set(["EPERM", "EACCES", "EBUSY"]);

// What this process is doing with each lock: "held" (an asynchronous holder is between steps), "open" (inside a locked section,
// further writes may join it) or "writing" (inside one read-modify-write: nothing may nest).
const state = new Map();
const queues = new Map();
const released = new Map();

const keyOf = (path) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pause = () => 1 + Math.random() * 3;

/** One attempt. Returns the release function, or null while another process holds the lock. */
function tryAcquire(path) {
  let db;
  try {
    db = new DatabaseSync(`${path}.lock`);
    db.exec("PRAGMA busy_timeout=0");
    db.exec("BEGIN IMMEDIATE");
  } catch (e) {
    try { db?.close(); } catch { /* nothing was taken */ }
    if ((e?.errcode & 0xff) === 5) return null;
    throw new LockError("lock_unavailable");
  }
  return () => {
    // Closing the connection ends the transaction even if the rollback itself fails.
    try { db.exec("ROLLBACK"); } catch { /* close releases */ } finally { db.close(); }
  };
}

/** Runs the synchronous `fn` holding the lock for `path`. Joins a section this process already has open. */
export function withLock(path, fn, { timeoutMs = LOCK_TIMEOUT_MS } = {}) {
  const key = keyOf(path), mode = state.get(key);
  if (mode === "open") return fn();
  // Waiting here for a holder in this same process would block the event loop it needs in order to finish.
  if (mode !== undefined) throw new LockError("lock_busy");
  const deadline = Date.now() + timeoutMs;
  let release;
  while (!(release = tryAcquire(path))) {
    if (Date.now() >= deadline) throw new LockError("lock_timeout");
    nap(pause());
  }
  state.set(key, "open");
  try { return fn(); } finally { state.delete(key); release(); }
}

/** Marks one read-modify-write inside a locked section, so that a second one cannot start inside it and be overwritten. */
export function writing(path, fn) {
  const key = keyOf(path), before = state.get(key);
  state.set(key, "writing");
  try { return fn(); } finally { state.set(key, before); }
}

/**
 * For work that must await something (a membership lookup) while holding the lock. `fn` receives `commit(syncFn)`, the only way
 * to write. Holders in this process take turns; `timeoutMs` covers the turn and the other processes together.
 */
export async function withLockAsync(path, fn, { timeoutMs = LOCK_TIMEOUT_MS } = {}) {
  const key = keyOf(path), deadline = Date.now() + timeoutMs;
  const previous = queues.get(key) ?? Promise.resolve();
  let done;
  queues.set(key, new Promise((r) => { done = r; }));
  await previous;
  try {
    const wait = (released.get(key) ?? 0) + YIELD_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    let release;
    for (;;) {
      if (Date.now() >= deadline) throw new LockError("lock_timeout");
      if ((release = tryAcquire(path))) break;
      await new Promise((r) => setTimeout(r, pause()));
    }
    state.set(key, "held");
    try {
      return await fn((syncFn) => {
        state.set(key, "open");
        try { return syncFn(); } finally { state.set(key, "held"); }
      });
    } finally {
      state.delete(key);
      release();
      released.set(key, Date.now());
    }
  } finally { done(); }
}

/**
 * Replaces `path` as a whole: own temporary file, then renamed over the old one. Call only while holding the lock.
 * `flush` (fsync before the rename) is on for authorization data. A flush takes tens of milliseconds, too slow for a reply that
 * writes as it streams, so conversations turn it off: a killed process still leaves the old or the new file, as before.
 * Windows can refuse a rename for a moment while another program has the file open: that is retried, then reported.
 */
export function replaceFile(path, text, { rename = renameSync, retryMs = 2000, flush = true } = {}) {
  const dir = dirname(path), prefix = `${basename(path)}.`;
  // Temporary files left by a process that died mid-write. Only the holder of the lock makes them, and that is now us.
  for (const name of readdirSync(dir)) {
    if (name.startsWith(prefix) && /^\d+\.[a-f0-9]{8}\.tmp$/.test(name.slice(prefix.length))) { try { unlinkSync(join(dir, name)); } catch { /* next time */ } }
  }
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "wx");
    writeFileSync(fd, text);
    if (flush) fsyncSync(fd);
    closeSync(fd); fd = undefined;
    const deadline = Date.now() + retryMs;
    for (;;) {
      try { rename(tmp, path); return; } catch (e) {
        if (!RENAME_RETRY.has(e?.code) || Date.now() >= deadline) throw e;
        nap(5);
      }
    }
  } catch (e) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already failing */ } }
    try { unlinkSync(tmp); } catch { /* never created, or removed by the next writer */ }
    throw e;
  }
}
