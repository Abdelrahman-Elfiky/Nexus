// OFFLINE tests for scripts/test-launcher.mjs. Nothing here starts the real launcher, reads a secret, contacts Clerk or any AI service:
// refusals run in child processes with a hand-made environment (they stop before any file is read); launching uses throw-away folders
// inside .state-test-launcher and fake local verifiers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, rmdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ISSUER, KEY, PK, sign, approvePending } from "./helpers.mjs";
import { createSessionVerifier, createVerifier } from "../src/auth.mjs";
import { ROOT } from "../src/config.mjs";
import { GRAMMAR, LABEL, STATE_DIR, assertIsolatedDir, createTestProvider, launch, matchDestination, startupRefusals } from "../scripts/test-launcher.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/test-launcher.mjs", import.meta.url));
const PORT = 18918, OTHER = 18919;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OK_ENV = { NEXUS_TEST_LAUNCHER: "1" };
const sub = () => join(STATE_DIR, `test-${Math.random().toString(36).slice(2)}`);

// ---- a fingerprint of everything the launcher must never touch ----
const fingerprint = () => {
  const out = {};
  const walk = (p) => { if (!existsSync(p)) { out[p] = null; return; } const st = statSync(p); if (st.isDirectory()) { for (const n of readdirSync(p)) walk(join(p, n)); } else out[p] = `${st.size}:${st.mtimeMs}`; };
  for (const p of ["data", "config.json", "secrets"]) walk(join(ROOT, p));
  return JSON.stringify(out);
};
let baseline; const made = [];
before(() => { baseline = fingerprint(); });
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
  try { rmdirSync(STATE_DIR); } catch { /* not empty or absent */ }
  assert.equal(fingerprint(), baseline, "data/, config.json and secrets/ are exactly as they were");
});

const verifiers = (port) => {
  const resource = `http://localhost:${port}/mcp`;
  return { resource, verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    verifySession: createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin: new URL(resource).origin, jwtKey: KEY.publicKey }) };
};
const start = async (extra = {}) => {
  const dir = sub(); made.push(dir);
  const v = verifiers(extra.port ?? PORT); const exits = [];
  const run = await launch({ cfg: { publishableKey: PK, issuer: ISSUER }, ...v, isMember: async (u, o) => `${u}|${o}` === "user_alice|org_a" && "orgmem_synthetic_alice", avoidPort: OTHER, port: PORT, dir, env: OK_ENV, onExit: (r) => exits.push(r), ...extra });
  return { run, dir, exits, v };
};
const sessionToken = (origin) => sign(`${origin}/mcp`, { user: "user_alice", header: { typ: "JWT", cat: "cl_B7d4PD111AAA" }, claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: "org_a" } } });

test("startup refusals: production, missing flag, arguments and AI credential variables (names only, never values)", () => {
  assert.deepEqual(startupRefusals({ env: OK_ENV }), []);
  assert.match(startupRefusals({ env: { ...OK_ENV, NODE_ENV: "Production" } }).join(), /production/);
  assert.match(startupRefusals({ env: {} }).join(), /NEXUS_TEST_LAUNCHER=1/);
  assert.match(startupRefusals({ env: { NEXUS_TEST_LAUNCHER: "true" } }).join(), /NEXUS_TEST_LAUNCHER=1/);
  assert.match(startupRefusals({ env: OK_ENV, argv: ["--store", "data"] }).join(), /no command-line arguments/);
  const names = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "claude_code_oauth_token", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "AWS_BEARER_TOKEN_BEDROCK", "CLAUDE_CODE_USE_BEDROCK", "MISTRAL_API_KEY", "OPENROUTER_API_KEY"];
  for (const n of names) {
    const r = startupRefusals({ env: { ...OK_ENV, [n]: "sk-VALUE-SHOULD-NEVER-APPEAR" } }).join("\n");
    assert.ok(r.includes(n), `${n} is refused by name`);
    assert.ok(!r.includes("VALUE-SHOULD-NEVER-APPEAR"), "the value is never reported");
  }
  assert.deepEqual(startupRefusals({ env: { ...OK_ENV, ANTHROPIC_API_KEY: "" } }), [], "an empty variable is not a credential");
});

