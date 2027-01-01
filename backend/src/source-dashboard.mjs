// A CONTROLLED mapping from an uploaded source to a dashboard. The person (or the app for them) chooses only which of the source's own columns
// to group by and which to measure, and how; this module writes the whole query and layout. No query text, source id, organization or widget
// ever comes from the caller, and every column must exist in the source with a suitable type.
import { checkDashboard } from "./dashboards.mjs";

const AGGREGATES = ["sum", "avg", "min", "max", "count"];
const CHARTS = ["bar", "line", "area", "pie"];
const NUMERIC = new Set(["integer", "number"]);
const fail = (path, message) => ({ ok: false, reason: "invalid_mapping", path, message });

/** @param {{id:string,name:string,fields:{name:string,type:string}[]}} source @param {any} m */
export function dashboardFromSource(source, m) {
  if (m === null || typeof m !== "object" || Array.isArray(m)) return fail("$", "Send a mapping.");
  const extra = Object.keys(m).find((k) => !["title", "dimension", "measure", "aggregate", "chart"].includes(k));
  if (extra) return fail(`$.${extra}`, "That choice is not recognized.");
  const type = (name) => source.fields.find((f) => f.name === name)?.type;
  const title = typeof m.title === "string" ? m.title.trim() : `${source.name} summary`;
  if (title === "" || title.length > 80 || /[\u0000-\u001f\u007f]/.test(title)) return fail("$.title", "Give the dashboard a title of 1 to 80 characters.");
  const aggregate = m.aggregate ?? "sum", chart = m.chart ?? "bar";
  if (!AGGREGATES.includes(aggregate)) return fail("$.aggregate", `Choose one of: ${AGGREGATES.join(", ")}.`);
  if (!CHARTS.includes(chart)) return fail("$.chart", `Choose one of: ${CHARTS.join(", ")}.`);
  const dimension = m.dimension;
  if (typeof dimension !== "string" || type(dimension) === undefined) return fail("$.dimension", "Choose a column of this data source to group by.");
  if (NUMERIC.has(type(dimension))) return fail("$.dimension", "Group by a text, date or yes/no column, not a number.");
  let measure = m.measure;
  if (aggregate === "count") measure = typeof measure === "string" && type(measure) !== undefined ? measure : dimension;
  else if (typeof measure !== "string" || !NUMERIC.has(type(measure))) return fail("$.measure", "Choose a numeric column to measure.");
  const as = aggregate === "count" ? "count" : `${measure}_${aggregate}`.slice(0, 64);
  const base = { source: source.id, dataset: "data" };
  const shown = source.fields.slice(0, 6).map((f) => f.name);
  const definition = {
    nds: 2, title, description: `From the data source "${source.name}"`,
    data: {
      total: { ...base, select: [measure], aggregates: [{ field: measure, fn: aggregate, as }] },
      byGroup: { ...base, select: [...new Set([dimension, measure])], groupBy: [dimension], aggregates: [{ field: measure, fn: aggregate, as }], sort: [{ field: as, dir: "desc" }], limit: 20 },
      rows: { ...base, select: shown, limit: 25 },
    },
    widgets: [
      { id: "headline", type: "metric", title: aggregate === "count" ? "Rows" : `${aggregate} of ${measure}`, data: "total", value: { field: as }, format: aggregate === "count" ? "integer" : "number" },
      { id: "chart", type: "chart", title: `${aggregate === "count" ? "Rows" : measure} by ${dimension}`, data: "byGroup", chart, x: dimension, y: [as] },
      { id: "table", type: "table", title: "First rows", data: "rows", columns: shown },
    ],
    layout: { wide: [["headline"], ["chart"], ["table"]], compact: [["headline"], ["chart"], ["table"]] },
  };
  // Validated here with the real dashboard schema so a bad mapping is refused with its reason, not stored.
  const checked = checkDashboard({ ...definition, id: "d_mapping_check", revision: 1 });
  if (!checked.ok) return fail("$", "That combination could not be turned into a dashboard.");
  return { ok: true, value: definition };
}
