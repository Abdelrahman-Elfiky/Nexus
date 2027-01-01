// Data sources: the signed-in person's own uploaded CSV files. This page lists, uploads, previews and deletes them; the server does all of
// the checking (type, size, columns, ownership). Nothing here approves or rejects a dashboard, and every piece of text from the server goes into
// the page as text, never as markup.
import { h } from "./render.js";

const on = (node, handlers) => { node.on = handlers; return node; };
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
/** The server's own words for a refusal, with the row it points at when it names one. */
export const explain = (status, body) => {
  if (body?.message) return `${body.message}${body.row ? ` (row ${body.row})` : ""}`;
  if (status === 401 || status === 403) return "You are not allowed to do that here. Sign in again, or ask for editor access.";
  if (status === 413) return "That file is too large.";
  if (status === 415) return "Send a CSV file.";
  return "That did not work. Try again.";
};

export function mountSources(el, { getToken, toDom }) {
  let sources = [], limits = null, selected = null, detail = null, preview = null, note = null, failure = null, busy = false;

  const request = async (path, init = {}) => {
    const res = await fetch(path, { ...init, headers: { authorization: `Bearer ${await getToken()}`, ...(init.headers ?? {}) } });
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  };
  const load = async () => {
    const r = await request("/api/datasets");
    if (!r.ok) { failure = explain(r.status, r.body); return draw(); }
    sources = r.body.sources ?? []; limits = r.body.limits ?? null;
    if (selected && !sources.some((s) => s.id === selected)) { selected = null; detail = null; preview = null; }
    draw();
  };
  const open = async (id) => {
    selected = id; detail = null; preview = null; failure = null; draw();
    const [meta, rows] = [await request(`/api/datasets/${id}`), await request(`/api/datasets/${id}/preview`)];
    if (!meta.ok) { failure = explain(meta.status, meta.body); selected = null; return draw(); }
    detail = meta.body; preview = rows.ok ? rows.body : null; draw();
  };
  const remove = async (id) => {
    const r = await request(`/api/datasets/${id}`, { method: "DELETE" });
    if (!r.ok) failure = r.body?.error === "in_use" ? "A dashboard still uses this source, so it cannot be deleted." : explain(r.status, r.body);
    else { note = "Deleted."; failure = null; }
    await load();
  };
  const upload = async (file, name) => {
    note = null; failure = null; busy = true; draw();
    try {
      const r = await request(`/api/datasets?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "content-type": "text/csv" }, body: file });
      if (r.ok) { note = `Uploaded “${r.body?.name ?? name}”.`; selected = r.body?.id ?? null; } else failure = explain(r.status, r.body);
    } catch { failure = "The upload could not be sent. Check that Nexus is running."; }
    busy = false;
    await load();
    if (selected) await open(selected);
  };

  function form() {
    const file = h("input", { type: "file", accept: ".csv,text/csv", id: "source-file", required: true });
    const name = h("input", { type: "text", id: "source-name", maxlength: "60", required: true, autocomplete: "off" });
    const f = h("form", { id: "source-form" },
      h("label", { class: "control" }, h("span", {}, "CSV file"), on(file, { change: (e) => { const t = e.target.files?.[0]; const n = document.getElementById("source-name"); if (t && n && !n.value) n.value = t.name.replace(/\.csv$/i, "").slice(0, 60); } })),
      h("label", { class: "control" }, h("span", {}, "Source name"), name),
      h("button", { type: "submit", ...(busy ? { disabled: true } : {}) }, busy ? "Uploading…" : "Upload"),
      limits ? h("p", { class: "muted small" }, `A CSV file up to ${size(limits.maxBytes)}, ${limits.maxRows} rows and ${limits.maxColumns} columns, with a header row.`) : null);
    f.on = { submit: (e) => { e.preventDefault(); const chosen = e.target.querySelector("input[type=file]").files?.[0]; const label = e.target.querySelector("input[type=text]").value.trim(); if (!chosen) { failure = "Choose a CSV file first."; return draw(); } upload(chosen, label || chosen.name.replace(/\.csv$/i, "")); } };
    return f;
  }

  function table(d, p) {
    const fields = d.fields ?? [];
    return h("div", {},
      h("p", { class: "small" }, `${d.rowCount} rows · ${size(d.bytes)} · added ${String(d.createdAt).slice(0, 10)}`),
      h("table", { class: "small", id: "source-columns" }, h("thead", {}, h("tr", {}, h("th", {}, "Column"), h("th", {}, "Type"))),
        h("tbody", {}, fields.map((c) => h("tr", {}, h("td", {}, c.name), h("td", {}, c.type))))),
      h("h4", {}, "Preview"),
      p?.rows?.length
        ? h("table", { class: "small", id: "source-preview" }, h("thead", {}, h("tr", {}, fields.map((c) => h("th", {}, c.name)))),
          h("tbody", {}, p.rows.map((row) => h("tr", {}, fields.map((c) => h("td", {}, row?.[c.name] === null || row?.[c.name] === undefined ? "" : String(row[c.name])))))))
        : h("p", { class: "muted small" }, "No rows to show."));
  }

  function draw() {
    el.replaceChildren(toDom(h("div", { id: "sources" },
      h("h2", {}, "Data sources"),
      h("p", { class: "muted small" }, "Files you upload here belong to you only. Claude can see a file's name and column names, and only if you allowed that in Nexus on your phone. It never receives your rows."),
      failure ? h("p", { class: "error", role: "alert", id: "source-error" }, failure) : null,
      note ? h("p", { class: "small", role: "status", id: "source-note" }, note) : null,
      form(),
      h("h3", {}, "Your sources"),
      sources.length ? h("ul", { id: "source-list" }, sources.map((s) => h("li", {},
        on(h("button", { type: "button", class: "link", "data-id": s.id, ...(s.id === selected ? { "aria-current": "true" } : {}) }, `${s.name} (${s.rowCount} rows, ${s.fields.length} columns)`), { click: () => open(s.id) }),
        " ", on(h("button", { type: "button", "data-delete": s.id }, "Delete"), { click: () => { if (confirm(`Delete “${s.name}”? This cannot be undone.`)) remove(s.id); } }))))
        : h("p", { class: "muted", id: "source-empty" }, "You have not uploaded anything yet."),
      detail ? h("section", { id: "source-detail" }, h("h3", {}, detail.name), table(detail, preview)) : null)));
  }

  load();
  return { destroy() { el.replaceChildren(); } };
}
