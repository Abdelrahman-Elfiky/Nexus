// What an outside assistant (MCP) is told when a proposal is refused. Only a refused dashboard DEFINITION (propose_dashboard + invalid_dashboard) carries the
// validator's path and message; every other error is a bare code; nothing from a CSV, a stored source, a secret or the file system can ride along.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { A, tenants } from "./tenants.mjs";
import { allowMcp, enableOrg, tool } from "./helpers.mjs";
import { minimizeResult } from "../src/content.mjs";

const CLAUDE = "client_err_detail", CELL = "ZZ_CELL_VALUE_7719", STORED = "ZZ_STORED_VALUE_4402";
const SALES = `region,units\n${CELL},10\nSouth,4\n`;
let s;
const def = () => JSON.parse(readFileSync("integration/newsletter-dashboard.definition.json", "utf8"));
const NL = () => ["file-daily", "file-weekly", "file-mailings"].map((ref, i) => ({ ref, name: ["daily_x", "weekly_x", "mailings_x"][i], csv: `a,b\n${CELL},1\n` }));
const call = async (definition, files) => { const r = await tool(s.resource, s.oauth(A, { claims: { client_id: CLAUDE } }), "propose_dashboard", { definition, ...(files ? { files } : {}) }); return { raw: JSON.stringify(r), body: typeof r.error === "string" ? JSON.parse(r.error) : r }; };
before(async () => { s = await tenants(19271, {}); enableOrg(s.consent, A.org); allowMcp(s.consent, A.user, A.org, CLAUDE, "T3");
  const ing = (await import("../src/csv-ingest.mjs")).ingestCsv(Buffer.from(`k,v\n${STORED},1\n`)).value;
  assert.equal(s.store.sources.create({ userId: A.user, orgId: A.org, viaSession: true }, "existing_one", ing).ok, true); });
after(() => s.close());

test("a refused definition returns its exact path and a safe explanation through the external MCP path", async () => {
  const bad = def(); bad.data.kpiGrowth.select = bad.data.kpiGrowth.select.filter((f) => f !== "brand");
  const { body } = await call(bad, NL());
  assert.deepEqual(Object.keys(body).sort(), ["error", "message", "path"]);
  assert.equal(body.error, "invalid_dashboard"); assert.equal(body.path, "$.data.kpiGrowth");
  assert.match(body.message, /uses "brand".*not in its select list/);
  const plain = await call(Object.assign(def(), { widgets: [] }));
  assert.equal(JSON.parse(JSON.stringify(plain.body)).error, "invalid_dashboard", "a plain proposal (no files) is explained the same way");
  assert.ok(plain.body.path?.startsWith("$"));
  const unknown = await call(Object.assign(def(), { data: { ...def().data, kpiGrowth: { ...def().data.kpiGrowth, source: "file-nope" } } }), NL());
  assert.deepEqual([unknown.body.error, unknown.body.path], ["invalid_dashboard", "$.data.kpiGrowth.source"]);
});

test("every other refusal stays a bare code, with no path or message", async () => {
  const cases = [
    ["duplicate name, different contents", () => call(def(), NL().map((f, i) => (i === 0 ? { ...f, name: "existing_one" } : f)))],
    ["bad csv", () => call(def(), NL().map((f, i) => (i === 0 ? { ...f, csv: "a,a\n1,2\n" } : f)))],
    ["unused file", () => call(def(), [...NL(), { ref: "file-extra", name: "extra_x", csv: "a,b\n1,2\n" }])],
  ];
  for (const [label, run] of cases) { const { body, raw } = await run(); assert.deepEqual(Object.keys(body), ["error"], `${label}: ${raw}`); assert.match(body.error, /^[a-z_]+$/, label); }
});

test("no CSV cell, stored value or source name appears in any error response", async () => {
  const bad = def(); delete bad.layout;
  const all = [await call(bad, NL()), await call(def(), NL().map((f, i) => (i === 0 ? { ...f, name: "existing_one" } : f))), await call(def(), [{ ref: "file-daily", name: "bad", csv: `a,a\n${CELL},2\n` }])];
  for (const { raw } of all) for (const secret of [CELL, STORED, "existing_one", "nexus-poc", "store.json", "D:\\"]) assert.equal(raw.includes(secret), false, `${secret} must not appear: ${raw}`);
});

test("the filter itself: only propose_dashboard + invalid_dashboard with a strict path and a clean message passes", () => {
  const ok = { ok: false, error: "invalid_dashboard", detail: { path: "$.data.a.filter[0]", message: 'Data "a" uses "brand" in filter but not in select.' } };
  assert.deepEqual(minimizeResult("propose_dashboard", ok), { ok: false, error: "invalid_dashboard", path: "$.data.a.filter[0]", message: ok.detail.message });
  for (const tool of ["propose_source", "user_source_list", "nexus_status", "schema_get"]) assert.deepEqual(minimizeResult(tool, ok), { ok: false, error: "invalid_dashboard" }, tool);
  for (const code of ["duplicate_name", "invalid_csv", "limit", "forbidden", "invalid_files"]) assert.deepEqual(minimizeResult("propose_dashboard", { ...ok, error: code }), { ok: false, error: code }, code);
  const stripped = { ok: false, error: "invalid_dashboard" };
  const msgs = ["C:\\Users\\me\\x", "see D:/nexus-poc/data/store.json", "/home/me/x", "https://evil.example/x", "token sk-ant-abcdefgh12345678", "password=hunter22xx", "line\nbreak", "caf\u00e9", "x".repeat(501), "", 5, undefined];
  for (const message of msgs) assert.deepEqual(minimizeResult("propose_dashboard", { ...ok, detail: { path: "$.data.a", message } }), stripped, String(message).slice(0, 30));
  for (const path of ["data.a", "$.data.a b", "$.data.a/../x", "$." + "a.".repeat(20), `$.${"a".repeat(41)}`, 7, undefined]) assert.deepEqual(minimizeResult("propose_dashboard", { ...ok, detail: { path, message: "fine" } }), stripped, String(path).slice(0, 30));
  assert.deepEqual(minimizeResult("propose_dashboard", { ok: false, error: "invalid_dashboard", detail: { path: "$", message: "fine", extra: "x" }, other: "y" }), { ok: false, error: "invalid_dashboard", path: "$", message: "fine" });
});
