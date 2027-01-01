// Spend guard for a real provider. It counts tokens (as reported by the provider's own usage figures) per person and overall, per UTC day,
// plus a cap for a single reply. It holds only a hashed subject and counts, never text.
//
// FAIL CLOSED: if anything about the budget is wrong (bad options, a configured state file that is missing, unreadable, corrupt or
// inconsistent, a failed write, an impossible usage figure), it refuses to be built or, once running, refuses every request. It never
// resets itself to zero to "recover". The only reset is the normal UTC day rollover.
//
// WHAT THIS IS NOT (see `guarantees`): it does not reserve spend before a request is sent, so one request can overshoot a cap by its full
// size; a crash loses the spend of requests in flight; it is not safe for two processes sharing one file; and check/record are separate
// steps, so parallel replies can pass the same check. It is a foundation, not a production-ready or crash-safe budget.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";

export class BudgetError extends Error { constructor(code, rule) { super(`${code}: ${rule}`); this.code = code; } }

const BRAND = Symbol("nexus.budget");
export const isBudget = (b) => !!b && typeof b === "object" && b[BRAND] === true && typeof b.check === "function" && typeof b.record === "function";

/** Hard bounds for the limits, in tokens. Nexus policy, not an Anthropic fact. */
export const BUDGET_LIMITS = Object.freeze({
  perUserDailyTokens: { def: 200000, min: 1, max: 1_000_000_000 },
  globalDailyTokens: { def: 1_000_000, min: 1, max: 10_000_000_000 },
  perReplyTokens: { def: 60000, min: 1, max: 100_000_000 },
});
const MAX_STATE_BYTES = 1 << 20, MAX_SUBJECTS = 10000, SUBJECT = /^[A-Za-z0-9_-]{1,64}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN_SUBJECTS = new Set(["__proto__", "constructor", "prototype"]);
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const bad = (rule) => new BudgetError("invalid_budget_config", rule);
const stateBad = (rule) => new BudgetError("budget_state_invalid", rule);

function validateState(raw, today) {
  if (!isPlain(raw)) throw stateBad("state is not an object");
  const keys = Object.keys(raw).sort().join(",");
  if (keys !== "day,global,users,version") throw stateBad("state has missing or unexpected fields");
  if (raw.version !== 1) throw stateBad("unknown state version");
  if (typeof raw.day !== "string" || !DAY.test(raw.day) || Number.isNaN(Date.parse(`${raw.day}T00:00:00Z`)) || new Date(`${raw.day}T00:00:00Z`).toISOString().slice(0, 10) !== raw.day) throw stateBad("day is not a valid date");
  if (raw.day > today) throw stateBad("state is dated in the future (clock moved back?)");
  if (!Number.isSafeInteger(raw.global) || raw.global < 0) throw stateBad("global total is not a non-negative integer");
  if (!isPlain(raw.users)) throw stateBad("users is not an object");
  const entries = Object.entries(raw.users);
  if (entries.length > MAX_SUBJECTS) throw stateBad("too many subjects");
  let sum = 0;
  for (const [k, v] of entries) {
    if (!SUBJECT.test(k) || FORBIDDEN_SUBJECTS.has(k)) throw stateBad("a subject key is not allowed");
    if (!Number.isSafeInteger(v) || v < 0) throw stateBad("a user total is not a non-negative integer");
    sum += v;
  }
  if (!Number.isSafeInteger(sum) || sum > raw.global) throw stateBad("user totals exceed the global total");
  return { day: raw.day, global: raw.global, users: new Map(entries) };
}

/** Explicitly create the state file for `statePath` (refuses to overwrite). Creation is a deliberate act, never a side effect of starting. */
export function initBudgetState(statePath, { now = Date.now } = {}) {
  if (typeof statePath !== "string" || !statePath) throw bad("statePath must be a non-empty string");
  if (existsSync(statePath)) throw new BudgetError("budget_state_exists", "refusing to overwrite an existing state file");
  writeAtomic(statePath, { version: 1, day: new Date(now()).toISOString().slice(0, 10), global: 0, users: {} });
}

