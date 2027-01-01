// Store engine control. `status` and `verify` are read-only. `request-sqlite` / `request-json` ask the RUNNING server to switch at its next start
// (it holds the instance lock, so nothing writes during the switch). `migrate` / `rollback` do it directly and only run when no server holds the data folder.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireInstanceLock } from "../src/instance-lock.mjs";
import { currentBackend, migrateToSqlite, paths, rehearse, rollbackToJson, verifyStore } from "../src/store-migrate.mjs";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const cmd = process.argv[2];
const show = (o) => console.log(JSON.stringify(o, null, 2));
if (cmd === "status" || cmd === "verify") show({ backend: currentBackend(dir), ...(cmd === "verify" ? verifyStore(dir) : {}) });
else if (cmd === "rehearse") show(rehearse(dir)); // read-only: migrates and rolls back a COPY in a scratch folder
else if (cmd === "request-sqlite" || cmd === "request-json") { writeFileSync(paths(dir).request, JSON.stringify({ want: cmd === "request-sqlite" ? "sqlite" : "json", at: new Date().toISOString() })); show({ requested: cmd, note: "applies when the server next starts" }); }
else if (cmd === "migrate" || cmd === "rollback") {
  const lock = await acquireInstanceLock(dir);
  if (!lock.held()) { console.error("A Nexus server is using this data folder. Use request-sqlite / request-json and restart it instead."); process.exit(1); }
  try { show(cmd === "migrate" ? migrateToSqlite(dir, { log: (e, f) => console.log(e, JSON.stringify(f)) }) : rollbackToJson(dir)); } finally { lock.release?.(); }
} else { console.error("usage: store-migrate.mjs status | verify | rehearse | request-sqlite | request-json | migrate | rollback"); process.exit(2); }
process.exit(0);
