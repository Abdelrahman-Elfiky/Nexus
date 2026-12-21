// OFFLINE hardening tests: strict configuration, the fail-closed budget, and the official-host path with a STUBBED fetch.
// No real request is made: global fetch is replaced by a trap for the whole file, every TCP connect is recorded (expected: none), the key
// file is never read (loaders are injected), and the "official" provider only ever talks to a stub that refuses any other destination.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { ROOT } from "../src/config.mjs";
import { BUDGET_LIMITS, BudgetError, createBudget, initBudgetState, isBudget } from "../src/providers/budget.mjs";
import { ConfigError, DEFAULTS, NUMERIC, validateProviderConfig } from "../src/providers/config.mjs";
import { OFFICIAL_BASE_URL, createAnthropicProvider } from "../src/providers/anthropic.mjs";
import { ANTHROPIC_KEY_FILE, loadAnthropicKey } from "../src/providers/anthropic-secret.mjs";
import { tryCreateAnthropicProvider } from "../src/providers/factory.mjs";
import { message, text } from "./fake-anthropic.mjs";

const KEY = "sk-ant-dummy-key-for-local-tests-0000";
const connects = []; const origConnect = net.Socket.prototype.connect, origFetch = globalThis.fetch; let trapped = 0;
let dir;
// Names only, never contents. The folder may hold the developer's own secret, or not exist at all.
const secretNames = () => (existsSync(`${ROOT}secrets`) ? readdirSync(`${ROOT}secrets`).sort() : []);
let secretsBefore;
before(() => {
  secretsBefore = secretNames();
  mkdirSync(`${ROOT}.state`, { recursive: true });
  net.Socket.prototype.connect = function (...a) { const f = Array.isArray(a[0]) ? a[0][0] : a[0]; connects.push(JSON.stringify(typeof f === "object" ? { h: f?.host, p: f?.port } : { p: f })); return origConnect.apply(this, a); };
  globalThis.fetch = () => { trapped++; throw new Error("TRAP: real fetch must never be used in this file"); };
  dir = mkdtempSync(`${ROOT}.state/hardening-`);
});
after(() => { net.Socket.prototype.connect = origConnect; globalThis.fetch = origFetch; rmSync(dir, { recursive: true, force: true }); });

const noFetch = () => { throw new Error("stub: no network"); };
const base = (o = {}) => ({ apiKey: KEY, model: "test-model-name", fetchImpl: noFetch, budget: createBudget(), ...o });
const official = (o = {}) => base(o);                                         // no baseUrl = the official host
const double = (o = {}) => base({ baseUrl: "http://127.0.0.1:9", ...o });      // loopback test double (never contacted: fetch is stubbed)
const bad = (cfg, field) => assert.throws(() => createAnthropicProvider(cfg), (e) => e instanceof ConfigError && e.code === "invalid_config" && (field === undefined || e.field === field) && !e.message.includes(KEY), field);
const drive = async (provider, ctx) => { const ev = []; for await (const e of provider.send(ctx)) ev.push(e); return ev; };
const CTX = () => ({ messages: [{ role: "user", text: "hello" }], tools: [], signal: new AbortController().signal, subject: "subj1", gate: () => true });

test("config: a model must be named; there is no implicit model and no default is ever substituted", () => {
  const { model, ...noModel } = base();
  assert.throws(() => createAnthropicProvider(noModel), /model must be named explicitly/);
  for (const m of [undefined, null, "", " ", 5, {}, [], "UPPER", "has space", "a", "x".repeat(200), "-leading", "bad/slash", "semi;colon"]) bad(base({ model: m }), "model");
  assert.equal(createAnthropicProvider(base({ model: "any-valid.model_id-1" })).name, "Claude (API)");
  assert.ok(!Object.hasOwn(DEFAULTS, "model"));
});

