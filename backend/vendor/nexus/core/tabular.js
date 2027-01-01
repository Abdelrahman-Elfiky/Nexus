import { ConnectorError } from "../connectors/types.js";
import { pickPath } from "../connectors/transform.js";
export const TABLE_LIMITS = { rows: 50_000, fields: 100, text: 2000 };
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER_RE = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
function fieldName(raw) {
    const clean = raw.trim().replace(/[^A-Za-z0-9_.]/g, "_").slice(0, 64);
    const name = /^[A-Za-z_]/.test(clean) ? clean : `f_${clean}`.slice(0, 64);
    return RESERVED.has(name) ? `f_${name}` : name;
}
function cell(v) {
    if (v === null || v === undefined)
        return null;
    if (typeof v === "string")
        return v.slice(0, TABLE_LIMITS.text);
    if (typeof v === "boolean")
        return v;
    if (typeof v === "number")
        return Number.isFinite(v) ? v : null;
    return undefined; // nested arrays/objects are not columns
}
/** Objects become rows; one level of nested objects becomes `parent.child` columns. */
function fromRecords(records) {
    const names = new Set();
    const rows = [];
    for (const rec of records.slice(0, TABLE_LIMITS.rows)) {
        if (!rec || typeof rec !== "object" || Array.isArray(rec))
            throw new ConnectorError("unavailable", "source records must be objects");
        const row = {};
        const put = (key, v) => {
            const c = cell(v);
            if (c === undefined || !FIELD_RE.test(key))
                return;
            if (!names.has(key)) {
                if (names.size >= TABLE_LIMITS.fields)
                    return;
                names.add(key);
            }
            row[key] = c;
        };
        for (const [k, v] of Object.entries(rec)) {
            const name = fieldName(k);
            if (v && typeof v === "object" && !Array.isArray(v)) {
                for (const [k2, v2] of Object.entries(v))
                    put(`${name}.${fieldName(k2)}`.slice(0, 64), v2);
            }
            else
                put(name, v);
        }
        rows.push(row);
    }
    return typed([...names], rows);
}
function typed(names, rows) {
    const fields = names.map((name) => {
        let type;
        for (const r of rows) {
            const v = r[name];
            if (v === null || v === undefined)
                continue;
            const t = typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number")
                : typeof v === "boolean" ? "boolean" : DATETIME_RE.test(v) && !Number.isNaN(Date.parse(v)) ? "datetime" : "string";
            if (type === undefined || type === t)
                type = t;
            else if ((type === "integer" && t === "number") || (type === "number" && t === "integer"))
                type = "number";
            else
                type = "string";
            if (type === "string")
                break;
        }
        return { name, type: type ?? "string" };
    });
    for (const r of rows) {
        for (const f of fields) {
            const v = r[f.name];
            if (v === undefined)
                r[f.name] = null;
            else if (f.type === "string" && v !== null && typeof v !== "string")
                r[f.name] = String(v);
        }
    }
    return { fields, rows };
}
export function parseJsonTable(bytes, records) {
    let doc;
    try {
        doc = JSON.parse(bytes.toString("utf8").replace(/^﻿/, ""));
    }
    catch {
        throw new ConnectorError("unavailable", "source is not valid JSON");
    }
    const at = records ? pickPath(doc, records) : doc;
    if (Array.isArray(at))
        return fromRecords(at);
    if (at && typeof at === "object")
        return fromRecords([at]);
    throw new ConnectorError("unavailable", "source has no records at the configured path");
}
/** RFC 4180: quoted fields, doubled quotes, newlines inside quotes. */
function csvRecords(text) {
    const out = [];
    let row = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch !== '"')
                field += ch;
            else if (text[i + 1] === '"') {
                field += '"';
                i++;
            }
            else
                quoted = false;
        }
        else if (ch === '"' && field === "")
            quoted = true;
        else if (ch === ",") {
            row.push(field);
            field = "";
        }
        else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && text[i + 1] === "\n")
                i++;
            row.push(field);
            field = "";
            out.push(row);
            row = [];
            if (out.length > TABLE_LIMITS.rows)
                return out;
        }
        else
            field += ch;
    }
    if (quoted)
        throw new ConnectorError("unavailable", "source CSV has an unterminated quote");
    if (field !== "" || row.length > 0)
        out.push([...row, field]);
    return out;
}
export function parseCsvTable(bytes) {
    const [header, ...body] = csvRecords(bytes.toString("utf8").replace(/^﻿/, ""));
    if (!header)
        return { fields: [], rows: [] };
    const names = [];
    for (const h of header.slice(0, TABLE_LIMITS.fields)) {
        let name = fieldName(h);
        for (let n = 2; names.includes(name); n++)
            name = `${fieldName(h).slice(0, 60)}_${n}`;
        names.push(name);
    }
    const data = body.filter((r) => r.length > 1 || r[0] !== "").slice(0, TABLE_LIMITS.rows);
    // A column is numeric or boolean only if EVERY value is; "007" stays text.
    const convert = names.map((_n, i) => {
        const values = data.map((r) => r[i] ?? "").filter((v) => v !== "");
        if (values.length > 0 && values.every((v) => NUMBER_RE.test(v) && Number.isFinite(Number(v))))
            return (v) => Number(v);
        if (values.length > 0 && values.every((v) => v === "true" || v === "false"))
            return (v) => v === "true";
        return (v) => v.slice(0, TABLE_LIMITS.text);
    });
    const rows = data.map((r) => {
        const row = {};
        names.forEach((n, i) => { const v = r[i] ?? ""; row[n] = v === "" ? null : convert[i](v); });
        return row;
    });
    return typed(names, rows);
}
//# sourceMappingURL=tabular.js.map