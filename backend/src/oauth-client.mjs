// Scripted OAuth client against the REAL Clerk instance. You sign in and click consent in your browser.
// Tokens stay in memory. The only one ever written is a DPAPI-encrypted access token for the next-day expiry test.
// Output and reports contain outcomes only: never tokens, codes or keys.
//   node src/oauth-client.mjs flow | lifecycle | deletion | expiry-check | verify
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { createVerifier } from "./auth.mjs";
import { loadConfig, ROOT, SCOPE_READ, SCOPE_WRITE } from "./config.mjs";
import { sampleDashboard } from "./dashboards.mjs";
import { Store } from "./store.mjs";
import { protect, unprotect } from "./dpapi.mjs";
import { clerkSecretKey } from "./secret.mjs";

// OUT OF DATE since the consent boundary: it expects OAuth tokens to read /api and MCP to offer the document tools, and neither is
// true any more. Running it would sign in for real and then report false failures, so it stops here until it is rewritten.
console.error("oauth-client.mjs is out of date and does not run. See PHASE-B-DATA-PRIVACY-PLAN.md, section 17.");
process.exit(2);

const cfg = loadConfig();
const ORGS = { alice: "org_3NYoI3qZmrwWQjLU6KUbYz7NOKc", bob: "org_3NYoKK36buPQ9VFlfvpUrZJeMww" };
const REDIRECT = "http://127.0.0.1:8976/callback";
const FULL = `${SCOPE_READ} ${SCOPE_WRITE} user:org:read offline_access`;
const rl = createInterface({ input: process.stdin, output: process.stdout });
const report = `${ROOT}results/${process.argv[2]}-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
const live = new Set(); // refresh tokens still to revoke

const note = (id, verdict, detail) => { const line = `| ${id} | ${verdict} | ${detail} |`; console.log(line); appendFileSync(report, `${line}\n`); };
const check = (id, ok, detail) => note(id, ok ? "PASS" : "FAIL", detail);

const metaRes = await fetch(`${cfg.issuer}/.well-known/oauth-authorization-server`);
if (!metaRes.ok) throw new Error(`no authorization server metadata (${metaRes.status})`);
const meta = await metaRes.json();

async function authorize(label, { resource = cfg.resource, scope = FULL } = {}) {
  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(meta.authorization_endpoint);
  Object.entries({ response_type: "code", client_id: cfg.scriptClientId, redirect_uri: REDIRECT, scope, state, prompt: "consent",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...(resource ? { resource } : {}) })
    .forEach(([k, v]) => url.searchParams.set(k, v));
  let done;
  const got = new Promise((r) => { done = r; });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, REDIRECT);
    if (u.pathname !== "/callback") { res.writeHead(404); return res.end(); }
    res.end("Done. You can close this window.");
    done(Object.fromEntries(u.searchParams));
  });
  await new Promise((r, j) => { server.once("error", j); server.listen(8976, "127.0.0.1", () => r(undefined)); });
  console.log(`\n>>> ${label}\n>>> Open in a PRIVATE window:\n${url}\n`);
  const q = await got;
  server.close();
  if (q.state !== state) throw new Error("state mismatch");
  if (q.iss !== undefined && q.iss !== cfg.issuer) throw new Error("issuer mismatch in the redirect");
  check("redirect-iss", q.iss === cfg.issuer, q.iss === undefined ? "Clerk sent no iss parameter" : "iss matches the instance");
  if (q.error) return { error: q.error };
  return token({ grant_type: "authorization_code", code: q.code, redirect_uri: REDIRECT, code_verifier: verifier, ...(resource ? { resource } : {}) });
}

async function token(params) {
  const res = await fetch(meta.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: cfg.scriptClientId, ...params }) });
  const body = await res.json().catch(() => ({}));
  if (body.refresh_token) live.add(body.refresh_token);
  return res.ok ? body : { error: body.error ?? `http ${res.status}` };
}
const refresh = (t) => token({ grant_type: "refresh_token", refresh_token: t });
async function revoke(t) {
  const res = await fetch(meta.revocation_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: cfg.scriptClientId, token: t, token_type_hint: "refresh_token" }) });
  if (res.ok) live.delete(t);
  return res.status;
}

const call = (access, path, init = {}) => fetch(new URL(path, cfg.resource), { ...init, headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(access ? { authorization: `Bearer ${access}` } : {}) } });
async function tool(access, name, args = {}) {
  const res = await call(access, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const text = await res.text();
  const msg = JSON.parse(text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "{}"));
  const c = msg.result?.content?.[0]?.text;
  return { status: res.status, text, error: msg.result?.isError ? c : msg.error?.message, value: c && !msg.result.isError ? JSON.parse(c) : undefined };
}
const status = async (access) => (await call(access, "/api/dashboards")).status;

// Everything about ONE user's token, checked as soon as it is issued. Returns false if any check fails.
async function verifyUser(who, t) {
  let ok = true;
  const must = (id, pass, detail) => { check(`${who}-${id}`, pass, detail); ok &&= pass; };
  must("accepted", (await status(t.access_token)) === 200, "signature, issuer and audience accepted by the server");
  const me = (await tool(t.access_token, "whoami")).value;
  must("organization", me?.organizationId === ORGS[who], `user ${me?.userId ?? "-"}, organization ${me?.organizationId ?? "-"}, expected ${ORGS[who]}; membership confirmed by Clerk; role ${me?.role ?? "-"}`);
  const granted = String(t.scope ?? "").split(" ").filter(Boolean);
  const seen = me?.scopes ?? [];
  const need = [SCOPE_READ, SCOPE_WRITE, "user:org:read"];
  must("scopes", need.every((s) => seen.includes(s)), `server sees: ${seen.join(" ") || "-"}; token response says: ${granted.join(" ") || "(no scope field)"}`);
  const c = JSON.parse(Buffer.from(t.access_token.split(".")[1] ?? "e30", "base64url").toString("utf8"));
  must("claims", c.iss === cfg.issuer && [c.aud].flat().includes(cfg.resource) && c.sub === me?.userId, `issuer ${c.iss}, audience ${[c.aud].flat().join(" ")}, subject matches the user`);
  must("expiry", c.exp * 1000 > Date.now() && c.exp - c.iat <= 86400 + 300, `lifetime ${((c.exp - c.iat) / 3600).toFixed(1)} hours`);
  const list = (await tool(t.access_token, "list_dashboards")).value;
  must("own-dashboard", Array.isArray(list) && list.length > 0, `${list?.length ?? 0} dashboard(s) of their own`);
  return ok;
}

// Nothing further starts until the operator creates this file. Gives up after 60 minutes.
async function waitForGo(name) {
  const file = `${ROOT}.state/${name}`;
  console.log(`>>> WAITING: nothing more happens until .state/${name} exists`);
  for (let i = 0; i < 3600 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 1000));
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}

// Passive check: everything a user can list is theirs, although other users' dashboards exist in the store.
async function onlyOwn(who, t) {
  const me = (await tool(t.access_token, "whoami")).value;
  const all = new Store(`${ROOT}data/store.json`).list();
  const mine = all.filter((d) => d.ownerId === me.userId && d.orgId === me.organizationId).map((d) => d.id).sort();
  const viaTool = ((await tool(t.access_token, "list_dashboards")).value ?? []).map((d) => d.id).sort();
  const viaApi = (await (await call(t.access_token, "/api/dashboards")).json()).map((d) => d.id).sort();
  const same = (x) => JSON.stringify(x) === JSON.stringify(mine);
  check(`${who}-only-own`, mine.length > 0 && same(viaTool) && same(viaApi), `tool and API both list exactly ${mine.join(", ")}; ${all.length - mine.length} dashboard(s) of others exist and are not listed`);
}

// Cross-organization isolation, both directions, through the MCP tools and the HTTP API.
// Any request that succeeds, changes data or reveals the owner's data stops the run at once.
async function isolation(alice, bob) {
  const users = {};
  for (const [name, t] of [["alice", alice], ["bob", bob]]) {
    const me = (await tool(t.access_token, "whoami")).value;
    const marker = `private-${name}-${randomBytes(6).toString("hex")}`;
    const first = (await tool(t.access_token, "list_dashboards")).value[0];
    // Each owner puts a unique marker into their own dashboard, so that a leak would be visible.
    const set = await tool(t.access_token, "update_dashboard", { dashboardId: first.id, revision: first.revision, definition: sampleDashboard("x", marker, `${marker}-body`) });
    check(`${name}-own-write-before`, set.status === 200 && set.value?.title === marker, `MCP update of own dashboard: HTTP ${set.status}, revision ${set.value?.revision}`);
    if (set.value?.title !== marker) return false;
    users[name] = { t, id: first.id, marker, secrets: [marker, me.userId, me.organizationId], snapshot: JSON.stringify(set.value), revision: set.value.revision };
  }

  const owned = async (v) => JSON.stringify((await tool(v.t.access_token, "get_dashboard", { dashboardId: v.id })).value);
  const api = async (t, path, method = "GET") => {
    const res = await call(t.access_token, path, { method, ...(method === "GET" ? {} : { body: JSON.stringify(sampleDashboard("x", "taken over", "x")) }) });
    return { status: res.status, text: await res.text() };
  };
  const show = (r) => `HTTP ${r.status}, ${r.error !== undefined ? `MCP isError ${r.error}` : r.text.slice(0, 80)}`;
  const none = "d_doesnotexist";

  for (const [who, other] of [["alice", "bob"], ["bob", "alice"]]) {
    const a = users[who], v = users[other], t = a.t.access_token;
    const change = (dashboardId, revision) => tool(t, "update_dashboard", { dashboardId, revision, definition: sampleDashboard("x", "taken over", "x") });
    /** @type {[string, () => Promise<any>, () => Promise<any>][]} */
    const attempts = [
      ["mcp-read", () => tool(t, "get_dashboard", { dashboardId: v.id }), () => tool(t, "get_dashboard", { dashboardId: none })],
      ["mcp-modify", () => change(v.id, v.revision), () => change(none, v.revision)],
      ["mcp-modify-stale-revision", () => change(v.id, 999), () => change(none, 999)],
      ["api-read", () => api(a.t, `/api/dashboards/${v.id}`), () => api(a.t, `/api/dashboards/${none}`)],
      ...["PUT", "PATCH", "POST", "DELETE"].map((m) => /** @type {[string, () => Promise<any>, () => Promise<any>]} */ ([`api-modify-${m}`, () => api(a.t, `/api/dashboards/${v.id}`, m), () => api(a.t, `/api/dashboards/${none}`, m)])),
    ];
    for (const [name, attempt, control] of attempts) {
      const r = await attempt(), c = await control();
      const mcp = name.startsWith("mcp");
      const refused = mcp ? r.value === undefined && r.error !== undefined : r.status >= 400;
      const leaked = v.secrets.filter((x) => `${r.text} ${r.error ?? ""}`.includes(x));
      const unchanged = (await owned(v)) === v.snapshot;
      const expected = mcp ? r.status === 200 && r.error === '{"error":"not_found"}' : r.status === (name === "api-read" ? 404 : 405);
      const sameAsMissing = r.status === c.status && (mcp ? r.error === c.error : r.text === c.text);
      if (!refused || leaked.length || !unchanged) {
        check(`SECURITY-${who}-on-${other}-${name}`, false, `refused ${refused}, leaked values ${leaked.length}, owner data unchanged ${unchanged}. STOPPED.`);
        return false;
      }
      check(`${who}-on-${other}-${name}`, expected && sameAsMissing, `${show(r)}; ${sameAsMissing ? "identical to a missing ID" : "DIFFERS from a missing ID"}; nothing leaked; owner's data unchanged`);
    }
    const lists = [await tool(t, "list_dashboards"), await api(a.t, "/api/dashboards")];
    const listLeak = lists.some((l) => [v.id, ...v.secrets].some((x) => l.text.includes(x)));
    if (listLeak) { check(`SECURITY-${who}-list`, false, "the other user's data appears in a list. STOPPED."); return false; }
    check(`${who}-lists`, lists.every((l) => l.status === 200), `MCP list HTTP ${lists[0].status}, API list HTTP ${lists[1].status}; nothing of ${other}'s listed`);
    const forged = await tool(t, "list_dashboards", { userId: v.secrets[1], orgId: v.secrets[2] });
    check(`${who}-forged-identity`, forged.value === undefined, `identity passed as arguments refused: HTTP ${forged.status}`);
  }

  // Authorized access must still work afterwards.
  for (const [who, u] of Object.entries(users)) {
    const t = u.t.access_token;
    const read = await tool(t, "get_dashboard", { dashboardId: u.id });
    const viaApi = await api(u.t, `/api/dashboards/${u.id}`);
    const write = await tool(t, "update_dashboard", { dashboardId: u.id, revision: u.revision, definition: sampleDashboard("x", u.marker, `${u.marker}-after`) });
    check(`${who}-own-access-after`, read.value?.title === u.marker && viaApi.status === 200 && write.value?.revision === u.revision + 1,
      `MCP read HTTP ${read.status}, API read HTTP ${viaApi.status}, MCP update HTTP ${write.status} to revision ${write.value?.revision}`);
  }
  return true;
}