test("config: every numeric option rejects NaN, Infinity, zero, negatives, fractions, strings, booleans, null, undefined overrides, unsafe and out-of-range values", () => {
  for (const [name, { min, max, def }] of Object.entries(NUMERIC)) {
    for (const v of [NaN, Infinity, -Infinity, 0, -1, -def, 0.5, def + 0.5, String(def), true, false, null, undefined, {}, [], 2 ** 53, Number.MAX_SAFE_INTEGER + 2, min - 1, max + 1, max * 10]) {
      bad(official({ [name]: v }), name);
      bad(double({ [name]: v === min - 1 ? 0 : v }), name);          // the relaxed test floor is still a positive integer: 0 never passes
    }
    assert.doesNotThrow(() => createAnthropicProvider(official({ [name]: min })), `${name} at its floor`);
    assert.doesNotThrow(() => createAnthropicProvider(official({ [name]: max })), `${name} at its ceiling`);
    assert.ok(def >= min && def <= max, `${name}: the documented default is inside its own bounds`);
  }
  assert.throws(() => createAnthropicProvider(official({ maxRounds: NaN })), (e) => e instanceof ConfigError, "the round cap can never be silently removed");
  assert.equal(validateProviderConfig(official()).maxOutputTokens, 4096, "only an ABSENT option takes the documented default");
});

test("config: loopback test doubles get lower floors, but the official host always gets the strict floor", () => {
  assert.doesNotThrow(() => createAnthropicProvider(double({ maxOutputChars: 15, idleTimeoutMs: 150, requestTimeoutMs: 300, maxSseBuffer: 500, maxInputChars: 60 })));
  bad(official({ maxOutputChars: 15 }), "maxOutputChars"); bad(official({ idleTimeoutMs: 150 }), "idleTimeoutMs"); bad(official({ maxSseBuffer: 500 }), "maxSseBuffer");
  bad(official({ maxOutputTokens: 1 }), "maxOutputTokens"); bad(official({ requestTimeoutMs: 300 }), "requestTimeoutMs");
});

test("config: unknown options, typos, wrong types for the other fields, and undefined overrides are refused", () => {
  bad(base({ maxOutputToken: 100 }), "maxOutputToken"); bad(base({ temperature: 0 }), "temperature"); bad(base({ tool_choice: { type: "any" } }), "tool_choice");
  for (const k of ["apiKey", "model", "baseUrl", "thinking", "effort", "eagerToolStreaming", "budget", "log", "fetchImpl"]) bad({ ...base(), [k]: undefined }, k);
  for (const c of [null, undefined, "x", 5, [], () => {}, new Map(), Object.create({ model: "x" })]) assert.throws(() => createAnthropicProvider(c), (e) => e instanceof ConfigError);
  bad(base({ thinking: "adaptive" }), "thinking"); bad(base({ thinking: { type: "ADAPTIVE" } }), "thinking"); bad(base({ thinking: { type: "adaptive", budget_tokens: 5 } }), "thinking"); bad(base({ thinking: {} }), "thinking");
  assert.doesNotThrow(() => createAnthropicProvider(base({ thinking: { type: "adaptive", display: "summarized" }, effort: "high", eagerToolStreaming: true, log: () => {} })));
  bad(base({ effort: "HIGH" }), "effort"); bad(base({ effort: 3 }), "effort"); bad(base({ eagerToolStreaming: "yes" }), "eagerToolStreaming"); bad(base({ log: "x" }), "log"); bad(base({ fetchImpl: "x" }), "fetchImpl");
  for (const k of [null, "", 5, "nope", "sk-test-1234567890", "sk-ant-short", `${KEY} `]) bad(base({ apiKey: k }), "apiKey");
});

test("config: the official host requires an explicit, genuine budget; a foreign or broken budget is refused", () => {
  const { budget, ...none } = official();
  bad(none, "budget");
  bad(official({ budget: { check: () => ({ ok: true }), record() {} } }), "budget");
  bad(official({ budget: {} }), "budget"); bad(official({ budget: null }), "budget");
  const b = createBudget(); assert.ok(isBudget(b));
  assert.doesNotThrow(() => createAnthropicProvider(official({ budget: b })));
  const broken = createBudget(); broken.record("u1", -1); assert.equal(broken.broken, true);
  bad(official({ budget: broken }), "budget");
  assert.doesNotThrow(() => createAnthropicProvider(double({ budget: createBudget() })), "a loopback test double may also use an explicit budget");
  const { budget: _b, ...dNone } = double();
  assert.doesNotThrow(() => createAnthropicProvider(dNone), "a loopback test double alone may fall back to the in-memory default");
});

