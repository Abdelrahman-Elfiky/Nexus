// Copies the BUILT Nexus code and contracts this product reuses into vendor/. The Nexus project is only read.
// Run after rebuilding Nexus: node scripts/sync-vendor.mjs
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const nexus = process.env.NEXUS_DIR ?? fileURLToPath(new URL("../../legacy/hub-agent", import.meta.url));
const to = fileURLToPath(new URL("../vendor/", import.meta.url));
const files = {
  "packages/protocol-ts/dist/contracts/documents.js": "documents.js",
  "packages/protocol-ts/dist/contracts/schema.js": "schema.js",
  "protocol/contracts/v1/dashboard.schema.json": "dashboard.schema.json",
  "protocol/contracts/v1/workspace.schema.json": "workspace.schema.json",
  "protocol/contracts/v1/query.schema.json": "query.schema.json",
  "services/agent/dist/core/query.js": "nexus/core/query.js",
  "services/agent/dist/core/tabular.js": "nexus/core/tabular.js",
  "services/agent/dist/connectors/types.js": "nexus/connectors/types.js",
  "services/agent/dist/connectors/transform.js": "nexus/connectors/transform.js",
};
for (const d of ["nexus/core", "nexus/connectors"]) mkdirSync(to + d, { recursive: true });
for (const [from, name] of Object.entries(files)) cpSync(`${nexus}/${from}`, to + name);
writeFileSync(`${to}README.txt`, `Copied from ${nexus} by scripts/sync-vendor.mjs. Do not edit here.\n${Object.keys(files).join("\n")}\n`);
console.log(`${Object.keys(files).length} files copied`);
