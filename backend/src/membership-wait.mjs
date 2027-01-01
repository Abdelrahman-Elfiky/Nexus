// How long an MCP request may wait for "is this person still a member?". No answer in time is no answer: the wait is over, the
// request is refused, and whatever the lookup says later is never given to that request. Nothing is cached or remembered here.
import { MEMBERSHIP_TIMEOUT_MS } from "./commit.mjs";

export const MIN_LOOKUP_TIMEOUT_MS = 100;
export const MAX_LOOKUP_TIMEOUT_MS = 10000;
// Lookups really in flight. An abandoned lookup is cancelled and frees its place; one that ignores the signal keeps it.
export const MAX_PENDING_PER_PERSON = 64;
export const MAX_PENDING_TOTAL = 512;

export function checkLookupTimeout(ms) {
  if (!Number.isInteger(ms) || ms < MIN_LOOKUP_TIMEOUT_MS || ms > MAX_LOOKUP_TIMEOUT_MS)
    throw new Error(`the membership lookup timeout must be a whole number of milliseconds from ${MIN_LOOKUP_TIMEOUT_MS} to ${MAX_LOOKUP_TIMEOUT_MS}`);
  return ms;
}

/**
 * One limit for every request surface (/mcp, /api, the viewer) and for the lookups of the chat engine they start.
 * @param lookup (userId, orgId, { signal }) => answer. The signal aborts when nobody is waiting any more; a lookup may ignore it.
 * `forRequest(res)` is a lookup for one HTTP request (`null` for background work with no client to watch): it rejects after `timeoutMs`, as soon as the client goes away, or at once
 * when too many lookups are already outstanding. `stats()`: lookups not yet settled, and requests still waiting (each holds one
 * timer and one listener).
 */
export function createBoundedLookup({ lookup, timeoutMs = MEMBERSHIP_TIMEOUT_MS, maxPerPerson = MAX_PENDING_PER_PERSON, maxTotal = MAX_PENDING_TOTAL, log = (_event, _fields) => {} }) {
  checkLookupTimeout(timeoutMs);
  const outstanding = new Map();
  let pending = 0, waiting = 0;
  const unavailable = (reason) => Object.assign(new Error(`membership lookup: ${reason}`), { name: "MembershipUnavailable", reason });

  const forRequest = (res) => (userId, orgId) => {
    const refused = (reason) => { log("membership_wait_ended", { user: userId, org: orgId, reason }); return unavailable(reason); };
    if (res?.destroyed) return Promise.reject(refused("client_gone"));
    const person = JSON.stringify([orgId, userId]);
    if (pending >= maxTotal || (outstanding.get(person) ?? 0) >= maxPerPerson) return Promise.reject(refused("too_many_pending"));
    pending++; outstanding.set(person, (outstanding.get(person) ?? 0) + 1);
    const settled = () => { pending--; const n = outstanding.get(person) - 1; if (n) outstanding.set(person, n); else outstanding.delete(person); };
    const abort = new AbortController();

    return new Promise((resolve, reject) => {
      let over = false;
      const end = (answer, value) => { if (over) return; over = true; waiting--; clearTimeout(timer); res?.off("close", gone); answer(value); };
      const giveUp = (reason) => { if (over) return; end(reject, refused(reason)); abort.abort(); };
      const gone = () => giveUp("client_gone");
      const timer = setTimeout(() => giveUp("timed_out"), timeoutMs);
      waiting++;
      res?.once("close", gone);
      new Promise((r) => r(lookup(userId, orgId, { signal: abort.signal }))).finally(settled).then((v) => end(resolve, v), (e) => end(reject, e));
    });
  };

  return { forRequest, stats: () => ({ pending, waiting }) };
}
