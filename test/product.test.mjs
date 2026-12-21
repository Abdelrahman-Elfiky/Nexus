import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { controlValues, runDashboard } from "../src/data.mjs";
import { sampleDashboard } from "../src/dashboards.mjs";
import { chart, markdown, renderDashboard, renderWorkspace } from "../web/render.js";
import { demoDashboard } from "./demo.mjs";
import { seedDashboard, sign, start, directTool, asBrowser } from "./helpers.mjs";

const tool = (...a) => directTool(s, undefined)(...a);

let s, alice, bob, sales;
const call = (t, name, args) => tool(s.resource, t, name, args);
const get = (t, path, headers = {}) => fetch(new URL(path, s.resource), { headers: { ...(t ? { authorization: `Bearer ${asBrowser(s.resource, t)}` } : {}), ...headers } });
const panel = (dashboardId, id = "a", x = 0) => ({ panelId: id, dashboardId, grid: { wide: { x, y: 0, w: 6, h: 4 }, compact: { order: x } } });
const all = (node, f, out = []) => { if (typeof node !== "object") return out; if (f(node)) out.push(node); for (const c of node.children) all(c, f, out); return out; };
const texts = (node) => (typeof node !== "object" ? [String(node)] : node.children.flatMap(texts));
before(async () => {
  s = await start(18905); alice = sign(s.resource); bob = sign(s.resource, { user: "user_bob", org: "org_b" });
  sales = seedDashboard(s.store, undefined, demoDashboard());
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("discovery: schema, sources and fields, without any values", async () => {
  assert.ok((await call(alice, "schema_get", {})).value.dashboard.properties.widgets);
  assert.deepEqual((await call(alice, "source_list", {})).value.map((x) => x.id), ["sales", "support", "operations"]);
  const d = (await call(alice, "source_describe", { sourceId: "sales" })).value;
  assert.deepEqual(d.fields.map((f) => `${f.name}:${f.type}`), ["date:datetime", "region:string", "product:string", "orders:integer", "revenue:integer"]);
  assert.equal(d.rows, undefined);
  assert.ok((await call(alice, "source_describe", { sourceId: "nope" })).error);
});
test("source_query returns engine results for the caller's organization only, read scope required", async () => {
  const args = { sourceId: "sales", select: ["region", "revenue"], groupBy: ["region"], aggregates: [{ field: "revenue", fn: "sum", as: "total" }] };
  const a = (await call(alice, "source_query", args)).value, b = (await call(bob, "source_query", args)).value;
  assert.equal(a.rows.length, 3);
  assert.notDeepEqual(a.rows, b.rows);
  assert.ok((await call(alice, "source_query", { sourceId: "nope", select: ["x"] })).error);
  assert.ok((await call(alice, "source_query", { sourceId: "sales", select: ["password"] })).error);
  assert.ok((await call(alice, "source_query", { ...args, orgId: "org_b" })).error);
  assert.equal((await call(sign(s.resource, { scope: "user:org:read" }), "source_query", args)).status, 403);
});
test("queries: each organization gets its own numbers; controls filter; bad values are ignored", () => {
  assert.ok(sales, "the demo dashboard was accepted");
  const now = Date.parse("2026-12-17T12:00:00Z");
  const a = runDashboard("org_a", sales, {}, now), b = runDashboard("org_b", sales, {}, now);
  assert.ok(Object.values(a.data).every((r) => !r.error));
  assert.notEqual(a.data.total.rows[0].revenue_sum, b.data.total.rows[0].revenue_sum);
  const north = runDashboard("org_a", sales, { region: "North" }, now);
  assert.ok(north.data.total.rows[0].revenue_sum < a.data.total.rows[0].revenue_sum);
  assert.ok(north.data.recent.rows.every((r) => r.region === "North"));
  assert.ok(runDashboard("org_a", sales, { period: "7d" }, now).data.total.rows[0].revenue_sum < a.data.total.rows[0].revenue_sum);
  assert.deepEqual(controlValues(sales, { region: "Mars", period: "forever", other: "x" }), { period: "90d", region: undefined });
});
test("unknown sources and fields are refused when saving", async () => {
  for (const [change, code] of /** @type {[Function, string][]} */ ([[(d) => (d.data.total.source = "secrets"), "unknown_source"], [(d) => d.data.health.select.push("password"), "invalid_query"]])) {
    const d = demoDashboard(); change(d);
    assert.match((await call(alice, "create_dashboard", { definition: d })).error, new RegExp(code));
  }
});
test("executable content is refused", async () => {
  for (const md of ["<script>alert(1)</script>", "![x](https://a)", "[x](javascript:alert(1))"])
    assert.ok((await call(alice, "create_dashboard", { definition: sampleDashboard("x", "bad", md) })).error, md);
  assert.ok((await call(alice, "create_dashboard", { definition: { ...demoDashboard(), onload: "alert(1)" } })).error);
});
test("data endpoint: owner only, same answer as a missing dashboard", async () => {
  assert.equal((await get(alice, `/api/dashboards/${sales.id}/data?period=30d`)).status, 200);
  const theirs = await get(bob, `/api/dashboards/${sales.id}/data`), none = await get(bob, "/api/dashboards/d_none/data");
  assert.equal(theirs.status, 404);
  assert.equal(await theirs.text(), await none.text());
  assert.equal((await get(null, `/api/dashboards/${sales.id}/data`)).status, 401);
  assert.equal((await get(sign(s.resource, { scope: "user:org:read" }), "/api/sources")).status, 403);
  assert.equal((await get(alice, "/api/sources")).status, 200);
});
test("workspaces: several dashboards, own ones only, no overlap, private", async () => {
  const second = seedDashboard(s.store, undefined, sampleDashboard("x", "Support", "text"));
  const made = (await call(alice, "workspace_create", { title: "Both", panels: [panel(sales.id), panel(second.id, "b", 6)] })).value;
  assert.equal(made.panels.length, 2);
  assert.match((await call(alice, "workspace_create", { title: "Overlap", panels: [panel(sales.id), panel(second.id, "b", 3)] })).error, /semantic/);
  assert.match((await call(bob, "workspace_create", { title: "Steal", panels: [panel(sales.id)] })).error, /not_found/);
  for (const [name, args] of /** @type {[string, object][]} */ ([["workspace_get", { workspaceId: made.id }], ["workspace_update", { workspaceId: made.id, revision: 1, title: "x", panels: [] }]]))
    assert.match((await call(bob, name, args)).error, /not_found/);
  assert.equal((await get(bob, `/api/workspaces/${made.id}`)).status, 404);
  assert.deepEqual(await (await get(bob, "/api/workspaces")).json(), []);
  assert.equal((await call(alice, "workspace_update", { workspaceId: made.id, revision: 1, title: "Renamed", panels: [panel(sales.id)] })).value.revision, 2);
  const readOnly = sign(s.resource, { scope: "nexus:dashboards.read user:org:read" });
  assert.equal((await call(readOnly, "workspace_create", { title: "no", panels: [] })).status, 403);
});
test("web files are public and carry no data; foreign origins are refused", async () => {
  for (const path of ["/app/", "/app/app.js", "/app/render.js", "/app/main.js", "/app/style.css"]) assert.equal((await get(null, path)).status, 200, path);
  assert.match((await get(null, "/app/")).headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal((await get(null, "/app/../config.json")).status, 404);
  assert.equal((await get(alice, "/api/dashboards", { origin: "https://evil.example" })).status, 403);
  assert.equal((await get(alice, "/api/dashboards", { origin: new URL(s.resource).origin })).status, 200);
});
test("renderer draws every widget type from real query results", () => {
  const tree = renderDashboard(sales, runDashboard("org_a", sales, {}));
  assert.equal(all(tree, (n) => n.tag === "article").length, sales.widgets.length);
  assert.equal(all(tree, (n) => n.attrs.class === "error").length, 0);
  for (const tag of ["svg", "rect", "path", "table", "progress", "select", "ul", "ol"]) assert.ok(all(tree, (n) => n.tag === tag).length, tag);
  for (const type of ["line", "area"]) assert.ok(all(chart({ chart: type, x: "k", y: ["v"] }, { rows: [{ k: "a", v: 1 }, { k: "b", v: 3 }] }), (n) => n.tag === "polyline").length);
  const feed = renderDashboard({ title: "t", widgets: [{ id: "f", type: "eventFeed", data: "q", time: "t", message: "m" }], layout: { wide: [["f"]] } }, { controls: {}, data: { q: { rows: [{ t: "2026-01-01", m: "hello" }] } } });
  assert.ok(texts(feed).includes("hello"));
});
test("renderer treats data as text", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const tree = renderDashboard({ title: hostile, widgets: [{ id: "t", type: "table", data: "q", columns: ["a"] }], layout: { wide: [["t"]] } }, { controls: {}, data: { q: { rows: [{ a: hostile }] } } });
  assert.equal(texts(tree).filter((x) => x === hostile).length, 2);
  assert.equal(all(tree, (n) => n.tag === "img" || Object.keys(n.attrs).some((k) => k.startsWith("on"))).length, 0);
  assert.equal(all(markdown("[a](javascript:alert(1))"), (n) => n.tag === "a").length, 0);
});
test("workspace rendering places every panel", () => {
  const tree = renderWorkspace({ panels: [panel("d1"), panel("d2", "b", 6)] }, (id) => (id === "d1" ? { tag: "section", attrs: {}, children: ["one"] } : null));
  assert.equal(all(tree, (n) => String(n.attrs.class).startsWith("panel")).length, 2);
  assert.ok(texts(tree).includes("Dashboard unavailable"));
});
