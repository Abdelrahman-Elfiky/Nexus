// The public name (a tunnel or proxy) may reach only /mcp, /.well-known/* and /api/mobile/*. These tests send real HTTP with a chosen Host header.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { start } from "./helpers.mjs";

const PORT = 19190, PUBLIC = "https://nexus-test.trycloudflare.com", HOST = "nexus-test.trycloudflare.com";
let s;
// limits are tested separately below
before(async () => { s = await start(PORT, { publicOrigin: PUBLIC, mobileClientIds: ["c"], publicLimits: { perCaller: 1e9, failuresPerCaller: 1e9, global: 1e9 } }); });
after(async () => { await s.close(); });

/** node's fetch refuses to set Host, so this speaks http directly. `path` is sent byte for byte (no normalization on our side). */
const raw = (path, { host = HOST, method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ agent: false, host: "127.0.0.1", port: PORT, path, method, headers: { host, ...headers } }, (res) => { let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, text: t, headers: res.headers })); });
  r.on("error", reject); r.end(body);
});

test("the three public families are reachable by name: discovery answers, MCP and the phone API answer 401 without a token", async () => {
  assert.equal((await raw("/.well-known/oauth-protected-resource/mcp")).status, 200);
  assert.equal((await raw("/.well-known/oauth-protected-resource")).status, 200);
  assert.equal((await raw("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await raw("/api/mobile/v1/me")).status, 401);
});

test("the protected-resource document names the public https resource and nothing local", async () => {
  const d = JSON.parse((await raw("/.well-known/oauth-protected-resource/mcp")).text);
  assert.equal(d.resource, `${PUBLIC}/mcp`);
  assert.ok(!JSON.stringify(d).includes("localhost"));
});

const ELSEWHERE = ["/index.html", "/app", "/consent", "/api/consent", "/api/session", "/api/destinations", "/api/dashboards", "/api/me", "/admin", "/health", "/data/store.json", "/src/app.mjs", "/config.json", "/secrets/clerk-secret.dpapi", "/.env", "/.git/config", "/api", "/api/mobilex", "/api/mobile", "/mcpx", "/mcp/", "/mcp/extra", "/well-known/x", "/.wellknown/x"];

test("every other route answers 404 through the public name", async () => {
  for (const p of ELSEWHERE) assert.equal((await raw(p)).status, 404, p);
});

test("methods do not widen the allowlist: other routes stay 404 for every method", async () => {
  for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) for (const p of ["/api/consent", "/consent", "/"]) assert.equal((await raw(p, { method: m })).status, 404, `${m} ${p}`);
});

test("query strings and fragments do not turn another route into an allowed one, nor the reverse", async () => {
  assert.equal((await raw("/consent?next=/mcp")).status, 404);
  assert.equal((await raw("/consent?/api/mobile/x")).status, 404);
  assert.equal((await raw("/api/consent?x=/.well-known/a")).status, 404);
  assert.equal((await raw("/mcp?x=1", { method: "POST", body: "{}" })).status, 401);
});

test("encoded and dot-segment paths cannot reach a route outside the three families", async () => {
  const sneaky = ["/api/mobile/../consent", "/api/mobile/%2e%2e/consent", "/api/mobile/%2E%2E/api/consent", "/.well-known/../api/consent", "/.well-known/%2e%2e/consent", "/mcp/../consent", "/%2e/consent", "/%61pi/consent", "/api%2fconsent", "/api/mobile%2f..%2fconsent", "/api/mobile/..%2fconsent", "//api/mobile/x", "/api//mobile/x", "/api/mobile/x/../../consent", "/api/mobile/\\..\\consent", "/%2561pi/consent", "/consent%00/api/mobile/x", "/consent;/api/mobile/x", "/consent#/mcp"];
  for (const p of sneaky) { const r = await raw(p); assert.ok([400, 401, 404].includes(r.status), `${p} -> ${r.status}`); assert.notEqual(r.status, 200, p); assert.ok(!/consent|dashboards/i.test(r.text) || r.status === 404, p); }
});

test("a different Host cannot borrow the public allowlist, and the public Host cannot borrow the local one", async () => {
  for (const h of ["evil.example.com", `${HOST}.evil.com`, `evil.${HOST}`, HOST.toUpperCase(), `${HOST}:443`, `${HOST}:8787`, "localhost", "localhost:", "localhost:99999x", "evil.localhost:1", "localhost.evil.com:1"]) assert.equal((await raw("/api/mobile/v1/me", { host: h })).status, 421, `Host ${h}`);
  // the local names still work locally (that is the machine's own user, on any port), and are not the public name
  assert.equal((await raw("/.well-known/oauth-protected-resource", { host: `localhost:${PORT}` })).status, 200);
});

test("forwarding headers cannot change which Host the server believes", async () => {
  for (const h of [{ "x-forwarded-host": "localhost:19190" }, { forwarded: "host=localhost:19190" }, { "x-original-host": "localhost:19190" }, { "x-host": "localhost:19190" }]) assert.equal((await raw("/consent", { headers: h })).status, 404, JSON.stringify(h));
});

test("an Origin header cannot open the public name to browsers: MCP refuses any Origin, other routes stay 404", async () => {
  for (const o of [PUBLIC, `http://${HOST}`, "http://localhost:19190", "null", "https://evil.example.com"]) {
    assert.equal((await raw("/mcp", { method: "POST", headers: { origin: o }, body: "{}" })).status, 403, o);
    assert.equal((await raw("/consent", { headers: { origin: o } })).status, 404, o);
    assert.equal((await raw("/api/mobile/v1/me", { headers: { origin: o } })).status, 403, o); // the phone API refuses browsers too
  }
});

test("with no public origin configured nothing changes: the public name is simply a refused Host", async () => {
  const local = await start(19191);
  try {
    const r = await new Promise((resolve) => http.request({ agent: false, host: "127.0.0.1", port: 19191, path: "/mcp", method: "POST", headers: { host: HOST } }, (res) => resolve(res.statusCode)).end("{}"));
    assert.equal(r, 421);
  } finally { await local.close(); }
});

// ---- rate and size limits under the public name ----
import { createPublicGuard } from "../src/public-guard.mjs";

const rawLimited = (port, path, { host = HOST, method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ agent: false, host: "127.0.0.1", port, path, method, headers: { host, ...headers } }, (res) => { let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: t })); });
  r.on("error", reject); r.end(body);
});

