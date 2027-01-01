// Laptop data sources: the existing web app uploads, lists, previews and deletes a person's own CSV files through /api/datasets, as a signed-in
// browser session only. Offline: synthetic tokens, a temporary store, synthetic CSV text.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, enableOrg, start, tool } from "./helpers.mjs";
import { TOOL_REGISTRY } from "../src/tool-registry.mjs";

const CSV = "region,units\nNorth,10\nSOUTHSECRET,4\n";
const CLAUDE = "client_laptop_test";
let s, origin;
const web = async (who, method, path, body, headers = {}) => {
  const token = who === null ? null : typeof who === "string" ? who : s.browser(who);
  const res = await fetch(new URL(path, s.resource), { method, headers: { ...(method === "GET" ? {} : { origin }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": typeof body === "string" ? "text/csv" : "application/json" }), ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};
const up = (who, name, csv = CSV, headers) => web(who, "POST", `/api/datasets?name=${encodeURIComponent(name)}`, csv, headers);
before(async () => { s = await tenants(19171); origin = new URL(s.resource).origin; });
after(() => s.close());

test("a signed-in person uploads, lists, reads, previews and deletes their own file", async () => {
  assert.equal((await web(A, "GET", "/api/datasets")).json.sources.length, 0);
  const made = await up(A, "laptop file");
  assert.equal(made.status, 201); assert.match(made.json.id, /^u_[0-9a-f]{16}$/);
  assert.deepEqual(made.json.fields.map((f) => `${f.name}:${f.type}`), ["region:string", "units:integer"]);
  const list = (await web(A, "GET", "/api/datasets")).json;
  assert.deepEqual(list.sources.map((x) => x.name), ["laptop file"]); assert.ok(list.limits.maxBytes > 0);
  assert.equal((await web(A, "GET", `/api/datasets/${made.json.id}`)).json.rowCount, 2);
  const pv = (await web(A, "GET", `/api/datasets/${made.json.id}/preview`)).json;
  assert.equal(pv.rows.length, 2); assert.ok(JSON.stringify(pv).includes("North"), "the owner's own preview shows their rows");
  assert.equal((await web(A, "DELETE", `/api/datasets/${made.json.id}`)).status, 200);
  assert.equal((await web(A, "GET", `/api/datasets/${made.json.id}`)).status, 404);
});

test("errors are specific, and the upload limits and validation are the same as on the phone", async () => {
  assert.equal((await web(A, "POST", "/api/datasets?name=x", "not,csv\n1\n", { "content-type": "application/json" })).status, 415);
  const bad = await up(A, "bad", "a,a\n1,2\n"); assert.equal(bad.status, 422); assert.ok(bad.json.message);
  assert.equal((await up(A, "")).status, 422);
  assert.equal((await up(A, "huge", `a\n${"x".repeat(2 * 1024 * 1024 + 10)}\n`)).status, 413);
  assert.equal((await web(A, "GET", "/api/datasets/not-an-id")).status, 404);
  assert.equal((await web(A, "GET", "/api/datasets/u_0123456789abcdef/dashboard")).status, 404, "no mapping to a dashboard from the laptop page");
  assert.equal((await web(A, "POST", "/api/datasets/u_0123456789abcdef/dashboard", {})).status, 404);
});

test("tenants are isolated: another person sees and changes nothing of this file", async () => {
  const mine = (await up(A, "private to A")).json.id;
  assert.deepEqual((await web(B, "GET", "/api/datasets")).json.sources, []);
  for (const [m, p] of [["GET", ""], ["GET", "/preview"], ["DELETE", ""]]) assert.equal((await web(B, m, `/api/datasets/${mine}${p}`)).status, 404, `${m} ${p}`);
  assert.equal((await web(A, "GET", `/api/datasets/${mine}`)).status, 200, "and A's file is untouched");
  assert.equal(JSON.stringify((await up(B, "B file")).json).includes("private to A"), false);
});

test("only a verified browser session may use it: OAuth/MCP tokens, no token and junk are refused; the owner is never taken from the request", async () => {
  assert.equal((await web(null, "GET", "/api/datasets")).status, 401);
  assert.equal((await web("junk", "GET", "/api/datasets")).status, 401);
  assert.equal((await web(s.oauth(A), "GET", "/api/datasets")).status, 403, "an MCP/OAuth token holder is a possible outside recipient");
  assert.equal((await web(s.oauth(A, { claims: { client_id: CLAUDE } }), "POST", "/api/datasets?name=x", CSV)).status, 403);
  const forged = await web(A, "POST", `/api/datasets?name=forged&ownerId=${B.user}&orgId=${B.org}`, CSV);
  assert.equal(forged.status, 201);
  assert.deepEqual((await web(B, "GET", "/api/datasets")).json.sources.map((x) => x.name).includes("forged"), false);
  assert.equal((await web(A, "GET", "/api/datasets")).json.sources.some((x) => x.name === "forged"), true);
});

test("defense in depth: a change from another origin is refused, and a read-only viewer cannot upload", async () => {
  assert.equal((await up(A, "evil", CSV, { origin: "http://evil.example" })).status, 403);
  const viewer = await import("./tenants.mjs"); const V = viewer.VIEWER;
  assert.equal((await up(V, "viewer upload")).status, 403, "editor permission is required");
  assert.equal((await web(V, "GET", "/api/datasets")).status, 200, "a viewer may read their own list");
});

test("through the public name these routes do not exist", async () => {
  const p = await start(19172, { publicOrigin: "https://nexus-laptop.trycloudflare.com", mobileClientIds: ["c"], publicLimits: { perCaller: 1e9, failuresPerCaller: 1e9, global: 1e9 } });
  try {
    const raw = (path, method = "GET") => new Promise((resolve, reject) => { const r = http.request({ agent: false, host: "127.0.0.1", port: 19172, path, method, headers: { host: "nexus-laptop.trycloudflare.com", "content-type": "text/csv" } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); }); r.on("error", reject); r.end(method === "POST" ? CSV : undefined); });
    for (const [path, m] of [["/api/datasets", "GET"], ["/api/datasets?name=x", "POST"], ["/api/datasets/u_0123456789abcdef", "DELETE"], ["/api/datasets/u_0123456789abcdef/preview", "GET"], ["/app/sources.js", "GET"]]) assert.equal(await raw(path, m), 404, `${m} ${path}`);
  } finally { await p.close(); }
});

test("Claude's user_source_list stays metadata-only for these files, and MCP has no approve/reject tool", async () => {
  const id = (await up(A, "for claude")).json.id;
  enableOrg(s.consent, A.org); allowMcp(s.consent, A.user, A.org, CLAUDE, "T2");
  const r = await tool(s.resource, s.oauth(A, { claims: { client_id: CLAUDE } }), "user_source_list");
  assert.equal(r.error, undefined);
  const mine = r.value.find((x) => x.id === id);
  assert.deepEqual(Object.keys(mine).sort(), ["columns", "id", "name", "rowCount"]);
  const text = JSON.stringify(r.value);
  for (const leak of ["SOUTHSECRET", "North", "sha256", "bytes", ".json"]) assert.equal(text.includes(leak), false, leak);
  assert.equal(text.includes("private to A"), true, "A's own files are listed by name");
  const names = TOOL_REGISTRY.filter((e) => e.surfaces.includes("mcp")).map((e) => e.name);
  assert.ok(!names.some((n) => /approve|reject|decide|accept|delete|upload|source_create/.test(n)), names.join());
});

test("the page is served from the fixed list, as a module that sends no markup and reads no storage", async () => {
  const res = await fetch(new URL("/app/sources.js", s.resource));
  assert.equal(res.status, 200); assert.match(res.headers.get("content-type"), /javascript/);
  assert.match(res.headers.get("content-security-policy"), /script-src 'self'/);
  const src = readFileSync(new URL("../web/sources.js", import.meta.url), "utf8");
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "eval(", "localStorage", "sessionStorage", "document.write"]) assert.equal(src.includes(bad), false, bad);
  assert.equal((await fetch(new URL("/app/../src/app.mjs", s.resource))).status, 404);
});

test("the error screen releases the Data sources view, so the page redraws once the connection recovers", () => {
  const app = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  const handler = app.slice(app.indexOf("} catch (e) {"), app.indexOf("} finally {"));
  assert.match(handler, /sourcesView\?\.destroy\(\);\s*sourcesView = null;/, "the refresh error handler must clear sourcesView, or refresh() returns early on it forever");
});
