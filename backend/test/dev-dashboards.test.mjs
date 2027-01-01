// A2: the dashboards the phone reads from the isolated dev server: several real dashboards, bounded data, read-only, tenant-isolated.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startDevMobile } from "../src/dev-mobile-server.mjs";
import { DEV_DASHBOARDS } from "../src/dev-dashboards.mjs";
import { QUERY_LIMITS } from "../vendor/nexus/core/query.js";
import { ROOT } from "../src/config.mjs";

const PORT = 19123, base = `http://localhost:${PORT}`;
let s, t, sess;
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const get = (path, headers = sess) => fetch(`${base}${path}`, { headers });
before(async () => { s = await startDevMobile({ port: PORT, env: { NEXUS_DEV_MOBILE: "1" } }); t = await (await post("/dev/pair", { code: s.newCode() })).json(); sess = { authorization: `Bearer ${t.sessionToken}`, origin: base }; });
after(async () => { await s.close(); });

test("the list holds several different dashboards, none of them hardcoded in the client contract", async () => {
  const r = await get("/api/dashboards");
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.ok(list.length >= 4, `got ${list.length}`);
  assert.equal(new Set(list.map((d) => d.id)).size, list.length);
  for (const d of DEV_DASHBOARDS) assert.ok(list.some((x) => x.title === d.title), d.title);
  assert.ok(list.every((d) => d.nds === 2 && typeof d.revision === "number" && Array.isArray(d.widgets)));
});

test("each dashboard opens by id and returns bounded data with no error bindings", async () => {
  const list = await (await get("/api/dashboards")).json();
  for (const d of list) {
    const one = await (await get(`/api/dashboards/${d.id}`)).json();
    assert.equal(one.id, d.id);
    const res = await get(`/api/dashboards/${d.id}/data`);
    assert.equal(res.status, 200);
    const text = await res.text();
    const data = JSON.parse(text);
    assert.ok(text.length < QUERY_LIMITS.maxBytes * Math.max(1, Object.keys(d.data).length), `${d.title} is bounded (${text.length} bytes)`);
    for (const [name, r] of Object.entries(data.data)) {
      assert.equal(r.error, undefined, `${d.title}.${name}`);
      assert.ok(r.rows.length <= QUERY_LIMITS.maxRows);
    }
  }
});

test("controls change the data; unknown controls and values cannot inject a query or another organization", async () => {
  const list = await (await get("/api/dashboards")).json();
  const sales = list.find((d) => d.title === "Monthly sales (backend)");
  const all = await (await get(`/api/dashboards/${sales.id}/data`)).json();
  const north = await (await get(`/api/dashboards/${sales.id}/data?region=North`)).json();
  assert.equal(north.controls.region, "North");
  assert.notDeepEqual(all.data.total.rows, north.data.total.rows);
  const hostile = await get(`/api/dashboards/${sales.id}/data?region=North%27%20OR%201%3D1&source=support&org=org_other&query=x`);
  assert.equal(hostile.status, 200);
  assert.notEqual((await hostile.json()).controls.region, "North' OR 1=1");
});

test("read-only and isolated: no write route, other tenants invisible, the OAuth token and revoked tokens are refused", async () => {
  const other = s.store.create({ userId: "user_other", orgId: "org_other" }, { ...DEV_DASHBOARDS[1], title: "Other tenant board" });
  assert.equal(other.ok, true, JSON.stringify(other));
  const list = await (await get("/api/dashboards")).json();
  assert.ok(!list.some((d) => d.title === "Other tenant board"));
  assert.equal((await get(`/api/dashboards/${other.value.id}`)).status, 404);
  assert.equal((await get(`/api/dashboards/${other.value.id}/data`)).status, 404);
  for (const method of ["POST", "PUT", "DELETE"]) assert.ok([404, 405, 403].includes((await fetch(`${base}/api/dashboards`, { method, headers: { ...sess, "content-type": "application/json" }, body: "{}" })).status), method);
  assert.equal((await get("/api/dashboards", { authorization: `Bearer ${t.mcpToken}`, origin: base })).status, 403);
  assert.equal((await get("/api/dashboards", { origin: base })).status, 401);
  const t2 = await (await post("/dev/pair", { code: s.newCode() })).json();
  assert.equal((await post("/dev/revoke", {}, { authorization: `Bearer ${t2.sessionToken}` })).status, 200);
  assert.equal((await get("/api/dashboards")).status, 401, "after revoke the old session cannot read");
});

test("this feature touches no production file", () => {
  for (const f of ["server.mjs", "app.mjs", "store.mjs", "data.mjs", "tool-registry.mjs"]) assert.ok(!/dev-dashboards|DEV_DASHBOARDS/.test(readFileSync(`${ROOT}src/${f}`, "utf8")), f);
});