test("normal use under the DEFAULT limits is never throttled (a burst of 60 discovery calls, then MCP challenges)", async () => {
  const t = await start(19194, { publicOrigin: PUBLIC });
  try {
    for (let i = 0; i < 60; i++) assert.equal((await rawLimited(19194, "/.well-known/oauth-protected-resource/mcp")).status, 200);
    for (let i = 0; i < 10; i++) assert.equal((await rawLimited(19194, "/mcp", { method: "POST", body: "{}" })).status, 401);
  } finally { await t.close(); }
});

test("a caller over its request limit gets 429 with Retry-After; other callers and local requests are unaffected", async () => {
  const t = await start(19192, { publicOrigin: PUBLIC, publicLimits: { perCaller: 5, failuresPerCaller: 100, global: 1000 } });
  try {
    const h = { "cf-connecting-ip": "203.0.113.7" };
    for (let i = 0; i < 5; i++) assert.equal((await rawLimited(19192, "/.well-known/oauth-protected-resource", { headers: h })).status, 200);
    const over = await rawLimited(19192, "/.well-known/oauth-protected-resource", { headers: h });
    assert.equal(over.status, 429); assert.ok(Number(over.headers["retry-after"]) >= 1 && Number(over.headers["retry-after"]) <= 60);
    assert.equal((await rawLimited(19192, "/.well-known/oauth-protected-resource", { headers: { "cf-connecting-ip": "203.0.113.8" } })).status, 200);
    for (let i = 0; i < 20; i++) assert.equal((await rawLimited(19192, "/.well-known/oauth-protected-resource", { host: "localhost:19192" })).status, 200); // local: never counted
  } finally { await t.close(); }
});

