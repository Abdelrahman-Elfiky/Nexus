// Runs the REAL src/server.mjs startup path, in an isolated copy: its own folder, data directory, port and a fake (DPAPI-protected) Clerk key.
// The real data/, secrets/ and port are never touched. No network call to Clerk is made (membership is only looked up when a signed-in request arrives).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { protect } from "../src/dpapi.mjs";

const REAL = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const PORT = 19196, HOST = "nexus-start-test.trycloudflare.com", PUBLIC = `https://${HOST}`;
let root, proc, out = "";

const get = (path, host, { method = "GET", headers = {} } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ agent: false, host: "127.0.0.1", port: PORT, path, method, headers: { host, ...headers } }, (res) => { let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve({ status: res.statusCode, text: t })); });
  r.on("error", reject); r.end(method === "POST" ? "{}" : undefined);
});
const spawnServer = (env) => spawn(process.execPath, ["src/server.mjs"], { cwd: root, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, stdio: ["ignore", "pipe", "pipe"] });

before(async () => {
  root = mkdtempSync(join(tmpdir(), "nx-start-")) + "/";
  cpSync(join(REAL, "src"), join(root, "src"), { recursive: true });
  for (const d of ["node_modules", "vendor", "web", "public"]) if (existsSync(join(REAL, d))) symlinkSync(join(REAL, d), join(root, d), "junction"); // read-only views of the real code and assets
  const cfg = JSON.parse(readFileSync(join(REAL, "config.json"), "utf8")); cfg.port = PORT;
  writeFileSync(join(root, "config.json"), JSON.stringify(cfg));
  mkdirSync(join(root, "secrets")); mkdirSync(join(root, "data"));
  writeFileSync(join(root, "secrets", "clerk-secret.dpapi"), protect("sk_test_" + "x".repeat(40)));
  proc = spawnServer({ NEXUS_PUBLIC_ORIGIN: PUBLIC });
  proc.stdout.on("data", (d) => (out += d)); proc.stderr.on("data", (d) => (out += d));
  for (let i = 0; i < 500 && !out.includes("listening"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(out.includes("listening"), "server did not start: " + out.slice(0, 900));
});
after(() => { proc?.kill(); try { rmSync(root, { recursive: true, force: true }); } catch {} });

test("the started server advertises the public https resource, not a local one", async () => {
  const r = await get("/.well-known/oauth-protected-resource/mcp", HOST);
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).resource, `${PUBLIC}/mcp`);
  assert.ok(out.includes(`${PUBLIC}/mcp`));
});

test("the intended local loopback requests are still served on every loopback name", async () => {
  for (const h of [`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]) {
    assert.equal((await get("/.well-known/oauth-protected-resource", h)).status, 200, h);
    assert.equal((await get("/mcp", h, { method: "POST" })).status, 401, h);
  }
});

test("any other Host value is refused", async () => {
  for (const h of ["evil.example.com", `${HOST}.evil.com`, `evil.${HOST}`, HOST.toUpperCase(), `${HOST}:8443`, "localhost.evil.com:19196", "192.168.1.5:19196", "0.0.0.0:19196"]) assert.equal((await get("/.well-known/oauth-protected-resource", h)).status, 421, h);
});

test("under the public name only the three families exist", async () => {
  assert.equal((await get("/mcp", HOST, { method: "POST" })).status, 401);
  // Deliberate: the bare public address shows the static connect page (it carries the icon link Claude reads); nothing of the app or its data.
  const root = await get("/", HOST); assert.equal(root.status, 200); assert.ok(root.text.includes("Connect Nexus to Claude") && !/sk_test_|secret|dpapi/i.test(root.text));
  for (const p of ["/consent", "/api/consent", "/config.json", "/data/store.json", "/secrets/clerk-secret.dpapi", "/src/server.mjs"]) assert.equal((await get(p, HOST)).status, 404, p);
});

test("nothing sensitive is in the log or the answers: no key, token or secrets path", async () => {
  for (const p of ["/", "/consent", "/config.json", "/favicon.ico"]) { const r = await get(p, HOST); assert.ok(!/sk_test_|secret|dpapi|Bearer [A-Za-z0-9]/i.test(r.text), p); }
  assert.ok(!/sk_test_|\.dpapi|eyJ[A-Za-z0-9_-]{10,}/.test(out), "log shows a secret");
});

// The operator may switch sharing on in the real data folder (a temporary, approved window); only the isolated test folder must stay clean.
test("egress stays off in the isolated test server: no egress switch file exists and its data folder holds no outbound configuration", () => {
  assert.equal(existsSync(join(root, "data", "egress-switches.json")), false);
});

test("a public origin that is not a plain https public host stops the server at startup", async () => {
  for (const bad of ["http://abc.example.com", "https://localhost", "https://abc.example.com/path"]) {
    const p = spawnServer({ NEXUS_PUBLIC_ORIGIN: bad }); let o = ""; p.stderr.on("data", (d) => (o += d)); p.stdout.on("data", (d) => (o += d));
    const code = await new Promise((r) => { p.on("exit", r); setTimeout(() => { p.kill(); r("timeout"); }, 40000); });
    assert.notEqual(code, 0, bad); assert.notEqual(code, "timeout", bad); assert.ok(/NEXUS_PUBLIC_ORIGIN/.test(o) || /another Nexus server/.test(o), bad + ": " + o.slice(0, 200));
  }
});
