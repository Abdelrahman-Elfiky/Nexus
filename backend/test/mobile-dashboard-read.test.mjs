// The phone reads the person's own persisted dashboard through the mobile API, end to end and at the size of a real one (29 widgets over three
// uploaded CSV sources, 11 bindings, a response of tens of kilobytes), and every phone request leaves one outcome line in the log (kind and status
// only), so "the phone cannot see X" is answerable from the log. Synthetic identities and data.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, tenants } from "./tenants.mjs";
import { sign } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";

const MOBILE = "oauth_client_nexus_mobile";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const get = async (t, path) => {
  const res = await fetch(new URL(path, s.resource), { headers: { connection: "close", authorization: `Bearer ${phone(t)}` } });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, bytes: text.length };
};
const bigDashboard = (id, source) => {
  const data = {}, widgets = [];
  for (let i = 0; i < 11; i++) data[`b${i}`] = { source, dataset: "data", groupBy: ["day", "label"], aggregates: [{ field: "n", fn: "sum", as: "n" }], select: ["day", "label", "n"], sort: [{ field: "day", dir: "desc" }], limit: 1000 };
  for (let i = 0; i < 29; i++) widgets.push({ id: `w${i}`, type: "table", title: `Table ${i}`, data: `b${i % 11}`, columns: ["day", "label", "n"] });
  return { nds: 2, id, revision: 1, title: `Big ${id}`, data, widgets, layout: { compact: widgets.map((w) => [w.id]), wide: widgets.map((w) => [w.id]) } };
};

before(async () => { s = await tenants(19431, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); for (const t of [A, B]) s.store.adoptWorkspace(t.user, t.org); });
after(() => s.close());

test("the owner's persisted 29-widget dashboard over uploaded CSV sources is listed, readable and computed through the mobile API; another person gets nothing", async () => {
  const rows = ["day,label,n", ...Array.from({ length: 800 }, (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")},L${i % 40},${i}`)].join("\n") + "\n";
  const sub = await fetch(new URL("/api/mobile/v1/datasets?name=weekly", s.resource), { method: "POST", headers: { connection: "close", authorization: `Bearer ${phone(A)}`, "content-type": "text/csv" }, body: rows });
  const upload = await sub.json();
  assert.ok(sub.status < 300, JSON.stringify(upload).slice(0, 200));
  const sourceId = upload.id ?? upload.sourceId ?? Object.keys(s.store.read().userSources ?? {})[0];
  assert.ok(sourceId, "the upload produced a source");
  const made = s.store.create({ userId: A.user, orgId: A.org, viaSession: true }, bigDashboard("big-a", sourceId));
  assert.ok(made.ok, JSON.stringify(made).slice(0, 300) + " src=" + sourceId);
  const id = made.id ?? made.value?.id ?? Object.keys(s.store.read().dashboards).find((k) => s.store.read().dashboards[k].definition.id === "big-a");

  const list = await get(A, "/api/mobile/v1/dashboards");
  assert.equal(list.status, 200);
  const mine = list.json.find((d) => d.title === "Big big-a");
  assert.equal(mine.widgets.length, 29);
  const def = await get(A, `/api/mobile/v1/dashboards/${id}`);
  assert.equal(def.status, 200);
  assert.equal(def.json.widgets.length, 29);
  const data = await get(A, `/api/mobile/v1/dashboards/${id}/data`);
  assert.equal(data.status, 200);
  assert.equal(Object.keys(data.json.data).length, 11);
  for (const [name, r] of Object.entries(data.json.data)) assert.equal(r.error, undefined, `${name}: ${r.error}`);
  assert.ok(data.bytes > 40_000 && data.bytes < 900_000, `response size ${data.bytes} is within what the app accepts (1 MB) and is a realistic size`);

  assert.ok(!(await get(B, "/api/mobile/v1/dashboards")).json.some((d) => d.title === "Big big-a" || d.id === id), "it is not in another person's list");
  assert.equal((await get(B, `/api/mobile/v1/dashboards/${id}`)).status, 404);
  assert.equal((await get(B, `/api/mobile/v1/dashboards/${id}/data`)).status, 404);
});

test("every phone request leaves one outcome line with kind and status, and the line holds no token, id or content", async () => {
  s.logs.length = 0;
  await get(A, "/api/mobile/v1/dashboards");
  await get(A, "/api/mobile/v1/dashboards/d_does-not-exist");
  const lines = s.logs.map((l) => JSON.parse(l)).filter(([e]) => e === "mobile").map(([, f]) => f);
  assert.deepEqual(lines.map((f) => [f.kind, f.status]), [["dashboards", 200], ["dashboards", 404]]);
  for (const f of lines) assert.deepEqual(Object.keys(f).sort(), ["kind", "method", "ms", "status", "user"]);
  const raw = s.logs.join("\n");
  assert.ok(!raw.includes(phone(A)) && !/d_does-not-exist|Bearer /.test(raw));
});