test("the real entry point refuses before reading any file, binding any port or creating any data", () => {
  const base = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "" };
  const cases = [["no flag", {}, [], /NEXUS_TEST_LAUNCHER=1/], ["production", { ...OK_ENV, NODE_ENV: "production" }, [], /production/],
    ["API key", { ...OK_ENV, ANTHROPIC_API_KEY: "sk-ant-SECRETVALUE123" }, [], /ANTHROPIC_API_KEY/], ["argument", OK_ENV, ["--store", "x"], /no command-line arguments/]];
  for (const [name, env, args, re] of cases) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...base, ...env }, encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 2, name); assert.match(r.stderr, re, name);
    assert.ok(!(r.stdout + r.stderr).includes("SECRETVALUE123"), "the credential value never appears");
    assert.equal(r.stdout, "", "nothing was started or announced");
  }
  assert.ok(!existsSync(join(STATE_DIR, "store.json")), "no store was created by a refusal");
});

test("separate store is enforced: only the launcher's own folder, never data/, no port of the normal server", async () => {
  assertIsolatedDir(sub());
  for (const bad of [join(ROOT, "data"), join(ROOT, "data", "x"), ROOT, join(STATE_DIR, "..", "data"), join(STATE_DIR, "..", "elsewhere"), "C:\\Windows\\Temp\\x"]) assert.throws(() => assertIsolatedDir(bad), /own \.state-test-launcher|never uses/, bad);
  const common = { cfg: { publishableKey: PK, issuer: ISSUER }, ...verifiers(PORT), isMember: async () => false, avoidPort: OTHER, port: PORT, env: OK_ENV };
  await assert.rejects(launch({ ...common, dir: join(ROOT, "data") }), /never uses|own/);
  await assert.rejects(launch({ ...common, dir: sub(), port: OTHER }), /own port/);
  await assert.rejects(launch({ ...common, dir: sub(), env: { ...OK_ENV, NODE_ENV: "production" } }), /production/);
  await assert.rejects(launch({ ...common, dir: sub(), env: { ...OK_ENV, OPENAI_API_KEY: "x" } }), /OPENAI_API_KEY/);
  const src = readFileSync(SCRIPT, "utf8");
  assert.ok(!/\b(readFileSync|writeFileSync|copyFile|cpSync|renameSync|appendFileSync)\b/.test(src), "the launcher itself reads, copies and writes no files");
  assert.ok(!/storeDir|--store|shareStore|NEXUS_STORE/i.test(src), "there is no shared-store option");
});

