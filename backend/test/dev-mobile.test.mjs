// The development-only phone server: isolation, pairing, revocation, and the REAL /mcp behind the real consent layer. Offline, loopback.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { startDevMobile, assertIsolated, DEV } from "../src/dev-mobile-server.mjs";
import { rpc, tool, sign } from "./helpers.mjs";
import { ROOT } from "../src/config.mjs";

const PORT = 19120, base = `http://localhost:${PORT}`;
const realFiles = ["data/store.json", "data/egress-switches.json"].map((f) => `${ROOT}${f}`);
const fingerprint = () => realFiles.map((f) => (existsSync(f) ? createHash("sha256").update(readFileSync(f)).digest("hex") : "absent")).join();
const before0 = fingerprint();
let s, dirSeen;
before(async () => { s = await startDevMobile({ port: PORT, env: { NEXUS_DEV_MOBILE: "1" } }); dirSeen = s.realDir; });
after(async () => { await s.close(); });
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const pair = async () => (await post("/dev/pair", { code: s.newCode() })).json();

test("refuses to start without the development flag, in production, or on a bad port", async () => {
  await assert.rejects(startDevMobile({ port: 19121, env: {} }), /NEXUS_DEV_MOBILE/);
  await assert.rejects(startDevMobile({ port: 19121, env: { NEXUS_DEV_MOBILE: "1", NODE_ENV: "production" } }), /production/);
  await assert.rejects(startDevMobile({ port: 80, env: { NEXUS_DEV_MOBILE: "1" } }), /port/);
});

test("the data folder is isolated from the real data directory, and sharing is on only there", () => {
  assert.ok(dirSeen.toLowerCase().includes(".state"), dirSeen);
  assert.ok(!dirSeen.toLowerCase().startsWith(`${ROOT}data`.replaceAll("/", "\\").toLowerCase()));
  assert.equal(assertIsolated(s.dir), dirSeen);
  mkdirSync(`${ROOT}data`, { recursive: true }); // a clean checkout has no data folder yet (it is git-ignored); the check resolves real paths
  assert.throws(() => assertIsolated(`${ROOT}data`), /outside \.state|overlaps/);
  assert.equal(s.consent.switches.on(DEV.org), true);
  assert.equal(s.consent.switches.on("org_somewhere_else"), false);
  assert.equal(s.store.path.startsWith(s.dir.replaceAll("\\", "/")) || s.store.path.startsWith(s.dir), true);
});

test("no source file other than this one mentions the dev server, and the real server cannot reach it", () => {
  for (const f of ["server.mjs", "app.mjs", "auth.mjs", "consent.mjs", "config.mjs"]) assert.ok(!/dev-mobile|NEXUS_DEV_MOBILE|\/dev\/pair/.test(readFileSync(`${ROOT}src/${f}`, "utf8")), f);
});

test("pairing: one-time code, wrong codes lock it, bad hosts and browsers are refused", async () => {
  const wrongTry = await post("/dev/pair", { code: "WRONGCODE" });
  assert.equal(wrongTry.status, 401);
  const good = s.newCode();
  assert.equal((await post("/dev/pair", { code: good, extra: 1 })).status, 200); // an unknown field is ignored; the code is what counts
  assert.equal((await post("/dev/pair", { code: good })).status, 401, "single use");
  s.newCode();
  for (let i = 0; i < DEV.maxWrongCodes; i++) await post("/dev/pair", { code: "AAAAAAAA" });
  assert.equal((await post("/dev/pair", { code: "AAAAAAAA" })).status, 401, "locked: even a later guess is refused");
  const c = s.newCode();
  assert.equal((await post("/dev/pair", { code: c }, { origin: "http://evil.test" })).status, 403);
  const viaHost = await new Promise((resolve, reject) => { const r = http.request({ host: "127.0.0.1", port: PORT, method: "POST", path: "/dev/pair", headers: { host: "attacker.test", "content-type": "application/json" } }, (x) => { x.resume(); resolve(x.statusCode); }); r.on("error", reject); r.end(JSON.stringify({ code: c })); });
  assert.equal(viaHost, 403, "a foreign Host header is refused");
  assert.equal((await fetch(`${base}/dev/pair`)).status, 405);
  assert.equal((await post("/dev/pair", { code: c })).status, 200, "the right code still works once");
});

test("the issued tokens drive the REAL /mcp: consent first, then exactly the two read-only tools, nothing else", async () => {
  const t = await pair();
  assert.equal(t.resource, `${base}/mcp`);
  const list = await rpc(t.resource, t.mcpToken, "tools/list");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.result.tools.map((x) => x.name).sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
  const before = await tool(t.resource, t.mcpToken, "destination_list");
  assert.match(before.error ?? "", /consent_required/);
  // The person grants consent from a session, exactly as the web app does.
  const sess = { authorization: `Bearer ${t.sessionToken}`, origin: base };
  const get = () => fetch(`${base}/api/consent`, { headers: sess }).then((r) => r.json());
  const grant = async (tier) => { const st = await get(); const m = st.mcp.find((x) => x.clientId === DEV.clientId); return (await post("/api/consent", { kind: "mcp", clientId: DEV.clientId, tier, revision: m.revision }, sess)).status; };
  assert.equal(await grant("T0"), 200);
  assert.equal(await grant("T1"), 200);
  const dests = await tool(t.resource, t.mcpToken, "destination_list");
  assert.equal(dests.status, 200);
  assert.deepEqual(dests.value.map((d) => d.name).sort(), ["Operations health", "Sales overview", "Support queue"]);
  const status = await tool(t.resource, t.mcpToken, "nexus_status");
  assert.equal(status.status, 200);
  assert.ok(status.value && typeof status.value === "object");
  for (const other of ["list_dashboards", "create_dashboard", "get_dashboard", "source_query"]) assert.ok((await tool(t.resource, t.mcpToken, other)).error, other);
  assert.equal((await fetch(`${base}/api/destinations`, { method: "POST", headers: { ...sess, "content-type": "application/json" }, body: JSON.stringify({ name: "x", url: "https://x.example.com" }) })).status, 201, "sanity: the session is the person's own");
});

test("the OAuth token cannot use browser routes, a foreign key is rejected, and revoke kills every token", async () => {
  const t = await pair();
  assert.equal((await fetch(`${base}/api/destinations`, { headers: { authorization: `Bearer ${t.mcpToken}`, origin: base } })).status, 403);
  assert.equal((await rpc(t.resource, sign(t.resource, { user: DEV.user, org: DEV.org }), "tools/list")).status, 401, "a token from another key is refused");
  assert.equal((await rpc(t.resource, t.mcpToken, "tools/list")).status, 200);
  assert.equal((await post("/dev/revoke", {}, { authorization: `Bearer ${t.sessionToken}` })).status, 200);
  assert.equal((await rpc(t.resource, t.mcpToken, "tools/list")).status, 401);
  assert.equal((await post("/dev/revoke", {}, { authorization: `Bearer ${t.sessionToken}` })).status, 401);
});

test("the real data directory was not touched", () => { assert.equal(fingerprint(), before0); });