// Puts back the dashboards the tests touched, and removes any they managed to create, under the store lock. Nothing else is
// written: a disconnect or role change made while the tests ran stays.
const TEST_TITLES = /^(must not be saved|taken over)$/;
function restoreDashboards(path, before) {
  const was = JSON.parse(before).dashboards;
  new Store(path).change((d) => {
    for (const [id, doc] of Object.entries(was)) if (Object.hasOwn(d.dashboards, id)) d.dashboards[id] = doc;
    for (const [id, doc] of Object.entries(d.dashboards)) if (!Object.hasOwn(was, id) && TEST_TITLES.test(doc.definition.title)) delete d.dashboards[id];
  });
}
const dashboardsAre = (path, before) => JSON.stringify(new Store(path).read().dashboards) === JSON.stringify(JSON.parse(before).dashboards);

// The tests change both synthetic dashboards, which are put back pass or fail.
async function isolationThenRestore(alice, bob) {
  const path = `${ROOT}data/store.json`, before = readFileSync(path);
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  note("snapshot", "OBSERVED", `store sha256 ${sha(before)}`);
  writeFileSync(`${ROOT}results/store-before-isolation.json`, before);
  try { return await isolation(alice, bob); } finally {
    writeFileSync(`${ROOT}results/store-after-isolation.json`, readFileSync(path));
    restoreDashboards(path, before);
    check("restore-file", dashboardsAre(path, before), `dashboards as before; store sha256 ${sha(readFileSync(path))}`);
    const original = new Store(path).list();
    for (const [who, t] of [["alice", alice], ["bob", bob]]) {
      const me = (await tool(t.access_token, "whoami")).value;
      const mine = original.filter((d) => d.ownerId === me?.userId);
      let same = mine.length === 1;
      for (const d of mine) same &&= JSON.stringify((await tool(t.access_token, "get_dashboard", { dashboardId: d.id })).value) === JSON.stringify(d.definition);
      check(`${who}-restored`, same, `${mine.map((d) => `${d.id} revision ${d.definition.revision}`).join(", ")} reads back as before the tests`);
    }
  }
}

