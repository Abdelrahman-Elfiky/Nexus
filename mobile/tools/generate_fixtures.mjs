// Builds the SYNTHETIC demo dashboards in assets/demo/ by running the backend's real validator and query engine
// offline. The app only replays these saved results, so it contains no imitation query logic.
// It imports from the backend and writes only inside this project. No server, no network.
// Run: node tools/generate_fixtures.mjs [path-to-nexus-poc]
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";

const backend = pathToFileURL(resolve(process.argv[2] ?? fileURLToPath(new URL("../../backend", import.meta.url))) + "/").href;
const { runDashboard } = await import(`${backend}src/data.mjs`);
const { checkDashboard } = await import(`${backend}src/dashboards.mjs`);
const { demoDashboard } = await import(`${backend}test/demo.mjs`);

const NOW = Date.UTC(2026, 11, 21);
const ORG = "org_demo";
const PERIODS = ["24h", "7d", "30d", "90d", "1y", "all"];

const sales = { ...demoDashboard(), id: "demo-sales" };

const trends = {
  nds: 2, id: "demo-trends", revision: 1, title: "Revenue trends", description: "Synthetic data only",
  controls: [{ id: "region", type: "select", label: "Region", options: ["North", "South", "East"] }],
  data: {
    daily: { source: "sales", dataset: "data", select: ["date", "revenue", "orders", "region"], groupBy: ["date"], aggregates: [{ field: "revenue", fn: "sum", as: "revenue_sum" }, { field: "orders", fn: "sum", as: "orders_sum" }], sort: [{ field: "date", dir: "asc" }], range: { field: "date", preset: "30d" }, filter: [{ field: "region", op: "eq", control: "region" }] },
  },
  widgets: [
    { id: "region", type: "filter", control: "region" },
    { id: "revenue_line", type: "chart", title: "Revenue, last 30 days", data: "daily", chart: "line", x: "date", y: ["revenue_sum"] },
    { id: "orders_area", type: "chart", title: "Orders, last 30 days", data: "daily", chart: "area", x: "date", y: ["orders_sum"] },
  ],
  layout: { wide: [["region"], ["revenue_line", "orders_area"]], compact: [["region"], ["revenue_line"], ["orders_area"]] },
};

const operations = {
  nds: 2, id: "demo-operations", revision: 1, title: "Service health", description: "Synthetic data only",
  data: {
    services: { source: "operations", dataset: "data", select: ["service", "state", "checkedAt", "uptime"], sort: [{ field: "checkedAt", dir: "desc" }] },
    uptime: { source: "operations", dataset: "data", select: ["uptime"], aggregates: [{ field: "uptime", fn: "avg", as: "uptime_avg" }] },
  },
  widgets: [
    { id: "uptime", type: "metric", title: "Average uptime %", data: "uptime", value: { field: "uptime_avg" }, format: "number" },
    { id: "now", type: "status", title: "Services now", data: "services", field: "state", okValues: ["ok"] },
    { id: "events", type: "eventFeed", title: "Recent checks", data: "services", time: "checkedAt", message: "service", severity: "state" },
    { id: "restart", type: "action", title: "Maintenance", label: "Restart a service", action: { source: "operations", id: "restart" } },
  ],
  layout: { wide: [["uptime", "now"], ["events", "restart"]], compact: [["uptime"], ["now"], ["events"], ["restart"]] },
};

function choices(control) {
  if (control.type === "dateRange") return PERIODS;
  if (control.type === "toggle") return ["", "true", "false"];
  return ["", ...control.options.map(String)];
}
const combos = (controls) => controls.reduce((all, c) => all.flatMap((a) => choices(c).map((v) => ({ ...a, [c.id]: v }))), [{}]);
export const key = (values) => Object.keys(values).sort().map((k) => `${k}=${values[k] ?? ""}`).join("&");

const out = fileURLToPath(new URL("../assets/demo/", import.meta.url));
mkdirSync(out, { recursive: true });
const index = [];
for (const [definition, collection] of [[sales, "Commercial"], [trends, "Commercial"], [operations, "Operations"]]) {
  const checked = checkDashboard(definition);
  if (!checked.ok) throw new Error(`${definition.id}: ${checked.reason} at ${checked.path}`);
  const controls = definition.controls ?? [];
  const snapshots = {};
  for (const chosen of combos(controls)) {
    const result = runDashboard(ORG, definition, chosen, NOW);
    for (const [name, r] of Object.entries(result.data)) if (r.error) throw new Error(`${definition.id}.${name}: ${r.error} ${r.message ?? ""}`);
    snapshots[key(Object.fromEntries(controls.map((c) => [c.id, result.controls[c.id] === undefined ? "" : String(result.controls[c.id])])))] = result;
  }
  const file = `${definition.id}.json`;
  writeFileSync(out + file, JSON.stringify({ synthetic: true, generatedAt: new Date(NOW).toISOString(), collection, definition, snapshots }));
  index.push(file);
  console.log(file, Object.keys(snapshots).length, "snapshot(s)");
}
writeFileSync(out + "index.json", JSON.stringify({ synthetic: true, files: index }, null, 2) + "\n");
