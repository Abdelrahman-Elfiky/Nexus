// Append-only audit lines holding fixed, minimal metadata: never message text, arguments, results, names, addresses or secrets.
// `append` returns true only if the line was written AND flushed (fsync). What Windows guarantees behind that flush is not verified.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, existsSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { replaceFile, withLock } from "./file-lock.mjs";

const EVENTS = new Set(["grant", "revoke", "global_on", "global_off", "org_enable", "org_enable_standing", "org_disable", "sharing_denied", "account_deletion_requested", "account_deletion_cancelled", "account_data_removed", "account_deleted"]);
const FIELDS = ["user", "org", "client", "tier", "policy"];
const clean = (v) => (typeof v === "number" ? v : typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v) ? v : undefined);

export function createAudit(path, { now = Date.now } = {}) {
  return {
    /**
     * After an account is deleted its ids are replaced by the given one-way labels in every earlier line (history is kept, the identity is not). Returns the number
     * of lines changed, or -1 if the file could not be rewritten (nothing is then claimed). Not silent: the caller records an event afterwards.
     */
    pseudonymize(labels) {
      try {
        if (!existsSync(path)) return 0;
        let changed = 0;
        const out = readFileSync(path, "utf8").split("\n").map((line) => {
          if (!line) return line;
          let o; try { o = JSON.parse(line); } catch { return line; }
          let hit = false;
          for (const k of ["user", "org"]) if (typeof o[k] === "string" && Object.hasOwn(labels, o[k])) { o[k] = labels[o[k]]; hit = true; }
          if (hit) changed++;
          return hit ? JSON.stringify(o) : line;
        }).join("\n");
        if (changed > 0) withLock(path, () => replaceFile(path, out));
        return changed;
      } catch { return -1; }
    },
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
