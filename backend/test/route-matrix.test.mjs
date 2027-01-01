// M1: REGRESSION MATRIX of every existing route against every credential kind, pinned to the CURRENT behavior.
// It exists so that milestone M2 (fixed route-to-verifier mapping) can change authentication behavior only where the owner has
// reviewed the diff of test/fixtures/route-matrix.json. Synthetic people, synthetic keys, a temporary store, a test-double provider:
// nothing here reaches Claude, Clerk or any provider, and sharing and egress stay off.
// Regenerate the golden file ONLY deliberately:  UPDATE_ROUTE_MATRIX=1 node --test test/route-matrix.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { A, VIEWER, OUTSIDER, tenants } from "./tenants.mjs";
import { keys, sign } from "./helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN = join(HERE, "fixtures", "route-matrix.json");
const PORT = 19110;
const provider = { name: "test-double", async *send() { return; } }; // chat routes are live; no turn is ever started
const OTHER_KEY = keys();
let s, origin;
before(async () => { s = await tenants(PORT, { chat: { provider, turnTimeoutMs: 2000, streamBeatMs: 100 } }); origin = new URL(s.resource).origin; });
after(() => s.close());

// ---- credentials ----
const past = () => Math.floor(Date.now() / 1000) - 3600;
const SESSION_HEADER = { typ: "JWT", cat: "cl_B7d4PD111AAA" };
const sessionClaims = (t, more = {}) => ({ aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: t.org }, ...more });
const session = (t, { claims = {}, header = {}, key } = {}) => sign(s.resource, { user: t.user, header: { ...SESSION_HEADER, ...header }, claims: sessionClaims(t, claims), ...(key ? { key } : {}) });
const CREDENTIALS = {
  none: () => null,
  junk: () => "not-a-token",
  session_editor: () => s.browser(A),
  session_viewer: () => s.browser(VIEWER),
  session_non_member: () => s.browser(OUTSIDER),
  session_expired: () => session(A, { claims: { iat: past() - 600, nbf: past() - 600, exp: past() } }),
  session_wrong_azp: () => session(A, { claims: { azp: "http://evil.test" } }),
  session_forged_key: () => session(A, { key: OTHER_KEY.privateKey }),
  oauth_valid: () => s.oauth(A),
  oauth_viewer: () => s.oauth(VIEWER),
  oauth_wrong_audience: () => sign("http://localhost:1/other", { user: A.user, org: A.org }),
  oauth_expired: () => s.oauth(A, { claims: { iat: past() - 600, nbf: past() - 600, exp: past() } }),
  oauth_forged_key: () => sign(s.resource, { user: A.user, org: A.org, key: OTHER_KEY.privateKey }),
  oauth_wrong_issuer: () => s.oauth(A, { claims: { iss: "https://evil.example.com" } }),
  oauth_no_read_scope: () => s.oauth(A, { scope: "" }),
  // Probes of today's verifier selection, which keys on the UNSIGNED `typ` header (pinned here; M2 replaces it):
  probe_oauth_claims_typ_jwt: () => s.oauth(A, { header: { typ: "JWT" } }),
  probe_session_claims_typ_atjwt: () => session(A, { header: { typ: "at+jwt" } }),
};