test("budget options: limits are bounded integers, unknown or undefined options are refused, nothing is silently defaulted", () => {
  const rej = (o) => assert.throws(() => createBudget(o), (e) => e instanceof BudgetError && e.code === "invalid_budget_config", JSON.stringify(o));
  for (const [name, { min, max }] of Object.entries(BUDGET_LIMITS)) {
    for (const v of [NaN, Infinity, -Infinity, 0, -1, 1.5, "100", null, undefined, true, {}, 2 ** 53, min - 1, max + 1]) rej({ [name]: v });
    assert.doesNotThrow(() => createBudget({ [name]: min })); assert.doesNotThrow(() => createBudget({ [name]: max }));
  }
  rej({ perUserDay: 5 }); rej({ now: "x" }); rej({ now: () => NaN }); rej({ now: () => Infinity }); rej({ statePath: "" }); rej({ statePath: 5 }); rej({ statePath: undefined }); rej(null); rej([]); rej("x");
  assert.deepEqual(Object.fromEntries(Object.entries(BUDGET_LIMITS).map(([k, v]) => [k, v.def])), { perUserDailyTokens: 200000, globalDailyTokens: 1000000, perReplyTokens: 60000 });
});

test("budget: invalid usage figures, subjects or reply counts break it, and a broken budget refuses everything", () => {
  const cases = [["negative", (b) => b.record("u1", -5)], ["NaN", (b) => b.record("u1", NaN)], ["Infinity", (b) => b.record("u1", Infinity)], ["fraction", (b) => b.record("u1", 1.5)],
    ["string", (b) => b.record("u1", "5")], ["bad subject", (b) => b.record("bad subject!", 5)], ["proto subject", (b) => b.record("__proto__", 5)], ["overflow", (b) => { b.record("u1", Number.MAX_SAFE_INTEGER); b.record("u2", 5); }]];
  for (const [label, act] of cases) { const b = createBudget(); act(b); assert.equal(b.broken, true, label); assert.deepEqual(b.check("u1"), { ok: false, code: "budget_unavailable" }, label); b.record("u1", 1); assert.deepEqual(b.check("u9"), { ok: false, code: "budget_unavailable" }, `${label}: stays closed`); }
  const b = createBudget();
  for (const s of [undefined, null, "", "has space", "__proto__", "constructor", 5]) assert.deepEqual(b.check(s), { ok: false, code: "budget_unavailable" }, String(s));
  const c = createBudget(); for (const r of [NaN, -1, "3", Infinity]) assert.deepEqual(c.check("u1", r), { ok: false, code: "budget_unavailable" }); 
  const g = createBudget().guarantees;
  assert.deepEqual([g.failClosed, g.productionReady, g.reservesBeforeSend, g.crashSafeInFlight, g.multiProcessSafe, g.checkThenRecordRaceFree], [true, false, false, false, false, false], "the budget states plainly what it does not guarantee");
  assert.ok(Object.isFrozen(g));
});

test("budget state file: missing, unreadable, corrupt, inconsistent or future-dated state refuses to build; it is never reset or recreated", () => {
  const T = Date.UTC(2026, 11, 18, 12); const now = () => T; const p = (n) => `${dir}/${n}.json`;
  const refuse = (path, code, o = {}) => assert.throws(() => createBudget({ statePath: path, now, ...o }), (e) => e instanceof BudgetError && e.code === code, `${path} -> ${code}`);
  refuse(p("missing"), "budget_state_missing"); assert.ok(!existsSync(p("missing")), "a missing file is NOT created as a side effect");
  mkdirSync(p("isdir")); refuse(p("isdir"), "budget_state_invalid");
  const w = (n, v) => { writeFileSync(p(n), typeof v === "string" ? v : JSON.stringify(v)); return p(n); };
  const ok = { version: 1, day: "2026-12-18", global: 100, users: { a1: 60, b2: 40 } };
  for (const [n, v] of [["empty", ""], ["garbage", "{not json"], ["array", []], ["null", "null"], ["string", "\"x\""], ["noversion", { ...ok, version: undefined }], ["v2", { ...ok, version: 2 }], ["extra", { ...ok, extra: 1 }],
    ["missingkey", { version: 1, day: ok.day, users: {} }], ["badday", { ...ok, day: "2026-13-40" }], ["daystring", { ...ok, day: "yesterday" }], ["notnormalized", { ...ok, day: "2026-02-30" }], ["future", { ...ok, day: "2026-12-19" }],
    ["negglobal", { ...ok, global: -1 }], ["fracglobal", { ...ok, global: 1.5 }], ["nanglobal", "{\"version\":1,\"day\":\"2026-12-18\",\"global\":\"NaN\",\"users\":{}}"], ["strglobal", { ...ok, global: "100" }],
    ["usersarray", { ...ok, users: [] }], ["negetive user", { ...ok, users: { a1: -1 } }], ["fracuser", { ...ok, users: { a1: 0.5 } }], ["struser", { ...ok, users: { a1: "5" } }], ["badkey", { ...ok, users: { "bad key": 1 } }],
    ["protokey", "{\"version\":1,\"day\":\"2026-12-18\",\"global\":5,\"users\":{\"__proto__\":5}}"], ["sumexceeds", { ...ok, global: 50 }], ["hugeuser", { ...ok, global: 2 ** 53, users: { a1: 2 ** 53 } }]])
    refuse(w(n, v), "budget_state_invalid");
  writeFileSync(p("big"), "x".repeat((1 << 20) + 1)); refuse(p("big"), "budget_state_invalid");
  // after all those refusals nothing was rewritten
  assert.equal(readFileSync(p("garbage"), "utf8"), "{not json");
  // a valid file loads, and its numbers are enforced
  const b = createBudget({ statePath: w("good", ok), now, perUserDailyTokens: 60 });
  assert.equal(b.persistent, true); assert.deepEqual(b.used("a1"), { user: 60, global: 100 }); assert.equal(b.check("a1").code, "budget_exceeded"); assert.equal(b.check("c3").ok, true);
  // an OLDER valid day is the normal daily rollover (not corruption): it starts the new day at zero
  const old = createBudget({ statePath: w("old", { ...ok, day: "2026-12-10" }), now }); assert.deepEqual(old.used("a1"), { user: 0, global: 0 });
});