test("no network access and no AI client: the launcher imports only the local server, node:http for its own listener and path helpers", () => {
  const src = readFileSync(SCRIPT, "utf8");
  const specs = [...src.matchAll(/(?:from\s+|import\()\s*"([^"]+)"/g)].map((m) => m[1]);
  const allowed = new Set(["node:http", "node:path", "node:url", "../src/app.mjs", "../src/sessions.mjs", "../src/store.mjs", "../src/config.mjs", "../src/auth.mjs", "../src/secret.mjs", "../src/consent.mjs", "../src/instance-lock.mjs"]);
  assert.deepEqual(specs.filter((x) => !allowed.has(x)), [], "no other import");
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|http\.(request|get)\b|node:(net|dns|https|tls|http2|dgram|child_process|worker_threads)/.test(src), "no outbound network primitive");
  assert.ok(!specs.some((x) => /anthropic|openai|ai-sdk|@google|langchain/i.test(x)), "no AI SDK");
  assert.match(src, /server\.listen\(port, HOST/); assert.match(src, /HOST = "127\.0\.0\.1"/);
});

// ---- the provider ----
async function drive(text, tools, results) {
  const calls = []; let out = "";
  const it = createTestProvider().send({ messages: [{ role: "user", text }], tools: tools.map((name) => ({ name })), signal: new AbortController().signal });
  let step = await it.next();
  while (!step.done) {
    const ev = step.value;
    if (ev.type === "text_delta") { out += ev.text; step = await it.next(); }
    else if (ev.type === "tool_call") { calls.push(ev); step = await it.next(results[ev.name] ?? { ok: false, error: "no_result" }); }
    else step = await it.next();
  }
  return { calls, out };
}
const ALL = ["destination_list", "destination_open", "nexus_status"];
const D = (id, name, aliases = []) => ({ id, name, aliases });

test("fixed grammar and identity: three phrases, labelled every time, never claiming Claude", async () => {
  assert.deepEqual([...GRAMMAR], ["list destinations", "open <name>", "status"]);
  assert.equal(createTestProvider().test, true);
  const list = { destination_list: { ok: true, value: [D("dst_1", "Docs"), D("dst_2", "Sales")] }, nexus_status: { ok: true, value: { connected: true, bound: true } } };
  const cases = [["list destinations", ["destination_list"]], ["  LIST   Destinations ", ["destination_list"]], ["status", ["nexus_status"]], ["open docs", ["destination_list", "destination_open"]],
    ["open", []], ["list destinations please", []], ["what is the weather", []], ["open https://evil.example/x", ["destination_list"]], ["delete everything", []], ["", []], ["create dashboard x", []], ["Are you Claude?", []]];
  for (const [text, expected] of cases) {
    const r = await drive(text, ALL, { ...list, destination_open: { ok: true, value: { frame: "loaded" } } });
    assert.deepEqual(r.calls.map((c) => c.name), expected, JSON.stringify(text));
    assert.ok(r.out.startsWith(`[${LABEL}]`) && r.out.includes("TEST PROVIDER — NOT CLAUDE"), "labelled");
    assert.ok(!/claude/i.test(r.out.replace(LABEL, "")), "never mentions Claude outside the label");
    assert.ok(!/connected to claude|processed by claude|ai assistant/i.test(r.out));
    for (const c of r.calls) assert.ok(Object.keys(c.args).every((k) => k === "destinationId"), "only a destination id is ever passed, never an address");
  }
  assert.match((await drive("hello", ALL, list)).out, /not an AI/);
  assert.equal((await drive("list destinations", [], list)).calls.length, 0, "a tool that is not offered is not called");
});

test("open <name>: exactly one unambiguous match opens; none is not-found; several ask for clarification; nothing is invented", async () => {
  const open = { ok: true, value: { frame: "loaded" } };
  const run = (q, value) => drive(`open ${q}`, ALL, { destination_list: { ok: true, value }, destination_open: open });
  const opened = (r) => r.calls.find((c) => c.name === "destination_open")?.args.destinationId;
  const L = [D("dst_a", "Sales EU"), D("dst_b", "Sales US"), D("dst_c", "Docs"), D("dst_d", "Docs Archive"), D("dst_e", "Wiki", ["Handbook"])];
  assert.equal(opened(await run("docs", L)), "dst_c", "exact beats contains");
  assert.equal(opened(await run("DOCS", L)), "dst_c", "case-insensitive");
  assert.equal(opened(await run("handbook", L)), "dst_e", "alias");
  assert.equal(opened(await run("archive", L)), "dst_d", "a single contains-match");
  assert.equal(opened(await run("\"Sales EU\"", L)), "dst_a", "quotes");
  const many = await run("sales", L);
  assert.equal(opened(many), undefined); assert.match(many.out, /More than one destination matches/); assert.match(many.out, /Sales EU, Sales US/); assert.match(many.out, /Nothing was opened/);
  const none = await run("payroll", L);
  assert.equal(opened(none), undefined); assert.match(none.out, /No destination of yours matches "payroll"/);
  assert.equal(opened(await run("d", L)), undefined, "a one-letter query never partial-matches");
  assert.equal(opened(await run("docs", [D("dst_c", "Docs"), D("dst_c", "Docs")])), "dst_c", "the same destination twice is still one");
  assert.equal(opened(await run("docs", [D("dst_c", "Docs"), D("dst_x", "docs")])), undefined, "two exact matches are ambiguous");
  assert.equal(opened(await run("anything", [])), undefined);
  const failed = await drive("open docs", ALL, { destination_list: { ok: true, value: L }, destination_open: { ok: false, error: "unconfirmed", outcomeUnknown: true } });
  assert.match(failed.out, /not known whether/); assert.equal(failed.calls.filter((c) => c.name === "destination_open").length, 1, "never retried");
  assert.equal(matchDestination(L, "").kind, "none");
});

test("launched on its own loopback port with its own store; a real sign-in-shaped session reaches the labelled test provider", async () => {
  const { run, dir } = await start();
  assert.equal(run.address, "127.0.0.1");
  const base = `http://127.0.0.1:${PORT}`;
  const tok = sessionToken(`http://localhost:${PORT}`);
  const api = (method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${tok}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  await assert.rejects(fetch(`http://[::1]:${PORT}/`), "not reachable over ::1: bound to 127.0.0.1 only");
  assert.equal((await fetch(`${base}/api/conversations`)).status, 401, "authentication is still required");
  assert.equal((await api("POST", "/api/destinations", { name: "Docs", url: "https://docs.example.com/" })).status, 201);
  assert.equal((await api("POST", "/api/destinations", { name: "Docs Archive", url: "https://old-docs.example.com/" })).status, 201);
  const conv = await (await api("POST", "/api/conversations")).json();
  const share = (path, body) => fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${tok}`, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const tier of ["T0", "T1"]) {
    const state = await (await api("GET", "/api/consent")).json();
    assert.equal((await share("/api/consent", { kind: "chat", tier, revision: state.chat.revision })).status, 200);
  }
  const say = async (text) => { await api("POST", `/api/conversations/${conv.id}/messages`, { text }); for (let i = 0; i < 100; i++) { const c = await (await api("GET", `/api/conversations/${conv.id}`)).json(); if (!c.turn.active && c.messages.some((m) => m.role === "assistant")) return c; await sleep(25); } };
  let c = await say("list destinations");
  assert.equal(c.provider.name, LABEL); assert.equal(c.provider.test, true);
  const reply = c.messages.find((m) => m.role === "assistant");
  assert.equal(reply.provider, LABEL); assert.equal(reply.status, "complete"); assert.match(reply.text, /^\[TEST PROVIDER — NOT CLAUDE\] Your destinations \(2\): Docs, Docs Archive/);
  c = await (async () => { await say("open docs"); for (let i = 0; i < 100; i++) { const x = await (await api("GET", `/api/conversations/${conv.id}`)).json(); await approvePending(base, tok, x); if (x.messages.filter((m) => m.role === "assistant").length >= 2 && !x.turn.active) return x; await sleep(25); } })();
  const second = c.messages.filter((m) => m.role === "assistant")[1];
  assert.match(second.text, /Could not open "Docs" \(no_bound_tab\)/, "no tab is bound, so nothing was navigated");
  assert.ok(existsSync(join(dir, "store.json")) && existsSync(join(dir, "conversations.json")), "data lives in the launcher's own folder");
  await run.close();
});

test("clean shutdown: its own port is freed, a neighbouring server is unaffected, closing twice is harmless, and it stops itself at the time limit", async () => {
  const neighbour = http.createServer((_q, r) => r.end("neighbour alive"));
  await new Promise((r) => neighbour.listen(OTHER, "127.0.0.1", r));
  try {
    const { run, exits } = await start();
    assert.equal(await (await fetch(`http://127.0.0.1:${OTHER}/`)).text(), "neighbour alive");
    await run.close(); await run.close();
    assert.deepEqual(exits, ["closed"], "one exit, reported once");
    await assert.rejects(fetch(`http://127.0.0.1:${PORT}/`), "the port is released");
    assert.equal(await (await fetch(`http://127.0.0.1:${OTHER}/`)).text(), "neighbour alive", "the other process was not touched");
    const timed = await start({ maxRuntimeMs: 150 });
    for (let i = 0; i < 100 && !timed.exits.length; i++) await sleep(25);
    assert.deepEqual(timed.exits, ["max_runtime"]);
    await assert.rejects(fetch(`http://127.0.0.1:${PORT}/`));
    const busy = http.createServer(); await new Promise((r) => busy.listen(PORT, "127.0.0.1", r));
    await assert.rejects(start(), /EADDRINUSE/, "a taken port fails without disturbing its owner");
    await new Promise((r) => busy.close(r));
  } finally { await new Promise((r) => neighbour.close(r)); }
  assert.match(readFileSync(SCRIPT, "utf8"), /MAX_RUNTIME_MS = 2 \* 60 \* 60 \* 1000/);
});