function writeAtomic(path, obj) {
  const tmp = `${path}.${process.pid}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "wx"); writeSync(fd, JSON.stringify(obj)); fsyncSync(fd); closeSync(fd); fd = undefined;
    renameSync(tmp, path);
  } catch (e) {
    try { if (fd !== undefined) closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

export function createBudget(options = {}) {
  if (!isPlain(options)) throw bad("options must be a plain object");
  const known = new Set([...Object.keys(BUDGET_LIMITS), "now", "statePath"]);
  for (const k of Object.keys(options)) {
    if (!known.has(k)) throw bad(`${k} is not a known option`);
    if (options[k] === undefined) throw bad(`${k} must not be present with the value undefined`);
  }
  const lim = {};
  for (const [name, { def, min, max }] of Object.entries(BUDGET_LIMITS)) {
    const v = Object.hasOwn(options, name) ? options[name] : def;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) throw bad(`${name} must be an integer from ${min} to ${max}`);
    lim[name] = v;
  }
  const now = Object.hasOwn(options, "now") ? options.now : Date.now;
  if (typeof now !== "function") throw bad("now must be a function");
  const stamp = () => { const t = now(); if (typeof t !== "number" || !Number.isFinite(t)) throw new Error("clock"); return new Date(t).toISOString().slice(0, 10); };
  let today; try { today = stamp(); } catch { throw bad("now must return a valid time"); }
  const statePath = Object.hasOwn(options, "statePath") ? options.statePath : null;
  if (statePath !== null && (typeof statePath !== "string" || !statePath)) throw bad("statePath must be a non-empty string");

  let state = { day: today, global: 0, users: new Map() };
  let broken = null;
  if (statePath) {
    let text;
    try {
      if (!existsSync(statePath)) throw new BudgetError("budget_state_missing", "the configured state file does not exist (create it explicitly with initBudgetState)");
      const st = statSync(statePath);
      if (!st.isFile() || st.size > MAX_STATE_BYTES) throw stateBad("state file is not a regular file of acceptable size");
      text = readFileSync(statePath, "utf8");
    } catch (e) { throw e instanceof BudgetError ? e : new BudgetError("budget_state_unreadable", "the configured state file could not be read"); }
    let raw; try { raw = JSON.parse(text); } catch { throw stateBad("state file is not valid JSON"); }
    state = validateState(raw, today);
  }

  const fail = (why) => { broken = broken ?? why; return false; };
  const roll = () => { const t = stamp(); if (t < state.day) return fail("clock moved back"); if (t !== state.day) { state = { day: t, global: 0, users: new Map() }; } return true; };
  const persist = () => {
    if (!statePath) return true;
    try { writeAtomic(statePath, { version: 1, day: state.day, global: state.global, users: Object.fromEntries(state.users) }); return true; } catch { return fail("state write failed"); }
  };
  const guarded = (fn) => { try { return fn(); } catch { fail("unexpected error"); return null; } };
  const refuse = { ok: false, code: "budget_unavailable" };

  const budget = {
    [BRAND]: true,
    persistent: !!statePath,
    /** What this budget does and does NOT guarantee. Read before relying on it. */
    guarantees: Object.freeze({ failClosed: true, persistent: !!statePath, atomicFileReplace: !!statePath, reservesBeforeSend: false, countsAbortedOutput: false,
      checkThenRecordRaceFree: false, multiProcessSafe: false, crashSafeInFlight: false, productionReady: false }),
    /** May another request be sent? `replyTokens` is what the current reply has already used. */
    check(subject, replyTokens = 0) {
      return guarded(() => {
        if (broken) return refuse;
        if (typeof subject !== "string" || !SUBJECT.test(subject) || FORBIDDEN_SUBJECTS.has(subject)) return refuse;
        if (typeof replyTokens !== "number" || !Number.isFinite(replyTokens) || replyTokens < 0) return refuse;
        if (!roll()) return refuse;
        if (state.global >= lim.globalDailyTokens) return { ok: false, code: "budget_exceeded", scope: "global" };
        if ((state.users.get(subject) ?? 0) >= lim.perUserDailyTokens) return { ok: false, code: "budget_exceeded", scope: "user" };
        if (replyTokens >= lim.perReplyTokens) return { ok: false, code: "reply_budget_exceeded", scope: "reply" };
        return { ok: true };
      }) ?? refuse;
    },
    /** Add spend. An impossible figure or a failed write breaks the budget: from then on every check refuses. Never throws. */
    record(subject, tokens) {
      guarded(() => {
        if (broken) return;
        if (typeof subject !== "string" || !SUBJECT.test(subject) || FORBIDDEN_SUBJECTS.has(subject)) return fail("bad subject");
        if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens < 0) return fail("bad usage figure");
        if (tokens === 0) return;
        if (!roll()) return;
        const u = (state.users.get(subject) ?? 0) + tokens, g = state.global + tokens;
        if (!Number.isSafeInteger(u) || !Number.isSafeInteger(g)) return fail("total overflow");
        if (!state.users.has(subject) && state.users.size >= MAX_SUBJECTS) return fail("too many subjects");
        state.users.set(subject, u); state.global = g; persist();
      });
    },
    /** True once the budget has failed closed (the reason is deliberately not exposed). */
    get broken() { return broken !== null; },
    used(subject) { return guarded(() => { roll(); return { user: state.users.get(subject) ?? 0, global: state.global }; }) ?? { user: 0, global: 0 }; },
  };
  return budget;
}
