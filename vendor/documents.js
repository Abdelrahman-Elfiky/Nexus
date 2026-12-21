import { schemaViolation } from "./schema.js";
export const DOCUMENT_LIMITS = { maxBytes: 64 * 1024, maxDepth: 12 };
const SCHEMA_ID = { dashboard: "nexus:dashboard-2", workspace: "nexus:workspace-1", command: "nexus:command-1",
    hub: "nexus:hub-enrolment-1", query: "nexus:query-1" };
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v) => (v ?? []);
const str = (v) => (v ?? []);
function tooDeep(value) {
    const stack = [[value, 1]];
    while (stack.length > 0) {
        const [v, d] = stack.pop();
        if (typeof v !== "object" || v === null)
            continue;
        if (d > DOCUMENT_LIMITS.maxDepth)
            return true;
        for (const child of Object.values(v))
            stack.push([child, d + 1]);
    }
    return false;
}
function placeholders(doc, schema) {
    const variants = schema.properties.widgets.items.oneOf;
    const known = variants.map((v) => v.properties.type.const);
    if (!Array.isArray(doc.widgets))
        return;
    doc.widgets = doc.widgets.map((w) => isObj(w) && typeof w.type === "string" && !known.includes(w.type) ? { id: w.id, type: "text", markdown: "Unsupported component" } : w);
}
export function validateDocument(kind, text, contracts, opts = {}) {
    const reject = (reason, path = "$") => ({ ok: false, reason, path });
    if (new TextEncoder().encode(text).length > DOCUMENT_LIMITS.maxBytes)
        return reject("limits");
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return reject("parse");
    }
    if (tooDeep(value))
        return reject("limits");
    const schema = kind === "tool" ? contracts.tools?.tools.find((t) => t.name === opts.name)?.inputSchema
        : kind === "method" ? contracts.catalogue.methods.find((m) => m.name === opts.name)?.params
            : contracts.schemas[SCHEMA_ID[kind]];
    if (!schema)
        return reject("semantic", "$.name");
    if (kind === "dashboard" && opts.mode === "render" && isObj(value))
        placeholders(value, schema);
    const bad = schemaViolation(value, schema, contracts.schemas);
    if (bad)
        return reject("schema", bad);
    const doc = value;
    const path = semantic(kind, doc, contracts, opts.name);
    return path ? reject("semantic", path) : { ok: true, value: doc };
}
/** Cross-reference rules, including those for documents nested inside tool and method inputs. */
function semantic(kind, doc, contracts, name) {
    if (kind === "dashboard")
        return dashboard(doc);
    if (kind === "workspace")
        return workspace(doc);
    if (kind === "command")
        return command(doc, contracts.catalogue);
    if (kind === "query")
        return query(doc);
    if (kind === "tool" || kind === "method") {
        const of = /^(dashboard|workspace)[._](create|update)$/.exec(name ?? "")?.[1];
        if (of)
            return (of === "dashboard" ? dashboard : workspace)(doc.definition);
        if (kind === "tool" && name === "data_query")
            return query(doc.query);
    }
    return undefined;
}
/** A one-off query: the same field rules as a dashboard data binding. */
function query(q) {
    const bad = dashboard({ data: { q }, controls: [], widgets: [], layout: {} });
    return bad?.replace("$.data.q", "$.query");
}
const duplicates = (ids) => new Set(ids).size !== ids.length;
/** Restricted Markdown: no raw HTML, no images, links only to https. */
export function unsafeMarkdown(md) {
    if (/<[A-Za-z!/?]/.test(md) || md.includes("!["))
        return true;
    if (/\]\s*\(\s*(?!https:\/\/)/.test(md))
        return true; // inline links
    if (md.includes("]:"))
        return true; // reference-style link definitions
    return /[\u0000-\u0008\u000b-\u001f\u007f]/.test(md);
}
function dashboard(doc) {
    const data = Object.entries(doc.data);
    const controls = arr(doc.controls);
    const widgets = arr(doc.widgets);
    if (duplicates(controls.map((c) => c.id)))
        return "$.controls";
    if (duplicates(widgets.map((w) => w.id)))
        return "$.widgets";
    const controlType = new Map(controls.map((c) => [c.id, c.type]));
    const outputs = new Map();
    const isChoice = (id) => ["select", "toggle"].includes(controlType.get(id) ?? "");
    for (const [name, d] of data) {
        const p = `$.data.${name}`;
        const select = new Set(str(d.select));
        const groupBy = str(d.groupBy);
        const aggregates = arr(d.aggregates);
        const filters = arr(d.filter);
        // Every field read must be listed in `select`, so permissions can be checked against it alone.
        const read = [...groupBy, ...filters.map((x) => x.field), ...aggregates.map((x) => x.field)];
        if (read.some((f) => !select.has(f)))
            return p;
        const range = d.range;
        if (range) {
            if (!select.has(range.field))
                return `${p}.range`;
            if ((range.preset === undefined) === (range.control === undefined))
                return `${p}.range`;
            if (range.control !== undefined && controlType.get(range.control) !== "dateRange")
                return `${p}.range`;
        }
        for (const f of filters) {
            if ((f.value === undefined) === (f.control === undefined))
                return `${p}.filter`;
            if (f.control !== undefined && !isChoice(f.control))
                return `${p}.filter`;
            if (f.value !== undefined && Array.isArray(f.value) !== (f.op === "in"))
                return `${p}.filter`;
        }
        const grouped = groupBy.length > 0 || aggregates.length > 0;
        const out = grouped ? [...groupBy, ...aggregates.map((x) => x.as)] : [...select];
        if (duplicates(out))
            return p;
        outputs.set(name, new Set(out));
        for (const s of arr(d.sort))
            if (!out.includes(s.field))
                return `${p}.sort`;
        const refresh = d.refresh;
        if (refresh && (refresh.mode === "interval") !== (refresh.seconds !== undefined))
            return `${p}.refresh`;
    }
    for (const w of widgets) {
        const p = `$.widgets.${String(w.id)}`;
        if (w.data !== undefined) {
            const out = outputs.get(w.data);
            if (!out)
                return p;
            // `label` is a field name on data widgets; action widgets (display label) have no data binding.
            const used = [w.x, w.primary, w.secondary, w.time, w.label, w.message, w.severity, w.field,
                w.value?.field, ...str(w.y), ...str(w.columns)];
            if (used.some((f) => f !== undefined && !out.has(f)))
                return p;
        }
        if (w.type === "text" && unsafeMarkdown(w.markdown))
            return p;
        if (w.type === "filter" && !isChoice(w.control))
            return p;
        if (w.type === "dateRange" && controlType.get(w.control) !== "dateRange")
            return p;
        const onSelect = w.onSelect;
        if (onSelect && !controlType.has(onSelect.setControl))
            return p;
    }
    const ids = widgets.map((w) => w.id).sort();
    for (const [cls, rows] of Object.entries(doc.layout)) {
        const placed = rows.flat().sort();
        if (placed.length !== ids.length || placed.some((x, i) => x !== ids[i]))
            return `$.layout.${cls}`;
    }
    return undefined;
}
function workspace(doc) {
    const panels = arr(doc.panels);
    if (duplicates(panels.map((p) => p.panelId)))
        return "$.panels";
    for (const [cls, columns] of [["wide", 12], ["medium", 8]]) {
        const boxes = panels.map((p) => p.grid[cls]).filter((b) => b !== undefined);
        for (let i = 0; i < boxes.length; i++) {
            const a = boxes[i];
            if (a.x + a.w > columns)
                return `$.panels.${cls}`;
            for (const b of boxes.slice(i + 1))
                if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
                    return `$.panels.${cls}`;
        }
    }
    return undefined;
}
/** Shape only. Whether a command is expired is decided by the Core against its own clock (phase P1S). */
function command(doc, catalogue) {
    const method = catalogue.methods.find((m) => m.name === doc.m);
    if (!method)
        return "$.m";
    const life = doc.exp - doc.iat;
    return life <= 0 || life > catalogue.ttlSeconds[method.class] ? "$.exp" : undefined;
}
//# sourceMappingURL=documents.js.map