test("repeated refusals (bad tokens, guessed paths) are cut off early, and a good request is throttled too until the window rolls", async () => {
  const t = await start(19192, { publicOrigin: PUBLIC, publicLimits: { perCaller: 1000, failuresPerCaller: 3, global: 1000 } });
  try {
    const h = { "cf-connecting-ip": "203.0.113.9" };
    for (let i = 0; i < 3; i++) assert.equal((await rawLimited(19192, "/mcp", { method: "POST", headers: { ...h, authorization: "Bearer bad" }, body: "{}" })).status, 401);
    assert.equal((await rawLimited(19192, "/mcp", { method: "POST", headers: { ...h, authorization: "Bearer bad" }, body: "{}" })).status, 429);
    assert.equal((await rawLimited(19192, "/consent", { headers: h })).status, 429);
  } finally { await t.close(); }
});

test("a global ceiling holds across many callers", async () => {
  const t = await start(19192, { publicOrigin: PUBLIC, publicLimits: { perCaller: 1000, failuresPerCaller: 1000, global: 6 } });
  try {
    let limited = 0;
    for (let i = 0; i < 10; i++) if ((await rawLimited(19192, "/.well-known/oauth-protected-resource", { headers: { "cf-connecting-ip": `198.51.100.${i}` } })).status === 429) limited++;
    assert.equal(limited, 4);
  } finally { await t.close(); }
});

test("declared body size is bounded under the public name: 413 over 128 KiB, a larger bound only for the dataset upload route", async () => {
  const big = { "content-length": String(200 * 1024) };
  { const r = (await raw("/mcp", { method: "POST", headers: big })).status; assert.ok(r === 413 || r === 400, "size case " + "\"/mcp\", { method: \"POST\", headers: big }" + " -> " + r); }
  { const r = (await raw("/api/mobile/v1/me", { method: "POST", headers: big })).status; assert.ok(r === 413 || r === 400, "size case " + "\"/api/mobile/v1/me\", { method: \"POST\", headers: bi" + " -> " + r); }
  assert.notEqual((await raw("/api/mobile/v1/datasets", { method: "POST", headers: { "content-length": String(200 * 1024) }, body: "x".repeat(200 * 1024) })).status, 413);
  { const r = (await raw("/api/mobile/v1/datasets", { method: "POST", headers: { "content-length": String(3 * 1024 * 1024) } })).status; assert.ok(r === 413 || r === 400, "size case " + "\"/api/mobile/v1/datasets\", { method: \"POST\", heade" + " -> " + r); }
  { const r = (await raw("/mcp", { method: "POST", headers: { "content-length": "-1" } })).status; assert.ok(r === 413 || r === 400, "size case " + "\"/mcp\", { method: \"POST\", headers: { \"content-leng" + " -> " + r); }
  { const r = (await raw("/mcp", { method: "POST", headers: { "content-length": "abc" } })).status; assert.ok(r === 413 || r === 400, "size case " + "\"/mcp\", { method: \"POST\", headers: { \"content-leng" + " -> " + r); }
});

test("the guard's window rolls: counts reset after a minute (fake clock)", () => {
  let t = 0; const g = createPublicGuard({ perCaller: 2 }, () => t);
  const req = { headers: {}, socket: { remoteAddress: "198.51.100.1" } };
  assert.ok(g.admit(req, "/mcp").ok); assert.ok(g.admit(req, "/mcp").ok);
  const no = g.admit(req, "/mcp"); assert.equal(no.status, 429); assert.equal(no.retryAfter, 60);
  t = 59_000; assert.equal(g.admit(req, "/mcp").retryAfter, 1);
  t = 60_000; assert.ok(g.admit(req, "/mcp").ok);
});

