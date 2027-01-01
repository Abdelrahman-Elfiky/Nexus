// Runs the queries written in a dashboard with the Nexus query engine. Callers choose only control values;
// they can never send a query, a source or an organization of their own.
import { ConnectorError } from "../vendor/nexus/connectors/types.js";
import { runQuery } from "../vendor/nexus/core/query.js";
import { table } from "./sources.mjs";

/** A "file-..." label is the pending data of a bundle proposal: it resolves only through a view that offers it, never from the catalog. The synthetic catalog, or - only when the caller passes the signed-in person's own `sources` view - that person's uploaded tables. */
const find = (orgId, source, dataset, now, sources) => (typeof source === "string" && (source.startsWith("u_") || source.startsWith("file-")) ? sources?.table(orgId, source, dataset) : table(orgId, source, dataset, now));

const PRESETS = ["24h", "7d", "30d", "90d", "1y", "all"];

/** Value of each control: the viewer's choice if it is valid for that control, else the default. */
export function controlValues(definition, chosen = {}) {
  const out = {};
  for (const c of definition.controls ?? []) {
    let value = c.default ?? (c.type === "dateRange" ? "all" : undefined);
    const asked = Object.hasOwn(chosen, c.id) ? chosen[c.id] : undefined;
    if (asked !== undefined) {
      if (c.type === "dateRange" && PRESETS.includes(asked)) value = asked;
      else if (c.type === "toggle" && ["true", "false"].includes(String(asked))) value = String(asked) === "true";
      else if (c.type === "select") {
        if (asked === "") value = undefined;
        else value = (c.options ?? []).find((o) => String(o) === String(asked)) ?? value;
      }
    }
    out[c.id] = value;
  }
  return out;
}

function toQuery(binding, values) {
  const { source: _source, filter, range, refresh: _refresh, ...query } = binding;
  const filters = (filter ?? []).flatMap((f) => {
    if (f.control === undefined) return [f];
    const v = values[f.control];
    return v === undefined ? [] : [{ field: f.field, op: f.op, value: f.op === "in" ? [v] : v }];
  });
  return { ...query, ...(filters.length ? { filter: filters } : {}), ...(range ? { range: { field: range.field, preset: range.control === undefined ? range.preset : values[range.control] ?? "all" } } : {}) };
}

/** @returns {any} rows and fields, or { error, message } */
export function runBinding(orgId, binding, values = {}, now = Date.now(), sources = undefined) {
  const data = find(orgId, binding.source, binding.dataset, now, sources);
  if (!data) return { error: "unknown_source" };
  try { return runQuery(data, toQuery(binding, values), { nowMs: now }); }
  catch (e) { return { error: "invalid_query", message: e instanceof ConnectorError ? e.message : "query failed" }; }
}

export function runDashboard(orgId, definition, chosen, now = Date.now(), sources = undefined) {
  const values = controlValues(definition, chosen);
  return { controls: values, data: Object.fromEntries(Object.entries(definition.data).map(([name, b]) => [name, runBinding(orgId, b, values, now, sources)])) };
}

/** Why a definition cannot be saved: a source or field this organization does not have. */
export function bindingProblem(orgId, definition, sources = undefined) {
  for (const [name, r] of Object.entries(runDashboard(orgId, definition, {}, Date.now(), sources).data)) {
    if (r.error) return { reason: r.error, path: `$.data.${name}`, ...(r.message ? { message: r.message } : {}) };
  }
  return undefined;
}
