import { readFileSync } from "node:fs";
const want = {"@clerk/backend":"3.37.0","@modelcontextprotocol/node":"2.1.2","@modelcontextprotocol/server":"2.5.0",zod:"4.6.7","@modelcontextprotocol/core":"2.5.0","@opentelemetry/api":"1.9.1",hono:"4.13.24","@hono/node-server":"2.1.11","@clerk/shared":"4.53.0",standardwebhooks:"1.4.2","@tanstack/query-core":"5.108.7",dequal:"2.0.3","js-cookie":"3.0.8","glob-to-regexp":"0.4.1"};
const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
const got = Object.fromEntries(Object.entries(lock).filter(([k]) => k).map(([k, v]) => [k.replace(/^.*node_modules\//, ""), v.version]));
let bad = 0;
for (const [k, v] of Object.entries(got)) if (want[k] !== v) { console.log("UNEXPECTED", k, v); bad++; }
for (const k of Object.keys(want)) if (!got[k]) { console.log("MISSING", k); bad++; }
for (const [k, v] of Object.entries(lock)) if (k && (!v.resolved?.startsWith("https://registry.npmjs.org/") || !v.integrity || v.hasInstallScript)) { console.log("CHECK", k, v.resolved, !!v.integrity, v.hasInstallScript); bad++; }
console.log(`packages in lockfile: ${Object.keys(lock).length - 1}; problems: ${bad}`);
process.exit(bad ? 1 : 0);
