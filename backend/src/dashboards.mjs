// The REAL Nexus dashboard validator and schema (copies of the built files in the Nexus project).
import { readFileSync } from "node:fs";
import { validateDocument } from "../vendor/documents.js";
import { schemaViolation } from "../vendor/schema.js";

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

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (a) => a.map((x) => `"${x}"`).join(", ");
const valueAt = (doc, path) => {
  let v = doc;
  for (const m of path.slice(1).matchAll(/\.([^.[]+)|\[(\d+)\]/g)) { if (v === null || typeof v !== "object") return undefined; v = v[m[1] ?? Number(m[2])]; }
  return v;
};

/**
 * Turns a refused dashboard check into { reason: "invalid_dashboard", path, message } where the message names the rule that was broken and, where
 * it can, the fields involved. It only DESCRIBES the refusal: acceptance is still decided by the real validator and nothing is rewritten.
 */
export function describeRefusal(checked, definition) {
  const path = typeof checked.path === "string" ? checked.path : "$";
  const out = (message) => ({ ok: false, reason: "invalid_dashboard", path, message });
  const doc = isObj(definition) ? definition : {};
  if (checked.reason === "parse") return out("The dashboard could not be read as JSON.");
  if (checked.reason === "limits") return out("The dashboard is larger than 64 KB or nested deeper than 12 levels.");
  if (checked.reason === "schema") {
    const w = /^\$\.widgets\[(\d+)\]$/.exec(path);
    const v = valueAt(doc, path);
    if (w && isObj(v)) {
      const variant = SCHEMAS.dashboard.properties.widgets.items.oneOf.find((x) => x.properties.type.const === v.type);
      if (!variant) return out(`Widget ${w[1]} (id "${v.id}") has the unknown type "${v.type}". Supported types: ${list(SCHEMAS.dashboard.properties.widgets.items.oneOf.map((x) => x.properties.type.const))}.`);
      const inner = schemaViolation(v, variant, {}, variant, path);
      return { ...out(`Widget "${v.id}" (${v.type}) breaks the schema at ${inner ?? path}: an unsupported property, a missing required property, or a value outside its allowed range or pattern.`), path: inner ?? path };
    }
    return out(`The dashboard breaks the schema at ${path}: an unsupported property, a missing required property, or a value outside its allowed range or pattern (for example names are lower case a-z, 0-9, - or _ for ids and sources, and data binding names are at most 32 letters, digits or _).`);
  }
  const data = isObj(doc.data) ? doc.data : {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  let m;
  if ((m = /^\$\.data\.([^.]+)$/.exec(path))) {
    const d = data[m[1]] ?? {};
    const select = new Set(arr(d.select));
    const read = [...arr(d.groupBy), ...arr(d.filter).map((x) => x.field), ...arr(d.aggregates).map((x) => x.field)];
    const missing = [...new Set(read.filter((f) => !select.has(f)))];
    if (missing.length) return out(`Data "${m[1]}" uses ${list(missing)} in groupBy, filter or aggregates but not in its select list. Every field a binding reads must also be listed in select.`);
    const outputs = arr(d.groupBy).length || arr(d.aggregates).length ? [...arr(d.groupBy), ...arr(d.aggregates).map((x) => x.as)] : [...select];
    const dup = outputs.filter((x, i) => outputs.indexOf(x) !== i);
    return out(`Data "${m[1]}" has repeated output names ${list([...new Set(dup)])}: an aggregate's "as" must differ from every groupBy field and from the other "as" names.`);
  }
  if ((m = /^\$\.data\.([^.]+)\.(filter|range|sort|refresh)$/.exec(path))) {
    const why = { filter: "each filter needs exactly one of value or control; a control must be a select or toggle control; op \"in\" needs a list and every other op a single value",
      range: "its field must be in select, and it needs exactly one of preset or control, where the control is a dateRange control",
      sort: "a sort field must be one of the binding's OUTPUT names (the groupBy fields and aggregate \"as\" names when it groups, otherwise the select fields)",
      refresh: "mode \"interval\" needs seconds, and other modes must not have seconds" }[m[2]];
    return out(`Data "${m[1]}" ${m[2]} is not valid: ${why}.`);
  }
  if ((m = /^\$\.widgets\.([^.]+)$/.exec(path))) {
    const w = arr(doc.widgets).find((x) => x?.id === m[1]) ?? {};
    if (w.data !== undefined) {
      const d = data[w.data];
      if (!d) return out(`Widget "${m[1]}" uses data "${w.data}", which is not defined in data. Defined: ${list(Object.keys(data))}.`);
      const outputs = arr(d.groupBy).length || arr(d.aggregates).length ? [...arr(d.groupBy), ...arr(d.aggregates).map((x) => x.as)] : arr(d.select);
      const used = [w.x, w.primary, w.secondary, w.time, w.label, w.message, w.severity, w.field, w.value?.field, ...arr(w.y), ...arr(w.columns)].filter((f) => f !== undefined);
      const bad = [...new Set(used.filter((f) => !outputs.includes(f)))];
      if (bad.length) return out(`Widget "${m[1]}" uses ${list(bad)}, which data "${w.data}" does not output. A binding that groups or aggregates outputs only its groupBy fields and aggregate "as" names (${list(outputs)}), not every selected field.`);
    }
    return out(`Widget "${m[1]}" (${w.type}) is not valid: text must not contain HTML, images or non-https links; a filter widget needs a select or toggle control; a dateRange widget needs a dateRange control; onSelect.setControl must name an existing control.`);
  }
  if ((m = /^\$\.layout\.(.+)$/.exec(path))) {
    const ids = arr(doc.widgets).map((x) => x?.id), placed = arr(doc.layout?.[m[1]]).flat();
    const missing = ids.filter((x) => !placed.includes(x)), extra = placed.filter((x) => !ids.includes(x)), dup = placed.filter((x, i) => placed.indexOf(x) !== i);
    return out(`Layout "${m[1]}" must place every widget exactly once. Missing: ${list(missing)}; unknown: ${list(extra)}; repeated: ${list([...new Set(dup)])}.`);
  }
  if (path === "$.controls" || path === "$.widgets") return out(`Two ${path.slice(2)} share an id; ids must be unique.`);
  return out(`The dashboard breaks a cross-reference rule at ${path}.`);
}
