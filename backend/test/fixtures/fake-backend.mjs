// Stands in for src/server.mjs in the supervisor test: answers the health URL like Nexus; MODE=crash-once exits 1.5 s after the FIRST start only; MODE=hang stops answering.
import { createServer } from "node:http";
import { existsSync, writeFileSync } from "node:fs";
const origin = process.env.NEXUS_PUBLIC_ORIGIN, flag = process.env.FAKE_FLAG;
let hung = false;
createServer((req, res) => { if (hung) return; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ resource: `${origin}/mcp` })); }).listen(Number(process.env.NEXUS_SUP_PORT), "127.0.0.1");
console.log("fake backend listening");
if (process.env.MODE === "crash-once" && !existsSync(flag)) { writeFileSync(flag, "1"); setTimeout(() => process.exit(1), 1500); }
if (process.env.MODE === "hang-once" && !existsSync(flag)) { writeFileSync(flag, "1"); setTimeout(() => { hung = true; }, 1500); }