// ---- routes: every route family the server has today ----
const JSON_BODY = {};
const PROP = "p_000000000000000000000000", CONV = "c_0000000000000000", DEST = "dst_0000000000000000";
const ROUTES = [
  ["GET", "/", undefined, "none"], ["GET", "/missing-asset.js", undefined, "none"], ["GET", "/view/not-a-ticket", undefined, "none"],
  ["GET", "/.well-known/oauth-protected-resource", undefined, "none"], ["GET", "/.well-known/oauth-protected-resource/mcp", undefined, "none"],
  ["GET", "/other", undefined, "none"],
  ["GET", "/mcp", undefined, "none"], ["POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, "none"], ["DELETE", "/mcp", undefined, "none"],
  ["GET", "/api/dashboards", undefined, "match"], ["GET", "/api/dashboards/dashboard-a1", undefined, "match"], ["GET", "/api/dashboards/dashboard-a1/data", undefined, "match"],
  ["GET", "/api/workspaces", undefined, "match"], ["GET", "/api/sources", undefined, "match"], ["POST", "/api/dashboards", JSON_BODY, "match"], ["GET", "/api/nope", undefined, "match"],
  ["GET", "/api/destinations", undefined, "match"], ["POST", "/api/destinations", JSON_BODY, "match"], ["GET", `/api/destinations/${DEST}`, undefined, "match"],
  ["DELETE", `/api/destinations/${DEST}`, undefined, "match"], ["POST", `/api/destinations/${DEST}/view`, JSON_BODY, "match"],
  ["GET", "/api/proposals", undefined, "match"], ["GET", `/api/proposals/${PROP}`, undefined, "match"], ["GET", `/api/proposals/${PROP}/data`, undefined, "match"],
  ["POST", `/api/proposals/${PROP}/approve`, { sha256: "0".repeat(64) }, "match"], ["POST", `/api/proposals/${PROP}/reject`, JSON_BODY, "match"],
  ["GET", "/api/groups", undefined, "match"], ["POST", "/api/groups", JSON_BODY, "match"],
  ["GET", "/api/conversations", undefined, "match"], ["POST", "/api/conversations", JSON_BODY, "match"], ["GET", `/api/conversations/${CONV}`, undefined, "match"],
  ["POST", `/api/conversations/${CONV}/messages`, { text: "hello" }, "match"], ["POST", `/api/conversations/${CONV}/cancel`, JSON_BODY, "match"],
  ["GET", `/api/conversations/${CONV}/events`, undefined, "match"], ["DELETE", `/api/conversations/${CONV}`, undefined, "match"], ["POST", `/api/conversations/${CONV}/approvals`, JSON_BODY, "match"],
  ["GET", "/api/consent", undefined, "match"], ["POST", "/api/consent/grant", JSON_BODY, "match"], ["POST", "/api/consent/revoke", JSON_BODY, "match"],
  ["GET", "/api/session/events?tab=tab_0000000000000000", undefined, "match"], ["POST", "/api/session/state", { tabId: "tab_0000000000000000" }, "match"],
  ["POST", "/api/session/disconnect", { tabId: "tab_0000000000000000" }, "match"], ["POST", "/api/session/commands/cmd_0000000000000000/ack", { tabId: "tab_0000000000000000" }, "match"],
  // Origin handling: a native client sends none, a hostile page sends another origin.
  ["GET", "/api/dashboards", undefined, "none"], ["GET", "/api/dashboards", undefined, "evil"], ["POST", "/api/consent/grant", JSON_BODY, "none"], ["POST", "/api/consent/grant", JSON_BODY, "evil"],
  ["GET", "/mcp", undefined, "evil"], ["POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, "evil"],
];
const rid = ([m, p, , o]) => `${m} ${p} [origin:${o}]`;

async function call([method, path, body, originMode], token) {
  const headers = {};
  if (originMode === "match") headers.origin = origin; else if (originMode === "evil") headers.origin = "http://evil.test";
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (path === "/mcp") headers.accept = "application/json, text/event-stream";
  let res;
  try { res = await fetch(new URL(path, s.resource), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000) }); } catch { return { status: "no-response" }; }
  const ct = res.headers.get("content-type") ?? "";
  let text = "";
  if (ct.includes("text/event-stream")) await res.body.cancel(); else { try { text = await res.text(); } catch { text = ""; } }
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  const www = res.headers.get("www-authenticate");
  const err = typeof json?.error === "string" && /^[a-z_]{1,40}$/.test(json.error) ? json.error : null;
  return { status: res.status, ...(err ? { error: err } : {}), ...(www ? { challenge: /error="invalid_token"/.test(www) ? "invalid_token" : /insufficient_scope/.test(www) ? "insufficient_scope" : "bearer" } : {}), ...(ct.includes("text/event-stream") ? { stream: true } : {}) };
}

async function runMatrix() {
  const out = [];
  for (const route of ROUTES) {
    const row = { route: rid(route), results: {} };
    for (const [name, make] of Object.entries(CREDENTIALS)) row.results[name] = await call(route, make());
    out.push(row);
  }
  return out;
}

