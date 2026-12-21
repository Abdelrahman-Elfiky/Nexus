// Writes a person asked for. What a request was allowed to do when it arrived is not what it may do after waiting for the store
// lock, so the whole decision is made again INSIDE the lock, immediately before the change: session expiry, disconnect (and
// reconnect), current membership, current role, and ownership of what is being changed.
import { admit } from "./authz.mjs";

export const MEMBERSHIP_TIMEOUT_MS = 3000;
const refusal = (reason, message) => ({ ok: false, reason, path: "$", message });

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
        return a.ok ? a.actor : null;
      }, (fresh) => {
        const gate = allow(fresh);
        return gate.ok ? write(fresh) : refusal(gate.code, "Not allowed.");
      });
    } catch (e) {
      log("write_not_applied", { user: principal.userId, error: e?.code ?? e?.name });
      return refusal("store_unavailable", "The change was not saved. Try again.");
    }
  };
}
