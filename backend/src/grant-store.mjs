// DURABLE storage for a person's own consent grants to an outside assistant (MCP clients such as Claude). A grant is written only after the person chose it
// in the phone app (consent.mjs), and ends only when the person turns it off, the workspace switch ends, the connection is disconnected, the
// membership ends or the policy version changes. It has NO clock expiry.
//
// What is stored: ids and a tier, nothing else. Never a message, a file, a column, a token or a name.
// Fail closed: a file that cannot be read exactly as written is set aside (renamed, never deleted or edited) and the system starts with NO grants;
// nothing is ever granted, restored or guessed from damaged data. Writes are atomic (temp file, fsync, rename) under the same cross-process lock as the store.
import { existsSync, readFileSync, renameSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { replaceFile, withLock, writing } from "./file-lock.mjs";

const TIERS = new Set(["T0", "T1", "T2", "T3"]);
const FIELDS = ["kind", "userId", "orgId", "clientId", "recipient", "tier", "policyVersion", "membershipId", "grantedAt", "epoch", "switchStamp"];
const ID = /^[\x21-\x7e]{1,200}$/;
const STAMP = /^[\x21-\x7e]{0,200}$/; // an epoch is "" until a connection has ever been marked
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Exactly the persisted shape, or null. A grant that is not exactly this is never loaded. */
export function cleanGrant(g, { isClientId, policyVersion, now }) {
  if (!plain(g) || Object.keys(g).length !== FIELDS.length || !FIELDS.every((k) => Object.hasOwn(g, k))) return null;
  if (g.kind !== "mcp" || !TIERS.has(g.tier) || g.policyVersion !== policyVersion) return null;
  for (const k of ["userId", "orgId", "membershipId", "switchStamp"]) if (typeof g[k] !== "string" || !ID.test(g[k])) return null;
  if (typeof g.epoch !== "string" || !STAMP.test(g.epoch)) return null;
  if (!isClientId(g.clientId) || g.recipient !== g.clientId) return null;
  if (!Number.isSafeInteger(g.grantedAt) || g.grantedAt <= 0 || g.grantedAt > now + 24 * 3600 * 1000) return null;
  return { kind: "mcp", userId: g.userId, orgId: g.orgId, clientId: g.clientId, recipient: g.recipient, tier: g.tier, policyVersion: g.policyVersion,
    membershipId: g.membershipId, grantedAt: g.grantedAt, epoch: g.epoch, switchStamp: g.switchStamp };
}

export const persistable = (g) => ({ kind: "mcp", userId: g.userId, orgId: g.orgId, clientId: g.clientId, recipient: g.recipient, tier: g.tier, policyVersion: g.policyVersion,
  membershipId: g.membershipId, grantedAt: g.grantedAt, epoch: g.epoch, switchStamp: g.switchStamp });

/**
 * @param {string} path  the grants file
 * @param {{ isClientId: (v: any) => boolean, policyVersion: number, now?: () => number, lockTimeoutMs?: number }} o
 */
export function createGrantStore(path, { isClientId, policyVersion, now = Date.now, lockTimeoutMs = 30000 }) {
  /**
   * Reads the file once. Returns { grants, setAside }. A missing file is simply "no grants". An unreadable, malformed or incompatible file is renamed to
   * `<name>.set-aside-<time>` (kept for the operator) and "no grants" is returned. `usable:false` means it could not even be set aside: nothing may be granted.
   */
  function load() {
    if (!existsSync(path)) return { grants: [], setAside: null, usable: true };
    let parsed = null, ok = false;
    try {
      const d = JSON.parse(readFileSync(path, "utf8"));
      if (plain(d) && Object.keys(d).length === 2 && d.version === 1 && Array.isArray(d.grants)) {
        const out = [], seen = new Set();
        ok = true;
        for (const raw of d.grants) {
          const g = cleanGrant(raw, { isClientId, policyVersion, now: now() });
          const key = g && JSON.stringify([g.orgId, g.userId, g.clientId]);
          if (!g || seen.has(key)) { ok = false; break; } // one damaged or duplicated record makes the whole file untrustworthy
          seen.add(key); out.push(g);
        }
        if (ok) parsed = out;
      }
    } catch { ok = false; }
    if (ok) return { grants: parsed, setAside: null, usable: true };
    const aside = join(dirname(path), `${basename(path)}.set-aside-${now()}`);
    try { renameSync(path, aside); return { grants: [], setAside: aside, usable: true }; } catch { return { grants: [], setAside: null, usable: false }; }
  }

  /** Writes the complete list atomically. Throws if it could not be completed; the caller then treats the change as not made. */
  function save(grants) {
    const text = JSON.stringify({ version: 1, grants: grants.map(persistable) }, null, 2);
    withLock(path, () => writing(path, () => replaceFile(path, text)), { timeoutMs: lockTimeoutMs });
  }

  return { load, save };
}
