// Append-only audit lines holding fixed, minimal metadata: never message text, arguments, results, names, addresses or secrets.
// `append` returns true only if the line was written AND flushed (fsync). What Windows guarantees behind that flush is not verified.
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const EVENTS = new Set(["grant", "revoke", "global_on", "global_off", "org_enable", "org_disable"]);
const FIELDS = ["user", "org", "client", "tier", "policy"];
const clean = (v) => (typeof v === "number" ? v : typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v) ? v : undefined);

export function createAudit(path, { now = Date.now } = {}) {
  return {
    append(event, fields = {}) {
      if (!EVENTS.has(event)) return false;
      const line = JSON.stringify({ ts: new Date(now()).toISOString(), event, ...Object.fromEntries(FIELDS.map((k) => [k, clean(fields[k])])) }) + "\n";
      let fd;
      try {
        mkdirSync(dirname(path), { recursive: true });
        fd = openSync(path, "a");
        const bytes = Buffer.from(line);
        if (writeSync(fd, bytes) !== bytes.length) return false;
        fsyncSync(fd);
        closeSync(fd); fd = undefined;
        return true;
      } catch {
        return false;
      } finally {
        if (fd !== undefined) { try { closeSync(fd); } catch { /* already reported as failed */ } }
      }
    },
  };
}
