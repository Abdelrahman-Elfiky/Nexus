// The REAL Nexus dashboard validator and schema (copies of the built files in the Nexus project).
import { readFileSync } from "node:fs";
import { validateDocument } from "../vendor/documents.js";

const schema = (name) => JSON.parse(readFileSync(new URL(`../vendor/${name}.schema.json`, import.meta.url), "utf8"));
export const SCHEMAS = { dashboard: schema("dashboard"), workspace: schema("workspace") };
const contracts = { schemas: { "nexus:dashboard-2": SCHEMAS.dashboard, "nexus:workspace-1": SCHEMAS.workspace, "nexus:query-1": schema("query") } };

export const checkDashboard = (definition) => validateDocument("dashboard", JSON.stringify(definition), contracts);

export const checkWorkspace = (definition) => validateDocument("workspace", JSON.stringify(definition), contracts);

export const sampleDashboard = (id, title, markdown) => ({
  nds: 2, id, revision: 1, title, data: {},
  widgets: [{ id: "summary", type: "text", markdown }],
  layout: { wide: [["summary"]], compact: [["summary"]] },
});