let first;
test("matrix: every existing route x every credential kind equals the reviewed golden file", async () => {
  first = await runMatrix();
  const actual = { note: "Pinned CURRENT behavior (M1). Any diff must be reviewed by the owner before M2 may change it.", credentials: Object.keys(CREDENTIALS), rows: first };
  if (process.env.UPDATE_ROUTE_MATRIX === "1") { writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 1)}\n`); return; }
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
  const diffs = [];
  for (const row of actual.rows) {
    const g = golden.rows.find((r) => r.route === row.route);
    if (!g) { diffs.push(`new route row ${row.route}`); continue; }
    for (const name of actual.credentials) if (JSON.stringify(row.results[name]) !== JSON.stringify(g.results[name])) diffs.push(`${row.route} / ${name}: golden ${JSON.stringify(g.results[name])} actual ${JSON.stringify(row.results[name])}`);
  }
  for (const g of golden.rows) if (!actual.rows.some((r) => r.route === g.route)) diffs.push(`missing route row ${g.route}`);
  assert.deepEqual(actual.credentials, golden.credentials, "credential kinds changed");
  assert.equal(diffs.length, 0, `${diffs.length} cell(s) differ:\n${diffs.slice(0, 40).join("\n")}`);
});

test("matrix is deterministic: a second full run gives identical results", async () => {
  const second = await runMatrix();
  assert.deepEqual(second, first);
});

const row = (r) => first.find((x) => x.route === r);
const AUTH_ROUTES = ROUTES.filter(([, p]) => p === "/mcp" || p.startsWith("/api/"));

test("current-behavior invariants that must hold before and after M2 (independent of the golden file)", () => {
  for (const r of AUTH_ROUTES.filter(([, , , o]) => o !== "evil")) {
    const x = row(rid(r)).results;
    for (const bad of ["none", "junk", "session_expired", "session_forged_key", "oauth_expired", "oauth_forged_key", "oauth_wrong_issuer", "oauth_wrong_audience"]) assert.equal(x[bad].status, 401, `${rid(r)} with ${bad}`);
  }
});

test("surface separation today: no OAuth token reaches a browser route, no browser session reaches /mcp", () => {
  for (const r of AUTH_ROUTES.filter(([, p, , o]) => p.startsWith("/api/") && o === "match")) {
    const x = row(rid(r)).results;
    for (const c of ["oauth_valid", "oauth_viewer"]) assert.ok(x[c].status === 401 || x[c].status === 403, `${rid(r)} with ${c}: ${x[c].status}`);
  }
  for (const r of AUTH_ROUTES.filter(([, p, , o]) => p === "/mcp" && o === "none")) {
    const x = row(rid(r)).results;
    for (const c of ["session_editor", "session_viewer"]) assert.notEqual(x[c].status, 200, `${rid(r)} with ${c}`);
  }
});

test("route inventory: the server's route families are exactly the ones this matrix covers", () => {
  const src = readFileSync(join(HERE, "..", "src", "app.mjs"), "utf8");
  const kinds = new Set([...src.matchAll(/kind === "([a-z]+)"/g)].map((m) => m[1]));
  // Mobile-only families live under /api/mobile/v1 only (a human session on the phone); they have no /api/<family> route and are covered by their own
  // suite, which this test requires to exist and to name the family.
  const MOBILE_ONLY = [["datasets", "user-sources.test.mjs"], ["sharing", "workspace-sharing.test.mjs"], ["account", "account-deletion.test.mjs"]];
  for (const [k, file] of MOBILE_ONLY) { kinds.delete(k); assert.ok(readFileSync(join(HERE, file), "utf8").includes(`/${k}`), `no mobile test names /${k}`); }
  assert.deepEqual([...kinds].sort(), ["conversations", "consent", "dashboards", "destinations", "groups", "proposals", "session", "sources"].sort(), "a new /api route family was added: extend the matrix first");
  for (const p of ["/mcp", "/view/", "/.well-known/oauth-protected-resource", "/api/"]) assert.ok(src.includes(`"${p}`) || src.includes(`\`${p}`), `route anchor ${p} missing from app.mjs`);
  for (const k of ["destinations", "groups", "proposals", "conversations", "consent", "session", "dashboards", "sources"]) assert.ok(ROUTES.some(([, p]) => p.startsWith(`/api/${k}`)), `matrix lacks /api/${k}`);
});
