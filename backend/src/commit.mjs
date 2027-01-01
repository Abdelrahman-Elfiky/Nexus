// Writes a person asked for. What a request was allowed to do when it arrived is not what it may do after waiting for the store
// lock, so the whole decision is made again INSIDE the lock, immediately before the change: session expiry, disconnect (and
// reconnect), current membership, current role, and ownership of what is being changed.
import { admit } from "./authz.mjs";

export const MEMBERSHIP_TIMEOUT_MS = 3000;
const refusal = (reason, message) => ({ ok: false, reason, path: "$", message });
// A membership question that could not be ANSWERED (identity provider unreachable or too slow) is not an answer of "no": the change is not applied either way,
// but the caller is told to try again. A confirmed non-member is still the plain refusal. Nothing is ever allowed on an unanswered question.
const UNANSWERED = "membership could not be confirmed";
const unavailable = () => refusal("temporarily_unavailable", "The identity provider could not be reached. Try again.");

export const within = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Object.assign(new Error("membership check timed out"), { name: "MembershipTimeout" })), ms);
  promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

/**
 * @param principal the verified identity (never a tool argument). Its role is ignored and read again.
 * @param since `epoch`: the connection mark read BEFORE the request was first admitted. `expiresAt`: token expiry in seconds.
 * Returns commit(allow, write): `allow(freshActor)` answers { ok, code } and `write(freshActor)` makes the change. Both run under
 * the lock. Anything that goes wrong means nothing was applied; it never rejects.
 */
export function createCommit({ store, isMember, principal, epoch, expiresAt = undefined, log = (_event, _fields) => {}, membershipTimeoutMs = MEMBERSHIP_TIMEOUT_MS }) {
  return async function commit(allow, write) {
    try {
      return await store.authorized(async () => {
        if (typeof expiresAt === "number" && expiresAt * 1000 <= Date.now()) return null;
        if (store.connectionEpoch(principal.userId, principal.clientId) !== epoch) return null;
        const a = await within(admit(principal, { store, isMember }), membershipTimeoutMs);
        if (!a.ok && a.reason === UNANSWERED) throw Object.assign(new Error(UNANSWERED), { name: "MembershipTimeout" });
        return a.ok ? a.actor : null;
      }, (fresh) => {
        const gate = allow(fresh);
        return gate.ok ? write(fresh) : refusal(gate.code, "Not allowed.");
      });
    } catch (e) {
      log("write_not_applied", { user: principal.userId, error: e?.code ?? e?.name });
      return e?.name === "MembershipTimeout" ? unavailable() : refusal("store_unavailable", "The change was not saved. Try again.");
    }
  };
}

/** How old a membership answer may be when a change is made on the strength of it. */
export const MAX_ANSWER_AGE_MS = 1000;

/** Remembers, per person and organization, how often this process has been told that a membership ended or was replaced. */
export function createMembershipWatch() {
  const ids = new Map(), changes = new Map();
  const key = (userId, orgId) => JSON.stringify([orgId, userId]);
  return {
    mark: (userId, orgId) => changes.get(key(userId, orgId)) ?? 0,
    note(userId, orgId, answer) {
      const k = key(userId, orgId), id = typeof answer === "string" ? answer : null;
      if (!answer || (id && ids.has(k) && ids.get(k) !== id)) changes.set(k, (changes.get(k) ?? 0) + 1);
      if (!answer) ids.delete(k); else if (id) ids.set(k, id);
    },
  };
}

const ANSWER_ATTEMPTS = 3;

/**
 * The same contract as createCommit, for every HTTP route: the membership lookup is made BEFORE the store lock is taken, so the
 * lock is never held while waiting for the network. Inside the lock, synchronously: everything Nexus itself holds is read again
 * (token expiry, disconnect, role, ownership), and the answer is refused if a later one contradicted it. An answer that grew too
 * old while waiting for the lock is not used: the question is asked again, outside the lock, up to three times.
 * `isMember` must bound its own wait and report every answer to `watch`.
 */
export function createVerifiedCommit({ store, isMember, watch, principal, epoch, expiresAt = undefined, log = (_event, _fields) => {}, now = Date.now }) {
  const unchanged = () => !(typeof expiresAt === "number" && expiresAt * 1000 <= now()) &&
    store.connectionEpoch(principal.userId, principal.clientId) === epoch && !store.isRevoked(principal.userId, principal.clientId);
  return async function commit(allow, write) {
    try {
      for (let attempt = 1; attempt <= ANSWER_ATTEMPTS; attempt++) {
        if (!unchanged()) return refusal("forbidden", "Not allowed.");
        const mark = watch.mark(principal.userId, principal.orgId);
        const a = await admit(principal, { store, isMember });
        if (!a.ok) return a.reason === UNANSWERED ? unavailable() : refusal("forbidden", "Not allowed.");
        const answered = now();
        let stale = false;
        const result = await store.authorized(async () => {
          if (!unchanged() || watch.mark(principal.userId, principal.orgId) !== mark) return null;
          if (now() - answered > MAX_ANSWER_AGE_MS) { stale = true; return null; }
          return { ...a.actor, role: store.role(principal.userId, principal.orgId) };
        }, (fresh) => {
          const gate = allow(fresh);
          return gate.ok ? write(fresh) : refusal(gate.code, "Not allowed.");
        });
        if (!stale) return result;
        log("write_not_applied", { user: principal.userId, error: "membership_answer_too_old", attempt });
      }
      return refusal("store_unavailable", "The change was not saved. Try again.");
    } catch (e) {
      log("write_not_applied", { user: principal.userId, error: e?.code ?? e?.name });
      return refusal("store_unavailable", "The change was not saved. Try again.");
    }
  };
}