test("budget state: explicit creation only, atomic replace, no temp files left, and a failed write fails the budget closed", () => {
  const T = Date.UTC(2026, 11, 18, 12); const now = () => T; const path = `${dir}/state-a.json`;
  assert.throws(() => createBudget({ statePath: path, now }), (e) => e.code === "budget_state_missing");
  initBudgetState(path, { now });
  assert.throws(() => initBudgetState(path, { now }), (e) => e.code === "budget_state_exists", "never overwrites");
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, day: "2026-12-18", global: 0, users: {} });
  const b = createBudget({ statePath: path, now, perUserDailyTokens: 100 });
  b.record("u1", 40); b.record("u2", 15);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, day: "2026-12-18", global: 55, users: { u1: 40, u2: 15 } });
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("state-a.json") && f !== "state-a.json"), [], "no temporary file is left behind");
  const again = createBudget({ statePath: path, now }); assert.deepEqual(again.used("u1"), { user: 40, global: 55 }, "state survives a restart");
  // simulate a failing disk: the directory vanishes, so the write cannot happen
  const gone = `${dir}/vanishing`; mkdirSync(gone); const gp = `${gone}/s.json`; initBudgetState(gp, { now });
  const fragile = createBudget({ statePath: gp, now }); rmSync(gone, { recursive: true, force: true });
  fragile.record("u1", 5);
  assert.equal(fragile.broken, true); assert.deepEqual(fragile.check("u1"), { ok: false, code: "budget_unavailable" }, "a spend that could not be saved closes the budget");
  assert.throws(() => initBudgetState("", { now }), (e) => e.code === "invalid_budget_config");
});

test("a broken budget stops the provider BEFORE any request is sent; a failed state file stops it from being built at all", async () => {
  const calls = []; const f = async (u) => { calls.push(String(u)); return new Response(message({ blocks: [text("x")] }), { headers: { "content-type": "text/event-stream" } }); };
  const b = createBudget(); const p = createAnthropicProvider(official({ budget: b, fetchImpl: f }));
  assert.equal((await drive(p, CTX())).at(-1).type, "done"); assert.equal(calls.length, 1);
  b.record("subj1", -1);
  assert.deepEqual(await drive(p, CTX()), [{ type: "error", code: "budget_unavailable" }]); assert.equal(calls.length, 1, "nothing was sent");
  const r = await tryCreateAnthropicProvider({ loadKey: () => KEY, config: { model: "test-model-name", fetchImpl: f, budget: { statePath: `${dir}/does-not-exist.json` } } });
  assert.deepEqual([r.ok, r.provider, r.reason], [false, null, "budget_state_missing"]);
});

