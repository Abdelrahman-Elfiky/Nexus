// Strict validation of an uploaded CSV, done on the backend before anything is stored. The phone only sends bytes; it never parses, keeps
// or decides anything. Typing is left to the Nexus tabular parser (vendor/nexus/core/tabular.js) so a stored table is exactly what a query sees.
import { createHash } from "node:crypto";
import { parseCsvTable, TABLE_LIMITS } from "../vendor/nexus/core/tabular.js";

export const INGEST = Object.freeze({ maxBytes: 2 * 1024 * 1024, maxRows: TABLE_LIMITS.rows, maxFields: TABLE_LIMITS.fields, maxCell: TABLE_LIMITS.text, maxHeader: 64 });

const refuse = (reason, message, extra = {}) => ({ ok: false, reason, message, ...extra });

/** The same RFC 4180 reading the Nexus parser does, but it reports what the parser would silently cut off or repair. */
function records(text) {
  const out = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = ""; out.push(row); row = [];
      if (out.length > INGEST.maxRows + 2) return { rows: out, truncated: true };
    } else field += ch;
    if (field.length > INGEST.maxCell + 1) return { rows: out, cellTooLong: true };
  }
  if (quoted) return { unterminated: true, rows: out };
  if (field !== "" || row.length > 0) out.push([...row, field]);
  return { rows: out };
}

/** @param {Buffer} bytes @returns {{ok:true, value:{fields:{name:string,type:string}[], rows:object[], bytes:number, sha256:string}} | {ok:false, reason:string, message:string}} */
export function ingestCsv(bytes, limits = {}) {
  const max = { ...INGEST, ...limits };
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return refuse("empty", "The file is empty.");
  if (bytes.length > max.maxBytes) return refuse("too_large", `The file is larger than ${Math.floor(max.maxBytes / 1024)} KB.`);
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return refuse("invalid_encoding", "The file is not valid UTF-8 text."); }
  text = text.replace(/^﻿/, "");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return refuse("invalid_content", "The file contains control characters, so it does not look like a CSV.");
  const parsed = records(text);
  if (parsed.unterminated) return refuse("malformed", "A quoted value is never closed.");
  if (parsed.cellTooLong) return refuse("cell_too_long", `A value is longer than ${max.maxCell} characters.`);
  if (parsed.truncated) return refuse("too_many_rows", `The file has more than ${max.maxRows} rows.`);
  const [header, ...body] = parsed.rows;
  if (!header || header.every((h) => h.trim() === "")) return refuse("no_header", "The first row must name the columns.");
  if (header.length === 1 && /[;\t|]/.test(header[0])) return refuse("unsupported_delimiter", "Use commas to separate columns.");
  if (header.length > max.maxFields) return refuse("too_many_columns", `The file has more than ${max.maxFields} columns.`);
  const names = new Set();
  for (const [i, h] of header.entries()) {
    const clean = h.trim();
    if (clean === "") return refuse("blank_header", `Column ${i + 1} has no name.`);
    if (clean.length > max.maxHeader) return refuse("header_too_long", `The name of column ${i + 1} is longer than ${max.maxHeader} characters.`);
    const key = clean.replace(/[^A-Za-z0-9_.]/g, "_").toLowerCase();
    if (names.has(key)) return refuse("duplicate_header", `Two columns are both called "${clean.slice(0, 30)}".`);
    names.add(key);
  }
  const data = body.filter((r) => r.length > 1 || r[0] !== "");
  if (data.length === 0) return refuse("no_rows", "The file has column names but no rows.");
  if (data.length > max.maxRows) return refuse("too_many_rows", `The file has more than ${max.maxRows} rows.`);
  for (const [i, r] of data.entries()) {
    if (r.length !== header.length) return refuse("ragged_row", `Row ${i + 2} has ${r.length} values but the header has ${header.length}.`, { row: i + 2 });
  }
  const table = parseCsvTable(bytes);
  if (table.rows.length !== data.length || table.fields.length !== header.length) return refuse("malformed", "The file could not be read consistently.");
  return { ok: true, value: { fields: table.fields, rows: table.rows, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } };
}