// Order: Bob, stop, then (only when approved) Alice again and the cross-user tests, stop, then the extra consents.
async function flow() {
  for (const n of ["go-cross"]) rmSync(`${ROOT}.state/${n}`, { force: true }); // a stale approval must never count
  check("no-token", (await status(null)) === 401, "request without a token");
  check("junk-token", (await status("junk")) === 401, "request with a junk token");
  const bob = await authorize("Sign in as BOB (another private window) and APPROVE");
  check("code-exchange-bob", !bob.error, bob.error ?? "authorization code exchanged with PKCE");
  if (bob.error || !(await verifyUser("bob", bob))) return note("stopped", "NOT TESTED", "Bob did not pass");
  await onlyOwn("bob", bob);
  if (!(await waitForGo("go-cross"))) return note("stopped", "NOT TESTED", "no approval for the cross-user tests");
  const alice = await authorize("Sign in as ALICE and APPROVE");
  check("code-exchange-alice", !alice.error, alice.error ?? "authorization code exchanged with PKCE");
  if (alice.error || !(await verifyUser("alice", alice))) return note("stopped", "NOT TESTED", "Alice did not pass");
  if (!(await isolationThenRestore(alice, bob))) return note("stopped", "FAIL", "isolation tests stopped");
  if (!process.argv.includes("--extra")) return note("stopped", "NOT TESTED", "isolation finished; the extra checks need separate approval");
  const parts = alice.access_token.split(".");
  check("tampered", parts.length === 3 && (await status(`${parts[0]}.${Buffer.from('{"sub":"user_x"}').toString("base64url")}.${parts[2]}`)) === 401, "altered payload refused");
  const other = await authorize("ALICE again, approve (token for ANOTHER resource)", { resource: `${cfg.resource}-other` });
  if (other.error) note("wrong-audience", "NOT TESTED", `Clerk refused to issue it: ${other.error}`);
  else check("wrong-audience", (await status(other.access_token)) === 401, "token for another resource refused");
  const none = await authorize("ALICE again, approve (token with NO resource)", { resource: null });
  if (none.error) note("no-audience", "NOT TESTED", `Clerk refused to issue it: ${none.error}`);
  else check("no-audience", (await status(none.access_token)) === 401, "token without audience refused");
  const ro = await authorize("ALICE again, approve (READ only)", { scope: `${SCOPE_READ} user:org:read offline_access` });
  if (ro.error) note("scope", "NOT TESTED", ro.error);
  else check("scope", (await tool(ro.access_token, "create_dashboard", { definition: {} })).status === 403, "write tool with a read-only token answers 403 insufficient_scope");

  // Issuer: the same genuine token, checked by a verifier that expects a different issuer.
  const wrong = createVerifier({ secretKey: clerkSecretKey(), publishableKey: cfg.publishableKey, issuer: "https://other.clerk.accounts.dev", resource: cfg.resource });
  const w = await wrong(`Bearer ${alice.access_token}`);
  check("wrong-issuer", !w.ok && w.reason === "wrong issuer", w.ok ? "token ACCEPTED although a different issuer is expected" : `refused with reason: ${w.reason}`);

  writeFileSync(`${ROOT}.state/expiry.dpapi`, protect(JSON.stringify({ access: alice.access_token, savedAt: Date.now() })));
  note("expiry", "PENDING", "one access token saved (DPAPI); run expiry-check after more than 24 hours");
}

