// Read-only. Usage: node scripts/verify-from-log.mjs [log file]   (default .state/backend.log). Prints labels only, no ids.
import { readFileSync } from "node:fs";
import { analyzeLog } from "../src/log-evidence.mjs";
console.log(JSON.stringify(analyzeLog(readFileSync(process.argv[2] ?? new URL("../.state/backend.log", import.meta.url), "utf8")), null, 2));