test("official host path (stub fetch): exactly https://api.anthropic.com/v1/messages, redirects refused, nothing else is reachable", async () => {
  const calls = [];
  const stub = (handler) => { const f = async (url, init) => { calls.push({ url: String(url), init }); const u = new URL(url); if (u.origin !== "https://api.anthropic.com") throw new Error("STUB refused a destination that is not the official host");
    const res = await handler(url, init); if (res.status >= 300 && res.status < 400 && init.redirect === "error") throw new TypeError("fetch failed: redirect"); return res; }; return f; };
  const sse = () => new Response(message({ blocks: [text("ok")] }), { status: 200, headers: { "content-type": "text/event-stream" } });
  const p = createAnthropicProvider(official({ fetchImpl: stub(sse) }));
  assert.equal((await drive(p, CTX())).at(-1).type, "done");
  assert.equal(calls.length, 1); assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(calls[0].init.method, "POST"); assert.equal(calls[0].init.redirect, "error", "redirects are refused by the request itself");
  assert.equal(calls[0].init.headers["x-api-key"], KEY); assert.equal(OFFICIAL_BASE_URL, "https://api.anthropic.com");
  // a redirect response: never followed (and never retried), reported as a plain network error
  calls.length = 0;
  const moved = createAnthropicProvider(official({ fetchImpl: stub(() => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } })) }));
  assert.deepEqual(await drive(moved, CTX()), [{ type: "error", code: "network_error" }]); assert.equal(calls.length, 1, "no second request to the redirect target");
  // even a stub that hands back a 3xx without throwing is treated as an error and not followed
  calls.length = 0;
  const lax = createAnthropicProvider(official({ fetchImpl: async (u, i) => { calls.push(String(u)); return new Response(null, { status: 307, headers: { location: "https://evil.example/" } }); } }));
  assert.deepEqual(await drive(lax, CTX()), [{ type: "error", code: "provider_error" }]); assert.deepEqual(calls, ["https://api.anthropic.com/v1/messages"]);
  // the only permitted destinations
  const accepted = ["https://api.anthropic.com", "https://api.anthropic.com/", "https://API.ANTHROPIC.COM", "https://api.anthropic.com:443"];
  for (const u of accepted) assert.equal(validateProviderConfig(official({ baseUrl: u })).base, "https://api.anthropic.com", u);
  for (const u of ["https://api.anthropic.com.evil.example", "https://evil.example", "https://api.anthropic.com@evil.example", "https://user:pw@api.anthropic.com", "https://api.anthropic.com:8443", "https://api.anthropic.com./", "https://api.anthropic.com/v1", "https://api.anthropic.com/?x=1", "https://api.anthropic.com/#x",
    "http://api.anthropic.com", "https://anthropic.com", "https://console.anthropic.com", "https://api.anthropic.com.", "ftp://api.anthropic.com", "https://[::1]", "http://localhost:80", "http://127.0.0.1", "http://127.0.0.1:80/x", "http://127.0.0.2:80", "http://0.0.0.0:80", "http://[::1]:80", "http://169.254.169.254:80", "https://127.0.0.1:9", "http://127.0.0.1.evil.example:9", "", "api.anthropic.com", null, 5])
    bad(official({ baseUrl: u }), "baseUrl");
});

