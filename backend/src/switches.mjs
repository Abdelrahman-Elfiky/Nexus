// The operator's external-AI switches. Written only by the local operator command (src/admin.mjs); the web app only reads them.
// Default OFF. Missing, unreadable, malformed or expired means OFF. Read from disk on every question.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { replaceFile, withLock } from "./file-lock.mjs";

export const MAX_DAYS = 30;
const DAY = 86400000, ORG = /^[A-Za-z0-9_-]{1,128}$/;
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const exact = (o, keys) => plain(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const off = () => ({ version: 1, global: false, globalStamp: "none", orgs: {} });
const STAMP = /^[A-Za-z0-9-]{1,64}$/;

export function createSwitches(path, { audit = null, now = Date.now, lockTimeoutMs = 30000 } = {}) {
  function read() {
    try {
      const d = JSON.parse(readFileSync(path, "utf8"));
      if (!exact(d, ["version", "global", "globalStamp", "orgs"]) || !STAMP.test(d.globalStamp) || d.version !== 1 || typeof d.global !== "boolean" || !plain(d.orgs)) return null;
      for (const [org, e] of Object.entries(d.orgs)) if (!ORG.test(org) || !exact(e, ["enabledAt", "expiresAt", "stamp"]) || !STAMP.test(e.stamp) || !Number.isSafeInteger(e.enabledAt) || !Number.isSafeInteger(e.expiresAt)) return null;
      return d;
    } catch { return null; }
  }
  const write = (data) => replaceFile(path, JSON.stringify(data, null, 2));
  /** One change under the lock. False means it could not be completed: no lock, a damaged file, or a failed write. */
  function change(fn) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      return withLock(path, () => {
        // A file that is there but cannot be understood already means "everything off". It is never written over.
        const d = existsSync(path) ? read() : off();
        return d !== null && fn(d);
      }, { timeoutMs: lockTimeoutMs });
    } catch { return false; }
  }
  /** Identifies the switch-on in force for this organization, or null when external AI is off for it. */
  function stamp(orgId) {
    const d = read(), t = now();
    if (!d || d.global !== true || !Object.hasOwn(d.orgs, orgId)) return null;
    const e = d.orgs[orgId];
    return e.enabledAt <= t + 60000 && t < e.expiresAt && e.expiresAt - e.enabledAt <= MAX_DAYS * DAY ? `${d.globalStamp}.${e.stamp}` : null;
  }
  return {
    stamp,
    on: (orgId) => stamp(orgId) !== null,
    status() { return existsSync(path) ? read() ?? { error: "malformed: everything is off" } : off(); },
    // Turning something ON needs a confirmed audit line first. Turning something OFF happens regardless.
    setGlobal(value) {
      return change((d) => {
        if (value === true && !audit?.append("global_on")) return false;
        const next = value === true;
        // The mark changes only when the switch changes: asking for ON while it is ON ends no grant.
        write({ ...d, global: next, globalStamp: next && d.global ? d.globalStamp : randomUUID() });
        if (value !== true) return audit?.append("global_off") === true;
        return true;
      });
    },
    enableOrg(orgId, days) {
      if (!ORG.test(orgId) || !Number.isInteger(days) || days < 1 || days > MAX_DAYS) return false;
      return change((d) => {
        if (!audit?.append("org_enable", { org: orgId })) return false;
        const t = now();
        d.orgs[orgId] = { enabledAt: t, expiresAt: t + days * DAY, stamp: randomUUID() };
        write(d);
        return true;
      });
    },
    disableOrg(orgId) {
      return change((d) => {
        delete d.orgs[orgId];
        write(d);
        return audit?.append("org_disable", { org: orgId }) === true;
      });
    },
  };
}
