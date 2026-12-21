// The operator's external-AI switches. Written only by the local operator command (src/admin.mjs); the web app only reads them.
// Default OFF. Missing, unreadable, malformed or expired means OFF. Read from disk on every question.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export const MAX_DAYS = 30;
const DAY = 86400000, ORG = /^[A-Za-z0-9_-]{1,128}$/;
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const exact = (o, keys) => plain(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const off = () => ({ version: 1, global: false, globalStamp: "none", orgs: {} });
const STAMP = /^[A-Za-z0-9-]{1,64}$/;

export function createSwitches(path, { audit = null, now = Date.now } = {}) {
  function read() {
    try {
      const d = JSON.parse(readFileSync(path, "utf8"));
      if (!exact(d, ["version", "global", "globalStamp", "orgs"]) || !STAMP.test(d.globalStamp) || d.version !== 1 || typeof d.global !== "boolean" || !plain(d.orgs)) return null;
      for (const [org, e] of Object.entries(d.orgs)) if (!ORG.test(org) || !exact(e, ["enabledAt", "expiresAt", "stamp"]) || !STAMP.test(e.stamp) || !Number.isSafeInteger(e.enabledAt) || !Number.isSafeInteger(e.expiresAt)) return null;
      return d;
    } catch { return null; }
  }
  function write(data) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`, fd = openSync(tmp, "w");
    try { writeSync(fd, JSON.stringify(data, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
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
      if (value === true && !audit?.append("global_on")) return false;
      const d = read() ?? off(), next = value === true;
      // The mark changes only when the switch changes: asking for ON while it is ON ends no grant.
      write({ ...d, global: next, globalStamp: next && d.global ? d.globalStamp : randomUUID() });
      if (value !== true) return audit?.append("global_off") === true;
      return true;
    },
    enableOrg(orgId, days) {
      if (!ORG.test(orgId) || !Number.isInteger(days) || days < 1 || days > MAX_DAYS || !audit?.append("org_enable", { org: orgId })) return false;
      const d = read() ?? off(), t = now();
      d.orgs[orgId] = { enabledAt: t, expiresAt: t + days * DAY, stamp: randomUUID() };
      write(d);
      return true;
    },
    disableOrg(orgId) {
      const d = read() ?? off();
      delete d.orgs[orgId];
      write(d);
      return audit?.append("org_disable", { org: orgId }) === true;
    },
  };
}
