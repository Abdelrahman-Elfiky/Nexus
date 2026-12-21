// Pure rendering: a dashboard definition plus query results becomes a tree of {tag, attrs, children}.
// Every string from a document or a data row is a TEXT child. Nothing is ever parsed as HTML or run.
// @ts-check
/** @typedef {{ tag: string, attrs: Record<string, any>, children: any[], on?: Record<string, Function> }} VNode */

/** @returns {VNode} */
export const h = (tag, attrs = {}, ...children) => ({ tag, attrs, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) });
const text = (v) => (v === null || v === undefined ? "–" : String(v));

export function format(value, kind) {
  if (typeof value !== "number") return text(value);
  if (kind === "percent") return `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  return value.toLocaleString("en-US", { maximumFractionDigits: kind === "integer" ? 0 : 2 });
}
const shortDate = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : text(v));

/** Headings, bold, lists and https links only. */
export function markdown(source) {
  const inline = (line) => line.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https:\/\/[^\s)]+\))/).filter(Boolean).map((part) => {
    if (part.startsWith("**") && part.endsWith("**")) return h("strong", {}, part.slice(2, -2));
    const link = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(part);
    return link ? h("a", { href: link[2], rel: "noreferrer noopener", target: "_blank" }, link[1]) : part;
  });
  const out = [];
  let list = null;
  for (const line of String(source).split("\n")) {
    const item = /^\s*[-*] (.*)$/.exec(line), head = /^(#{1,3}) (.*)$/.exec(line);
    if (item) { if (!list) out.push((list = h("ul"))); list.children.push(h("li", {}, inline(item[1]))); continue; }
    list = null;
    if (head) out.push(h(`h${head[1].length + 2}`, {}, inline(head[2])));
    else if (line.trim()) out.push(h("p", {}, inline(line)));
  }
  return h("div", { class: "markdown" }, out);
}

const PALETTE = 6;
const W = 600, H = 240, PAD = 44;

export function chart(widget, result) {
  const rows = result.rows.slice(0, 200);
  if (rows.length === 0) return h("p", { class: "empty" }, "No data");
  const series = widget.y;
  const value = (r, s) => (typeof r[s] === "number" ? r[s] : 0);
  const legend = (labels) => h("div", { class: "legend" }, labels.map((l, i) => h("span", { class: `key c${i % PALETTE}` }, text(l))));
  if (widget.chart === "pie") {
    const parts = rows.slice(0, 12).map((r) => ({ label: shortDate(r[widget.x]), v: Math.max(0, value(r, series[0])) }));
    const total = parts.reduce((a, p) => a + p.v, 0);
    if (!total) return h("p", { class: "empty" }, "No data");
    let at = 0;
    const point = (f) => `${120 + 100 * Math.sin(2 * Math.PI * f)} ${120 - 100 * Math.cos(2 * Math.PI * f)}`;
    const slices = parts.map((p, i) => {
      const from = at, to = (at += p.v / total);
      const d = to - from > 0.999 ? "M 120 20 A 100 100 0 1 1 119.99 20 Z" : `M 120 120 L ${point(from)} A 100 100 0 ${to - from > 0.5 ? 1 : 0} 1 ${point(to)} Z`;
      return h("path", { d, class: `f${i % PALETTE}` }, h("title", {}, `${p.label}: ${format(p.v)}`));
    });
    return h("div", {}, h("svg", { viewBox: "0 0 240 240", class: "pie", role: "img" }, slices), legend(parts.map((p) => `${p.label} (${format(p.v)})`)));
  }
  const all = rows.flatMap((r) => series.map((s) => value(r, s)));
  const max = Math.max(0, ...all), min = Math.min(0, ...all), span = max - min || 1;
  const y = (v) => H - PAD / 2 - ((v - min) / span) * (H - PAD);
  const step = (W - PAD) / rows.length;
  const x = (i) => PAD + step * i + step / 2;
  const tip = (r, s) => h("title", {}, `${shortDate(r[widget.x])} ${s}: ${format(r[s])}`);
  const marks = series.flatMap((s, k) => {
    if (widget.chart === "bar") {
      const width = (step * 0.8) / series.length;
      return rows.map((r, i) => h("rect", { x: x(i) - step * 0.4 + width * k, y: Math.min(y(value(r, s)), y(0)), width, height: Math.abs(y(value(r, s)) - y(0)), class: `f${k % PALETTE}` }, tip(r, s)));
    }
    const points = rows.map((r, i) => `${x(i)},${y(value(r, s))}`).join(" ");
    return [
      widget.chart === "area" ? h("polygon", { points: `${x(0)},${y(0)} ${points} ${x(rows.length - 1)},${y(0)}`, class: `area f${k % PALETTE}` }) : null,
      h("polyline", { points, class: `line s${k % PALETTE}` }),
      ...(rows.length <= 40 ? rows.map((r, i) => h("circle", { cx: x(i), cy: y(value(r, s)), r: 3, class: `f${k % PALETTE}` }, tip(r, s))) : []),
    ];
  });
  const every = Math.max(1, Math.ceil(rows.length / 6));
  return h("div", {}, h("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img" },
    [max, min].map((v) => h("text", { x: 2, y: y(v) + 4, class: "axis" }, format(v))),
    h("line", { x1: PAD, x2: W, y1: y(0), y2: y(0), class: "grid" }),
    marks,
    rows.map((r, i) => (i % every === 0 ? h("text", { x: x(i), y: H - 6, class: "axis", "text-anchor": "middle" }, shortDate(r[widget.x])) : null))),
  series.length > 1 ? legend(series) : null);
}

function controlView(control, current, onChange) {
  const label = control.label ?? control.id;
  const options = control.type === "dateRange" ? [["24h", "Last 24 hours"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["90d", "Last 90 days"], ["1y", "Last year"], ["all", "All time"]]
    : control.type === "toggle" ? [["true", "On"], ["false", "Off"]] : [["", "All"], ...(control.options ?? []).map((o) => [String(o), String(o)])];
  const node = h("select", { "data-control": control.id }, options.map(([v, l]) => h("option", { value: v, ...(String(current ?? "") === v ? { selected: true } : {}) }, l)));
  node.on = { change: (e) => onChange(control.id, e.target.value) };
  return h("label", { class: "control" }, h("span", {}, label), node);
}

/** @param {any} widget @param {any} view definition, data, controls, onChange */
function body(widget, view) {
  if (widget.type === "text") return markdown(widget.markdown);
  if (widget.type === "filter" || widget.type === "dateRange") {
    const c = (view.definition.controls ?? []).find((x) => x.id === widget.control);
    return c ? controlView(c, view.controls[c.id], view.onChange) : h("p", { class: "empty" }, "Unknown control");
  }
  if (widget.type === "action") return h("p", { class: "empty" }, "Actions are not available in this version");
  const result = view.data[widget.data];
  if (!result || result.error) return h("p", { class: "error" }, `Data unavailable (${result?.error ?? "missing"})`);
  const rows = result.rows;
  if (rows.length === 0) return h("p", { class: "empty" }, "No data");
  const select = (node, row, field) => {
    if (widget.onSelect) node.on = { click: () => view.onChange(widget.onSelect.setControl, String(row[widget.onSelect.field ?? field] ?? "")) };
    return node;
  };
  switch (widget.type) {
    case "metric": return h("div", { class: "metric" }, format(rows[0][widget.value.field], widget.format));
    case "chart": return chart(widget, result);
    case "table": return h("div", { class: "scroll" }, h("table", {},
      h("thead", {}, h("tr", {}, widget.columns.map((c) => h("th", {}, c)))),
      h("tbody", {}, rows.map((r) => select(h("tr", {}, widget.columns.map((c) => h("td", {}, typeof r[c] === "number" ? format(r[c]) : shortDate(r[c])))), r, widget.columns[0])))));
    case "list": return h("ul", { class: "list" }, rows.map((r) => select(h("li", {}, h("strong", {}, shortDate(r[widget.primary])), widget.secondary ? h("span", {}, shortDate(r[widget.secondary])) : null), r, widget.primary)));
    case "status": return h("div", { class: "statuses" }, rows.map((r) => {
      const ok = widget.okValues.some((v) => String(v) === String(r[widget.field]));
      return h("span", { class: `badge ${ok ? "ok" : "bad"}` }, `${ok ? "●" : "▲"} ${Object.entries(r).filter(([k]) => k !== widget.field).map(([, v]) => shortDate(v)).join(" ")} ${text(r[widget.field])}`);
    }));
    case "progress": {
      const v = Number(rows[0][widget.value.field] ?? 0), max = widget.max ?? 100;
      return h("div", {}, h("progress", { value: Math.max(0, Math.min(v, max)), max }), h("p", {}, `${format(v)} of ${format(max)}`));
    }
    case "timeline": return h("ol", { class: "timeline" }, rows.map((r) => h("li", {}, h("time", {}, shortDate(r[widget.time])), h("span", {}, text(r[widget.label])))));
    case "eventFeed": return h("ol", { class: "timeline" }, rows.map((r) => h("li", {}, h("time", {}, shortDate(r[widget.time])), h("span", {}, text(r[widget.message])), widget.severity ? h("span", { class: "badge" }, text(r[widget.severity])) : null)));
    default: return h("p", { class: "empty" }, "Unsupported component");
  }
}

/** @param {any} definition @param {any} result the /data response @param {Function} onChange */
export function renderDashboard(definition, result, onChange = () => {}) {
  const view = { definition, data: result.data, controls: result.controls, onChange };
  const byId = new Map(definition.widgets.map((w) => [w.id, w]));
  return h("section", { class: "dashboard" }, h("h2", {}, definition.title), definition.description ? h("p", { class: "muted" }, definition.description) : null,
    definition.layout.wide.map((row) => h("div", { class: `row cols${row.length}` }, row.map((id) => {
      const w = byId.get(id);
      if (!w) return null;
      return h("article", { class: `widget ${w.type}`, "data-widget": w.id }, w.title ? h("h3", {}, w.title) : null, body(w, view),
        result.data[w.data]?.truncated ? h("p", { class: "muted" }, "Showing part of the rows") : null);
    }))));
}

/** `render(dashboardId)` returns the rendered dashboard or null. */
export function renderWorkspace(workspace, render) {
  const panels = [...workspace.panels].sort((a, b) => a.grid.compact.order - b.grid.compact.order);
  return h("div", { class: "workspace" }, panels.map((p) => h("div", { class: `panel x${p.grid.wide.x} w${p.grid.wide.w} y${Math.min(p.grid.wide.y, 40)}` }, render(p.dashboardId) ?? h("p", { class: "error" }, "Dashboard unavailable"))));
}