test("a forged cf-connecting-ip that is not an address is ignored (the socket address is used)", () => {
  const g = createPublicGuard({ perCaller: 1 });
  const mk = (h) => ({ headers: { "cf-connecting-ip": h }, socket: { remoteAddress: "127.0.0.1" } });
  assert.ok(g.admit(mk("<script>"), "/mcp").ok); assert.equal(g.admit(mk("also bad!"), "/mcp").status, 429); // both fall back to the same socket key
});

test("the connect page and the icon are the only extra public pages: static, GET only, no data, no cookies, a strict policy", async () => {
  const page = await raw("/connect");
  assert.equal(page.status, 200); assert.match(page.headers["content-type"], /text\/html/);
  assert.ok(page.text.includes("Add Nexus to Claude") && page.text.includes(encodeURIComponent(`${PUBLIC}/mcp`)), "the install link carries the public connector address");
  assert.ok(page.text.includes("approve"), "says approval happens on the phone");
  assert.ok(/different e-mail addresses/.test(page.text) && /cannot approve, publish/.test(page.text), "explains separate accounts and Claude's limits");
  assert.ok(!/<script/i.test(page.text), "no script");
  assert.ok(!page.headers["set-cookie"]); assert.match(page.headers["content-security-policy"], /default-src 'none'/);
  const icon = await raw("/brand/nexus-icon.svg");
  assert.equal(icon.status, 200); assert.equal(icon.headers["content-type"], "image/svg+xml"); assert.ok(icon.text.startsWith("<svg"));
  for (const p of ["/connect", "/brand/nexus-icon.svg"]) assert.equal((await raw(p, { method: "POST", body: "{}" })).status, 404, `POST ${p}`);
  for (const p of ["/connect/", "/brand/", "/brand/other.svg"]) assert.equal((await raw(p)).status, 404, p);
});

test("/privacy does not exist through the public name while the policy has unresolved owner fields, and is GET-only", async () => {
  const { privacyPage } = await import("../src/legal-pages.mjs");
  const r = await raw("/privacy");
  if (privacyPage() === null) assert.equal(r.status, 404); else { assert.equal(r.status, 200); assert.match(r.headers["content-security-policy"], /default-src 'none'/); }
  assert.equal((await raw("/privacy", { method: "POST", body: "{}" })).status, 404);
});

test("the bare public address shows the connect page and serves the favicon and the 512px icon; nothing else near them exists", async () => {
  const root = await raw("/");
  assert.equal(root.status, 200); assert.ok(root.text.includes("Add Nexus to Claude") && root.text.includes("/favicon.ico"));
  const ico = await new Promise((resolve, reject) => { const r = http.request({ agent: false, host: "127.0.0.1", port: PORT, path: "/favicon.ico", headers: { host: HOST } }, (res) => { const b = []; res.on("data", (d) => b.push(d)); res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], bytes: Buffer.concat(b) })); }); r.on("error", reject); r.end(); });
  assert.equal(ico.status, 200); assert.equal(ico.type, "image/x-icon"); assert.deepEqual([...ico.bytes.subarray(0, 4)], [0, 0, 1, 0]);
  const png = await new Promise((resolve, reject) => { const r = http.request({ agent: false, host: "127.0.0.1", port: PORT, path: "/brand/nexus-icon-512.png", headers: { host: HOST } }, (res) => { const b = []; res.on("data", (d) => b.push(d)); res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], bytes: Buffer.concat(b) })); }); r.on("error", reject); r.end(); });
  assert.equal(png.status, 200); assert.equal(png.type, "image/png"); assert.equal(png.bytes.subarray(1, 4).toString(), "PNG");
  assert.equal((await raw("//")).status, 400, "a malformed request target is a 400, not a 500");
  for (const p of ["/favicon.png", "/brand/nexus-icon-512.png/x", "/listing-assets/favicon.ico"]) assert.equal((await raw(p)).status, 404, p);
  assert.equal((await raw("/favicon.ico", { method: "POST", body: "x" })).status, 404);
});