// Read-only, missing-scope and audience tests. Alice only. No request here may change the store.
async function permissions() {
  const path = `${ROOT}data/store.json`, before = readFileSync(path);
  const unchanged = () => readFileSync(path).equals(before);
  const mine = new Store(path).list();
  const claimsOf = (t) => JSON.parse(Buffer.from(t.split(".")[1] ?? "e30", "base64url").toString("utf8"));
  const bad = () => sampleDashboard("x", "must not be saved", "x");
  const granted = (t) => String(t.scope ?? claimsOf(t.access_token).scope ?? "");

  // Sends every read and write we have. `expect` gives the HTTP status each kind must get.
  const probe = async (who, access, d, expect) => {
    const target = { dashboardId: d.id, revision: d.definition.revision, definition: bad() };
    const rest = (p, method = "GET") => call(access, p, { method, ...(method === "GET" ? {} : { body: JSON.stringify(bad()) }) }).then(async (r) => ({ status: r.status, text: await r.text(), error: undefined, value: undefined }));
    /** @type {[string, "read" | "write" | "api", () => Promise<any>][]} */
    const attempts = [
      ["mcp-whoami", "read", () => tool(access, "whoami")],
      ["mcp-list", "read", () => tool(access, "list_dashboards")],
      ["mcp-get", "read", () => tool(access, "get_dashboard", { dashboardId: d.id })],
      ["mcp-create", "write", () => tool(access, "create_dashboard", { definition: bad() })],
      ["mcp-update", "write", () => tool(access, "update_dashboard", target)],
      ["api-list", "read", () => rest("/api/dashboards")],
      ["api-get", "read", () => rest(`/api/dashboards/${d.id}`)],
      ...["PUT", "PATCH", "POST", "DELETE"].map((m) => /** @type {[string, "api", () => Promise<any>]} */ ([`api-${m}`, "api", () => rest(`/api/dashboards/${d.id}`, m)])),
    ];
    for (const [name, kind, attempt] of attempts) {
      const r = await attempt();
      const want = expect[kind];
      const hasData = [d.id, d.definition.title, d.ownerId].some((x) => r.text.includes(x));
      const dataOk = want === 200 ? true : !hasData;
      check(`${who}-${name}`, r.status === want && dataOk && unchanged(), `HTTP ${r.status}, expected ${want}${r.error ? `, MCP error ${r.error.slice(0, 80)}` : ""}; ${hasData ? "response carries dashboard data" : "no dashboard data in the response"}; store ${unchanged() ? "unchanged" : "CHANGED"}`);
      if (!dataOk || !unchanged()) throw new Error(`SECURITY: ${who}-${name}`);
    }
  };

  let failures = 0, grantProblem = "";
  const tally = () => readFileSync(report, "utf8").split("| FAIL |").length - 1;
  const verdict = (name) => note(name, tally() > failures ? "FAIL" : "PASS", tally() > failures ? "see the failed rows above" : "all checks of this case passed");
  // Right after issuance, before any dashboard access: what did Clerk really put in the token?
  const inspect = (name, t, requested, resource) => {
    failures = tally();
    const c = claimsOf(t.access_token);
    const got = [...new Set(`${t.scope ?? ""} ${c.scope ?? ""} ${[c.scp].flat().join(" ")}`.split(" ").filter(Boolean))];
    const want = requested.split(" ");
    const extra = got.filter((x) => !want.includes(x)), missing = want.filter((x) => !got.includes(x));
    const aud = [c.aud].flat().filter(Boolean).join(" ") || "(none)";
    note(`${name}-issued`, "OBSERVED", `requested: ${requested}; granted: ${got.join(" ")}; audience: ${aud}`);
    const audienceOk = resource === cfg.resource ? aud === cfg.resource : !aud.split(" ").includes(cfg.resource);
    grantProblem = extra.length ? `Clerk granted additional scopes: ${extra.join(" ")}` : missing.length ? `Clerk did not grant: ${missing.join(" ")}` : !audienceOk ? `unsuitable audience: ${aud}` : "";
    if (grantProblem) note(name, "NOT TESTED", grantProblem);
    return !grantProblem;
  };
  const RO = `${SCOPE_READ} user:org:read offline_access`, NONE = "user:org:read offline_access";

  try {
    check("no-token", (await status(null)) === 401, "request without a token");

    const ro = await authorize("1 of 4: ALICE, approve (READ only)", { scope: RO });
    const sub = ro.error ? undefined : claimsOf(ro.access_token).sub;
    let d = mine.find((x) => x.ownerId === sub);
    if (ro.error) note("case-1-read-only", "NOT TESTED", `Clerk refused to issue it: ${ro.error}`);
    else if (inspect("case-1-read-only", ro, RO, cfg.resource) && d) {
      await probe("read-only", ro.access_token, d, { read: 200, write: 403, api: 405 });
      const extra = await tool(ro.access_token, "delete_dashboard", { dashboardId: d.id });
      check("read-only-no-delete-tool", extra.value === undefined && !!extra.error && unchanged(), `there is no delete tool: HTTP ${extra.status}, ${String(extra.error).slice(0, 80)}`);
      const other = createVerifier({ secretKey: clerkSecretKey(), publishableKey: cfg.publishableKey, issuer: cfg.issuer, resource: `${cfg.resource}-other` });
      const w = await other(`Bearer ${ro.access_token}`);
      check("audience-mismatch-verifier", !w.ok, w.ok === false ? `refused: ${w.reason}` : "ACCEPTED");
      verdict("case-1-read-only");
    }

    const rest = [
      ["case-2-missing-scope", "missing-scope", "2 of 4: ALICE, approve (NO dashboard permission)", NONE, cfg.resource, { read: 403, write: 403, api: 405 }],
      ["case-3-no-audience", "no-audience", "3 of 4: ALICE, approve (token with NO resource)", FULL, null, { read: 401, write: 401, api: 401 }],
      ["case-4-wrong-audience", "wrong-audience", "4 of 4: ALICE, approve (token for ANOTHER resource)", FULL, `${cfg.resource}-other`, { read: 401, write: 401, api: 401 }],
    ];
    for (const [name, who, label, scope, resource, expect] of /** @type {any[]} */ (rest)) {
      const t = await authorize(label, { scope, resource });
      if (t.error) { note(name, "NOT TESTED", `Clerk refused to issue it: ${t.error}`); continue; }
      if (!inspect(name, t, scope, resource)) continue;
      d ??= mine.find((x) => x.ownerId === claimsOf(t.access_token).sub);
      if (!d) { note(name, "NOT TESTED", "no test dashboard for this user"); continue; }
      await probe(who, t.access_token, d, expect);
      verdict(name);
    }
  } finally {
    check("store-unchanged", unchanged(), `store sha256 ${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
    if (!unchanged()) restoreDashboards(path, before);
  }
}

async function lifecycle() {
  const s = await authorize("Sign in as ALICE and APPROVE");
  if (s.error) return check("code-exchange", false, s.error);
  check("refresh-issued", !!s.refresh_token, "a refresh token was issued");
  const r1 = await refresh(s.refresh_token);
  check("refresh", !r1.error && (await status(r1.access_token)) === 200, r1.error ?? "refreshed access token accepted");
  check("rotation", !r1.error && r1.refresh_token !== s.refresh_token, "refresh token changed on use");
  console.log("waiting 75 s to pass the refresh grace period...");
  await new Promise((x) => setTimeout(x, 75000));
  const replay = await refresh(s.refresh_token);
  check("old-refresh-refused", !!replay.error, replay.error ? `refused: ${replay.error}` : "the OLD refresh token still works");
  const after = await refresh(r1.refresh_token);
  note("reuse-effect", "OBSERVED", after.error ? "after reuse the newer refresh token was revoked too" : "the newer refresh token still works after reuse");

  const t = await authorize("Sign in as ALICE and APPROVE again (revocation test)");
  if (t.error) return check("code-exchange-2", false, t.error);
  const code = await revoke(t.refresh_token);
  check("revoke-call", code === 200, `revocation endpoint answered ${code}`);
  const again = await refresh(t.refresh_token);
  check("revoked-refresh-refused", !!again.error, again.error ? "revoked refresh token refused" : "revoked refresh token STILL WORKS");
  note("access-after-revoke", "OBSERVED", `already-issued access token answers HTTP ${await status(t.access_token)} immediately after revocation`);

  const u = await authorize("Sign in as ALICE and APPROVE again (Nexus disconnect test)");
  if (u.error) return;
  await rl.question("Run `node src/admin.mjs list` to see Alice's userId, then `node src/admin.mjs disconnect <userId> <script client id>` in another window. Press Enter when done. ");
  check("nexus-disconnect", (await status(u.access_token)) === 403, "disconnect in Nexus refuses the very next call, whatever Clerk says");
  console.log("Reconnect afterwards: node src/admin.mjs reconnect <userId> <script client id>");
}

async function deletion() {
  const probe = createVerifier({ secretKey: clerkSecretKey(), publishableKey: cfg.publishableKey, issuer: cfg.issuer, resource: cfg.resource });
  const measure = async (id, t) => {
    const v = await probe(`Bearer ${t.access_token}`);
    note(`${id}-token-verifies`, "OBSERVED", v.ok ? "signature check still ACCEPTS the already-issued access token" : `refused: ${v.reason}`);
    note(`${id}-server`, "OBSERVED", `server answers HTTP ${await status(t.access_token)}`);
    note(`${id}-refresh`, "OBSERVED", (await refresh(t.refresh_token)).error ? "refresh refused" : "refresh STILL WORKS");
  };
  const b = await authorize("Sign in as BOB and APPROVE (user deletion test)");
  if (b.error) return check("code-exchange", false, b.error);
  await rl.question("In the Clerk dashboard DELETE the user Bob. Press Enter when done. ");
  await measure("after-user-deletion", b);
  const a = await authorize("Sign in as ALICE and APPROVE (application deletion test)");
  if (a.error) return check("code-exchange", false, a.error);
  await rl.question("In the Clerk dashboard DELETE the OAuth application nexus-poc-script. Press Enter when done. ");
  await measure("after-app-deletion", a);
  live.clear();
}

async function expiryCheck() {
  const file = `${ROOT}.state/expiry.dpapi`;
  if (!existsSync(file)) return note("expiry", "NOT TESTED", "no saved token");
  const { access, savedAt } = JSON.parse(unprotect(readFileSync(file, "utf8")));
  const hours = (Date.now() - savedAt) / 3600000;
  if (hours < 24.1) return note("expiry", "NOT TESTED", `only ${hours.toFixed(1)} hours old`);
  check("expired-token", (await status(access)) === 401, `access token issued ${hours.toFixed(1)} hours ago refused`);
  rmSync(file);
}

// After the Claude Code test: what does Nexus's own API show each user? Titles are fake data.
async function verifyData() {
  const list = async (t) => {
    const res = await call(t.access_token, "/api/dashboards");
    if (res.ok) return res.json();
    check("api-list", false, `the API answered HTTP ${res.status} (disconnected in Nexus? see src/admin.mjs)`);
    return [];
  };
  const alice = await authorize("Sign in as ALICE and APPROVE");
  if (alice.error) return check("code-exchange", false, alice.error);
  const bob = await authorize("Sign in as BOB (another private window) and APPROVE");
  if (bob.error) return check("code-exchange", false, bob.error);
  const a = await list(alice), b = await list(bob);
  for (const d of a) note("alice-sees", "OBSERVED", `${d.id} rev ${d.revision} "${String(d.title).slice(0, 60).replace(/[|\n]/g, " ")}"`);
  for (const d of b) note("bob-sees", "OBSERVED", `${d.id} rev ${d.revision} "${String(d.title).slice(0, 60).replace(/[|\n]/g, " ")}"`);
  check("no-overlap", !a.some((x) => b.some((y) => x.id === y.id)), "Alice and Bob see no dashboard in common");
  const hidden = await Promise.all(a.map(async (d) => (await call(bob.access_token, `/api/dashboards/${d.id}`)).status));
  check("bob-denied", a.length > 0 && hidden.every((s) => s === 404), "Bob gets 404 for each of Alice's dashboards");
}

const run = { verify: verifyData, permissions, flow, lifecycle, deletion, "expiry-check": expiryCheck }[process.argv[2]];
if (!run) { console.error("usage: node src/oauth-client.mjs flow | lifecycle | deletion | expiry-check | verify"); process.exit(2); }
writeFileSync(report, `# ${process.argv[2]} against ${cfg.issuer}\n\n| Test | Result | Detail |\n|---|---|---|\n`);
try { await run(); } finally {
  for (const t of [...live]) note("cleanup-revoke", "OBSERVED", `refresh token revocation answered ${await revoke(t)}`);
  rl.close();
  console.log(`report: ${report}`);
}