test("official host path: missing or invalid credentials and loader errors can never produce an active provider", async () => {
  const fetched = []; const f = async (u) => { fetched.push(String(u)); throw new Error("stub: must not be called"); };
  const cfg = () => ({ model: "test-model-name", fetchImpl: f, budget: createBudget() });
  const key = (read, unprotect) => () => loadAnthropicKey({ read, unprotect });
  const cases = [
    ["no key file", key(() => { throw new Error("ENOENT SECRET-PATH"); }), "no_key_file"],
    ["undecryptable", key(() => "blob", async () => { throw new Error("boom sk-ant-LEAKLEAKLEAK1234"); }), "key_unreadable"],
    ["wrong format", key(() => "blob", async () => "sk-test-notanthropic-LEAKLEAKLEAK"), "bad_key_format"],
    ["empty", key(() => "blob", async () => "   "), "bad_key_format"],
    ["not a string", () => 12345, "key_unavailable"], ["undefined", () => undefined, "key_unavailable"], ["null", async () => null, "key_unavailable"],
    ["loader throws plain", () => { throw new Error("anything"); }, "key_unavailable"], ["loader rejects", async () => { throw new Error("anything"); }, "key_unavailable"],
    ["loader throws hostile code", () => { throw Object.assign(new Error("x"), { code: "SECRET sk-ant-LEAKLEAKLEAK1234" }); }, "key_unavailable"],
  ];
  for (const [label, loadKey, reason] of cases) {
    const r = await tryCreateAnthropicProvider({ loadKey, config: cfg() });
    assert.deepEqual([r.ok, r.provider, r.reason], [false, null, reason], label); assert.ok(!JSON.stringify(r).includes("LEAK"), `${label}: nothing secret in the result`);
  }
  for (const [label, args, reason] of [["no loader", { config: cfg() }, "no_key_loader"], ["loader not a function", { loadKey: KEY, config: cfg() }, "no_key_loader"], ["no config", { loadKey: () => KEY }, "invalid_config"],
    ["key in config", { loadKey: () => KEY, config: { ...cfg(), apiKey: KEY } }, "key_in_config"], ["no model", { loadKey: () => KEY, config: { fetchImpl: f, budget: createBudget() } }, "invalid_config"],
    ["bad number", { loadKey: () => KEY, config: { ...cfg(), maxRounds: NaN } }, "invalid_config"], ["no budget on the official host", { loadKey: () => KEY, config: { model: "test-model-name", fetchImpl: f } }, "invalid_config"],
    ["budget options invalid", { loadKey: () => KEY, config: { ...cfg(), budget: { perReplyTokens: NaN } } }, "invalid_budget_config"], ["budget corrupt", { loadKey: () => KEY, config: { ...cfg(), budget: { statePath: `${dir}/garbage.json` } } }, "budget_state_invalid"],
    ["hostile base url", { loadKey: () => KEY, config: { ...cfg(), baseUrl: "https://evil.example" } }, "invalid_config"], ["no args", undefined, "no_key_loader"]]) {
    if (label === "budget corrupt") writeFileSync(`${dir}/garbage.json`, "{nope");
    const r = await tryCreateAnthropicProvider(args); assert.deepEqual([r.ok, r.provider, r.reason], [false, null, reason], label);
  }
  // the one good path: loader returns a well-formed key, configuration and budget are valid
  const good = await tryCreateAnthropicProvider({ loadKey: key(() => "blob", async () => ` ${KEY}\n`), config: cfg() });
  assert.deepEqual([good.ok, good.reason, good.provider?.name, good.provider?.test], [true, null, "Claude (API)", false]);
  assert.equal(fetched.length, 0, "no case ever reached fetch");
  assert.ok(!existsSync(ANTHROPIC_KEY_FILE), "the key file does not exist and was not created");
});

test("nothing in src can activate the Anthropic provider: no server, app, store or turn code imports it", () => {
  const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "providers" ? [] : files(`${d}/${e.name}`)) : e.name.endsWith(".mjs") ? [`${d}/${e.name}`] : []));
  const outside = files(`${ROOT}src`);
  assert.ok(outside.length > 10 && outside.some((f) => f.endsWith("server.mjs")) && outside.some((f) => f.endsWith("app.mjs")));
  for (const f of outside) assert.ok(!/providers\/|anthropic|createAnthropicProvider|tryCreateAnthropicProvider/i.test(readFileSync(f, "utf8").replace(/\/\/.*$/gm, "")), `${f} does not reference the Anthropic provider`);
  const web = (d) => readdirSync(d).flatMap((n) => (n.endsWith(".js") ? [`${d}/${n}`] : []));
  for (const f of web(`${ROOT}web`)) assert.ok(!/anthropic|providers\//i.test(readFileSync(f, "utf8")), `${f} (browser code)`);
  assert.ok(!/providers\/|createAnthropicProvider|tryCreateAnthropicProvider/.test(readFileSync(`${ROOT}scripts/test-launcher.mjs`, "utf8")), "the test launcher does not import the provider (it only REFUSES ANTHROPIC_* variables)");
  const providers = readdirSync(`${ROOT}src/providers`).map((n) => readFileSync(`${ROOT}src/providers/${n}`, "utf8")).join("\n");
  assert.ok(!/process\.env|child_process|node:(net|dns|tls|http|https)"/.test(providers), "the provider code reads no environment and opens no sockets itself");
});

test("no network and no credentials were touched by this file", () => {
  assert.equal(trapped, 0, "the global fetch trap was never hit"); assert.deepEqual(connects, [], "no TCP connection was attempted");
  assert.ok(!existsSync(ANTHROPIC_KEY_FILE)); assert.deepEqual(secretNames(), secretsBefore, "this file added or removed nothing in secrets/");
});
