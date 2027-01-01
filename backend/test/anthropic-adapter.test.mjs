// OFFLINE tests of the Anthropic Messages API adapter against a LOCAL fake (127.0.0.1). No real request is ever made: every socket this
// file opens is recorded and the last test proves each one went to a loopback address. The key used here is an obvious dummy.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import { readFileSync } from "node:fs";
import { createBudget } from "../src/providers/budget.mjs";
import { ANTHROPIC_KEY_FILE, loadAnthropicKey } from "../src/providers/anthropic-secret.mjs";
import { API_VERSION, OFFICIAL_BASE_URL, REAL_LABEL, SYSTEM_PROMPT, createAnthropicProvider, errorCodeForStatus, parseSse, renderToolResult, toAnthropicMessages } from "../src/providers/anthropic.mjs";
import { TEST_LABEL, providerStatus } from "../src/provider.mjs";
import { message, respond, startFake, text, toolUse, trickle, sse } from "./fake-anthropic.mjs";

const DUMMY_KEY = "sk-ant-dummy-key-for-local-tests-0000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// ---- record every socket and every fetch URL opened by this process ----
const connects = [], pipes = [], fetched = []; const origConnect = net.Socket.prototype.connect, origFetch = globalThis.fetch;
net.Socket.prototype.connect = function (...a) { const first = Array.isArray(a[0]) ? a[0][0] : a[0]; const o = typeof first === "object" && first !== null ? first : { port: first, host: a[1] }; if (Number.isInteger(Number(o.port)) && o.port !== undefined && o.port !== null) connects.push(`${o.host ?? "localhost"}:${o.port}`); else pipes.push(String(o.path ?? "ipc")); return origConnect.apply(this, a); };
globalThis.fetch = (u, i) => { fetched.push(String(u?.url ?? u)); return origFetch(u, i); };
const consoleSeen = []; const origConsole = {};
for (const k of ["log", "info", "warn", "error"]) { origConsole[k] = console[k]; console[k] = (...a) => { consoleSeen.push(a.map(String).join(" ")); origConsole[k](...a); }; }

let fake; const logs = [];
const mk = (o = {}) => createAnthropicProvider({ apiKey: DUMMY_KEY, model: "test-model-name", baseUrl: fake.url, log: (e, f) => logs.push([e, f]), ...o });
const TOOLS = [{ name: "destination_list", description: "List destinations", inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: {}, additionalProperties: false } },
  { name: "nexus_status", description: "Status", inputSchema: { type: "object", properties: {} } }];
const CTX = (text = "hello", extra = {}) => ({ messages: [{ role: "user", text }], tools: TOOLS, signal: new AbortController().signal, subject: "subj1", gate: () => true, ...extra });
/** Runs the provider like Nexus's turn runner does: tool results are returned as the value of the yield. */
async function drive(provider, ctx, onTool = () => ({ ok: true, value: [] })) {
  const events = []; const it = provider.send(ctx); let step = await it.next();
  while (!step.done) { events.push(step.value); step = await it.next(step.value.type === "tool_call" ? onTool(step.value) : undefined); }
  return events;
}
const textOf = (events) => events.filter((e) => e.type === "text_delta").map((e) => e.text).join("");
const last = (events) => events.at(-1);

before(async () => { fake = await startFake(); });
after(async () => {
  await fake.close(); net.Socket.prototype.connect = origConnect; globalThis.fetch = origFetch;
  for (const k of Object.keys(origConsole)) console[k] = origConsole[k];
});

test("SSE parser: split chunks, CRLF, comments, multi-line data, split UTF-8, unknown fields", async () => {
  const enc = new TextEncoder(); const e = enc.encode("event: a\ndata: {\"t\":\"é\"}\n\n");
  const cut = e.indexOf(0xc3) + 1;   // split the two-byte "é" across chunks
  const chunks = [e.slice(0, cut), e.slice(cut), enc.encode(": comment\r\nevent: b\r\ndata: x\r\ndata: y\r\nfoo: bar\r\n\r\n"), enc.encode("event: c\ndata: tail\n"), enc.encode("\n")];
  const stream = new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); } });
  const got = []; for await (const ev of parseSse(stream)) got.push(ev);
  assert.deepEqual(got, [{ event: "a", data: "{\"t\":\"é\"}" }, { event: "b", data: "x\ny" }, { event: "c", data: "tail" }]);
  const big = new ReadableStream({ start(c) { c.enqueue(enc.encode("data: " + "x".repeat(5000))); c.close(); } });
  await assert.rejects(async () => { for await (const _ of parseSse(big, { maxBuffer: 1000 })) { /* drain */ } }, { code: "malformed_stream" });
});

test("streams text fragments in order and sends exactly the documented request shape", async () => {
  fake.requests.length = 0;
  fake.set((_r, res) => respond(res, message({ blocks: [text("Hel", "lo ", "wor", "ld")] })));
  const events = await drive(mk(), CTX("SENTINEL-PROMPT"));
  assert.deepEqual(events.map((e) => e.type), ["text_delta", "text_delta", "text_delta", "text_delta", "done"]);
  assert.equal(textOf(events), "Hello world");
  const r = fake.requests[0];
  assert.equal(r.method, "POST"); assert.equal(r.url, "/v1/messages");
  assert.equal(r.headers["x-api-key"], DUMMY_KEY); assert.equal(r.headers["anthropic-version"], API_VERSION); assert.match(r.headers["content-type"], /application\/json/);
  const b = r.body;
  assert.deepEqual(Object.keys(b).sort(), ["max_tokens", "messages", "metadata", "model", "stream", "system", "tools"]);
  assert.equal(b.model, "test-model-name"); assert.equal(b.stream, true); assert.equal(b.max_tokens, 4096); assert.equal(b.system, SYSTEM_PROMPT);
  assert.deepEqual(b.messages, [{ role: "user", content: [{ type: "text", text: "SENTINEL-PROMPT" }] }]);
  assert.deepEqual(b.metadata, { user_id: "subj1" });
  assert.deepEqual(b.tools.map((t) => t.name), ["destination_list", "nexus_status"]);
  assert.ok(b.tools.every((t) => t.input_schema.type === "object" && !("$schema" in t.input_schema) && !("eager_input_streaming" in t)));
  for (const forbidden of ["tool_choice", "temperature", "top_p", "top_k", "thinking", "output_config"]) assert.ok(!(forbidden in b), `${forbidden} is not sent`);
});

test("tool round trip: split tool JSON is assembled, thinking blocks are replayed unchanged, several results travel in ONE user message", async () => {
  fake.requests.length = 0;
  fake.set((_r, res, n) => respond(res, n === 1
    ? message({ stop: "tool_use", blocks: [{ type: "thinking", text: "", signature: "SIG-1" }, text("Looking."), toolUse("toolu_1", "destination_list", "{\"destin", "ationId\":\"dst_x\"}"), toolUse("toolu_2", "nexus_status")] })
    : n === 2 ? message({ stop: "tool_use", blocks: [toolUse("toolu_3", "nexus_status", "{}")] }) : message({ blocks: [text("All done.")] })));
  const calls = [];
  const events = await drive(mk(), CTX(), (c) => { calls.push(c); return { ok: true, value: { n: calls.length } }; });
  assert.deepEqual(calls.map((c) => [c.id, c.name, c.args]), [["toolu_1", "destination_list", { destinationId: "dst_x" }], ["toolu_2", "nexus_status", {}], ["toolu_3", "nexus_status", {}]]);
  assert.deepEqual(events.map((e) => e.type), ["text_delta", "tool_call", "tool_call", "tool_call", "text_delta", "done"]);
  assert.equal(fake.requests.length, 3);
  const second = fake.requests[1].body.messages;
  assert.deepEqual(second.at(-2), { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "SIG-1" }, { type: "text", text: "Looking." }, { type: "tool_use", id: "toolu_1", name: "destination_list", input: { destinationId: "dst_x" } }, { type: "tool_use", id: "toolu_2", name: "nexus_status", input: {} }] });
  assert.deepEqual(second.at(-1), { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "{\"n\":1}", is_error: false }, { type: "tool_result", tool_use_id: "toolu_2", content: "{\"n\":2}", is_error: false }] });
  assert.equal(fake.requests[2].body.messages.length, 5);
});

test("a tool call with unparsable JSON is never sent to Nexus: the model gets an error result", async () => {
  fake.requests.length = 0;
  fake.set((_r, res, n) => respond(res, n === 1 ? message({ stop: "tool_use", blocks: [toolUse("toolu_b", "destination_list", "{\"a\":")] }) : message({ blocks: [text("ok")] })));
  let called = 0;
  const events = await drive(mk(), CTX(), () => { called++; return { ok: true, value: [] }; });
  assert.equal(called, 0); assert.equal(last(events).type, "done");
  const tr = fake.requests[1].body.messages.at(-1).content[0];
  assert.deepEqual([tr.tool_use_id, tr.is_error, JSON.parse(tr.content).error], ["toolu_b", true, "invalid_tool_input"]);
});

test("unknown outcomes and duplicates are described to the model in words; refusals are plain errors", () => {
  const unknown = renderToolResult({ ok: false, error: "unconfirmed", outcomeUnknown: true });
  assert.equal(unknown.is_error, true); const u = JSON.parse(unknown.content);
  assert.equal(u.outcomeUnknown, true); assert.match(u.note, /do not repeat it/i);
  const dup = renderToolResult({ ok: true, value: { a: 1 }, duplicate: true }); assert.equal(dup.is_error, false); assert.equal(JSON.parse(dup.content).duplicate, true);
  assert.equal(JSON.parse(renderToolResult({ ok: false, error: "forbidden" }).content).error, "forbidden");
  assert.ok(renderToolResult({ ok: true, value: "x".repeat(50000) }, 1000).content.length < 1100, "oversized results are cut");
  assert.equal(JSON.parse(renderToolResult(undefined).content).error, "no_result");
});

test("history conversion: tool outcomes become one labelled Nexus record, same-role turns merge, never an invented tool_use", () => {
  const r = toAnthropicMessages([
    { role: "user", text: "open docs" }, { role: "tool", tool: "destination_open", status: "unconfirmed", outcomeUnknown: true, text: "x" }, { role: "tool", tool: "destination_list", status: "ok" },
    { role: "assistant", text: "I could not confirm." }, { role: "user", text: "and now?" }, { role: "user", text: "status" }]);
  assert.ok(r.ok);
  assert.deepEqual(r.messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(r.messages[0].content.length, 1, "the record precedes the user message that FOLLOWS the tool calls, not the one before them");
  const recordBlock = r.messages[2].content[0].text; assert.equal(r.messages[2].content.length, 3);
  assert.match(r.messages[1].content[0].text, /could not confirm/);
  assert.ok(JSON.stringify(r.messages).includes("Nexus record, written by Nexus and not by the user"));
  assert.ok(!JSON.stringify(r.messages).includes("tool_use"));
  assert.match(JSON.stringify(r.messages), /destination_open: unconfirmed \(outcome unknown/);
  assert.equal(toAnthropicMessages([{ role: "assistant", text: "hi" }]).ok, false, "a history must end with a user turn");
  assert.deepEqual(toAnthropicMessages([{ role: "assistant", text: "old" }, { role: "user", text: "q" }]).messages.map((m) => m.role), ["user"], "a leading assistant turn is dropped");
  const big = toAnthropicMessages([{ role: "user", text: "a".repeat(40) }, { role: "assistant", text: "b".repeat(40) }, { role: "user", text: "c".repeat(30) }], { maxInputChars: 60 });
  assert.deepEqual(big.messages.map((m) => m.content[0].text[0]), ["c"], "oldest turns are trimmed first, the newest is kept");
  assert.equal(toAnthropicMessages([{ role: "user", text: "z".repeat(100) }], { maxInputChars: 60 }).code, "input_too_large");
});

test("provider errors become short codes and nothing from the response body is surfaced", async () => {
  fake.requests.length = 0; logs.length = 0;
  for (const [status, code] of [[400, "invalid_request"], [401, "auth_failed"], [403, "permission_denied"], [404, "not_found"], [413, "request_too_large"], [429, "rate_limited"], [500, "server_error"], [529, "overloaded"], [418, "provider_error"]]) {
    fake.set((_r, res) => { res.writeHead(status, { "content-type": "application/json", "retry-after": "7" }); res.end(JSON.stringify({ type: "error", error: { type: "x", message: "SENTINEL-ERRBODY" } })); });
    const events = await drive(mk(), CTX());
    assert.deepEqual(events, [{ type: "error", code }], String(status)); assert.equal(errorCodeForStatus(status), code);
  }
  assert.ok(logs.some(([e, f]) => e === "anthropic_error" && f.code === "rate_limited" && f.status === 429 && f.retry_after === 7));
  assert.ok(!JSON.stringify(logs).includes("SENTINEL-ERRBODY"));
  fake.set((_r, res) => respond(res, sse("message_start", { type: "message_start", message: { usage: { input_tokens: 1 } } }) + sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
    sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "partial" } }) + sse("error", { type: "error", error: { type: "overloaded_error", message: "SENTINEL-ERRBODY" } })));
  const mid = await drive(mk(), CTX());
  assert.deepEqual(mid, [{ type: "text_delta", text: "partial" }, { type: "error", code: "overloaded" }]);
});

test("malformed streams fail closed with a code; unknown event types are ignored", async () => {
  const run = async (body, opts = {}, o = {}) => { fake.set((_r, res) => respond(res, body, opts)); return drive(mk(o), CTX()); };
  const ok = message({ blocks: [text("fine")] });
  assert.deepEqual(last(await run(ok.replace("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n", ""))), { type: "error", code: "stream_ended_early" });
  assert.deepEqual(last(await run("event: message_start\ndata: {not json}\n\n")), { type: "error", code: "malformed_stream" });
  assert.deepEqual(last(await run("event: message_start\ndata: [1,2]\n\n")), { type: "error", code: "malformed_stream" });
  assert.deepEqual(last(await run(sse("content_block_delta", { index: 3, delta: { type: "text_delta", text: "x" } }))), { type: "error", code: "malformed_stream" });
  assert.deepEqual(last(await run(ok, { headers: { "content-type": "application/json" } })), { type: "error", code: "bad_response" });
  const future = sse("future_event", { anything: true }) + ok;
  assert.equal(last(await run(future)).type, "done");
  assert.deepEqual(last(await run("data: " + "x".repeat(3000) + "\n\n", {}, { maxSseBuffer: 500 })), { type: "error", code: "malformed_stream" });
  for (const [stop, code] of [["max_tokens", "output_limit"], ["refusal", "refusal"], ["something_new", "unexpected_stop"]]) assert.deepEqual(last(await run(message({ stop, blocks: [text("x")] }))), { type: "error", code });
});

test("pause_turn continues the same reply; a model that never stops calling tools is cut off", async () => {
  fake.requests.length = 0;
  fake.set((_r, res, n) => respond(res, n === 1 ? message({ stop: "pause_turn", blocks: [text("part one ")] }) : message({ blocks: [text("part two")] })));
  const ev = await drive(mk(), CTX());
  assert.equal(textOf(ev), "part one part two"); assert.equal(fake.requests[1].body.messages.at(-1).role, "assistant");
  fake.requests.length = 0;
  fake.set((_r, res, n) => respond(res, message({ stop: "tool_use", blocks: [toolUse(`t${n}`, "nexus_status")] })));
  assert.deepEqual(last(await drive(mk({ maxRounds: 3 }), CTX())), { type: "error", code: "too_many_rounds" });
  assert.equal(fake.requests.length, 3);
});

test("cancellation aborts the request and ends quietly; stalls and total time are bounded", async () => {
  fake.requests.length = 0;
  fake.set((_r, res) => trickle(res, [message({ blocks: [text("a")] }).split("event: content_block_stop")[0]], 5000));
  const ac = new AbortController(); const events = []; const it = mk().send(CTX("x", { signal: ac.signal }));
  const pending = (async () => { for await (const e of it) events.push(e); })();
  await sleep(250); ac.abort(); await pending;
  assert.ok(!events.some((e) => e.type === "error" || e.type === "done"), "a cancelled reply yields no error and no done");
  for (let i = 0; i < 40 && !fake.requests[0].closed; i++) await sleep(25);
  assert.ok(fake.requests[0].closed, "the connection to the provider was closed");
  // idle stall
  fake.set((_r, res) => trickle(res, [sse("message_start", { type: "message_start", message: { usage: {} } })], 5000));
  assert.deepEqual(last(await drive(mk({ idleTimeoutMs: 150 }), CTX())), { type: "error", code: "stream_stalled" });
  // endless trickle: total timeout
  fake.set((_r, res) => trickle(res, Array(200).fill(sse("ping", { type: "ping" })), 40));
  assert.deepEqual(last(await drive(mk({ requestTimeoutMs: 300, idleTimeoutMs: 5000 }), CTX())), { type: "error", code: "timeout" });
  // already-aborted signal: nothing is even sent
  fake.requests.length = 0; const pre = new AbortController(); pre.abort();
  assert.deepEqual(await drive(mk(), CTX("x", { signal: pre.signal })), []);
});

test("output limits: an over-long reply is cut with a code and the request is aborted", async () => {
  fake.requests.length = 0;
  fake.set((_r, res) => respond(res, message({ blocks: [text("0123456789", "0123456789", "0123456789")] })));
  const ev = await drive(mk({ maxOutputChars: 15 }), CTX());
  assert.deepEqual(last(ev), { type: "error", code: "output_limit" }); assert.equal(textOf(ev).length, 10);
  fake.set((_r, res) => respond(res, message({ stop: "tool_use", blocks: [toolUse("t", "nexus_status", "{\"x\":\"" + "y".repeat(500) + "\"}")] })));
  assert.deepEqual(last(await drive(mk({ maxToolInputChars: 100 }), CTX())), { type: "error", code: "tool_input_too_large" });
});

test("budget: per-person, global and per-reply limits stop requests BEFORE they are sent; usage comes from the provider's figures; days roll over", async () => {
  fake.requests.length = 0; let now = Date.UTC(2026, 11, 18, 10);
  fake.set((_r, res) => respond(res, message({ blocks: [text("hi")], usage: { input: 50, output: 10 } })));
  const budget = createBudget({ perUserDailyTokens: 100, globalDailyTokens: 150, perReplyTokens: 1000, now: () => now });
  const p = mk({ budget });
  assert.equal(last(await drive(p, CTX("a", { subject: "u1" }))).type, "done");   // 50 + 1 (message_start output) + 10 = 61
  assert.equal(budget.used("u1").user, 61);
  assert.equal(last(await drive(p, CTX("a", { subject: "u1" }))).type, "done");   // 122 >= 100 now
  assert.deepEqual(await drive(p, CTX("a", { subject: "u1" })), [{ type: "error", code: "budget_exceeded" }]);
  assert.equal(fake.requests.length, 2, "the refused request was never sent");
  assert.equal(last(await drive(p, CTX("a", { subject: "u2" }))).type, "done");   // global 183 >= 150
  assert.deepEqual(await drive(p, CTX("a", { subject: "u3" })), [{ type: "error", code: "budget_exceeded" }]);
  now += 24 * 3600 * 1000;
  assert.equal(last(await drive(p, CTX("a", { subject: "u1" }))).type, "done", "a new UTC day starts at zero");
  // per reply
  fake.requests.length = 0; fake.set((_r, res) => respond(res, message({ stop: "tool_use", blocks: [toolUse("t", "nexus_status")], usage: { input: 60, output: 10 } })));
  let tools = 0; const ev = await drive(mk({ budget: createBudget({ perReplyTokens: 50 }) }), CTX(), () => { tools++; return { ok: true, value: {} }; });
  assert.deepEqual([tools, fake.requests.length, last(ev).code], [1, 1, "reply_budget_exceeded"], "the tool ran once, then the next request was refused");
});

test("labels and base URL: only the official address is Claude (API); loopback is a test double; nothing else is accepted", () => {
  const real = createAnthropicProvider({ apiKey: DUMMY_KEY, model: "test-model-name", budget: createBudget(), fetchImpl: () => { throw new Error("no network in tests"); } });
  assert.deepEqual([real.name, real.test], [REAL_LABEL, false]); assert.equal(providerStatus(real).name, "Claude (API)");
  const dbl = mk(); assert.equal(dbl.test, true); assert.equal(providerStatus(dbl).name, TEST_LABEL);
  for (const bad of ["https://evil.example", "https://api.anthropic.com.evil.example", "http://api.anthropic.com", "https://api.anthropic.com/v1", "http://localhost:9", "http://127.0.0.1.evil.example:9", "http://127.0.0.1", "http://10.0.0.1:80", "http://user:pw@127.0.0.1:9", "https://127.0.0.1:9", "file:///x", "x"])
    assert.throws(() => createAnthropicProvider({ apiKey: DUMMY_KEY, model: "test-model-name", baseUrl: bad }), /baseUrl/, bad);
  assert.throws(() => createAnthropicProvider({ apiKey: "nope", model: "test-model-name" }), /apiKey/);
  assert.throws(() => createAnthropicProvider({ apiKey: DUMMY_KEY }), /model must be named/);
  assert.throws(() => createAnthropicProvider({ apiKey: DUMMY_KEY, model: "Bad Model!" }), /model/);
  assert.equal(OFFICIAL_BASE_URL, "https://api.anthropic.com");
});

test("redirects are never followed: the key is not sent anywhere else", async () => {
  let hits = 0; const other = http.createServer((_q, r) => { hits++; r.end("x"); }); await new Promise((r) => other.listen(0, "127.0.0.1", r));
  fake.set((_r, res) => { res.writeHead(302, { location: `http://127.0.0.1:${other.address().port}/v1/messages` }); res.end(); });
  const ev = await drive(mk(), CTX()); await new Promise((r) => other.close(r));
  assert.deepEqual(ev, [{ type: "error", code: "network_error" }]); assert.equal(hits, 0);
});

test("secret loading: an encrypted file only, never the environment; errors never contain the key; nothing is created", async () => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-ENVIRONMENT-SENTINEL-0000"; process.env.ANTHROPIC_BASE_URL = "https://evil.example";
  try {
    const key = await loadAnthropicKey({ read: (p) => { assert.equal(p, ANTHROPIC_KEY_FILE); return "ENCRYPTED-BLOB"; }, unprotect: async (b) => { assert.equal(b, "ENCRYPTED-BLOB"); return `  ${DUMMY_KEY}\n`; } });
    assert.equal(key, DUMMY_KEY, "trimmed, and the environment variable is ignored");
    fake.requests.length = 0; fake.set((_r, res) => respond(res, message({ blocks: [text("x")] })));
    await drive(mk(), CTX()); const sent = JSON.stringify(fake.requests[0]);
    assert.ok(!sent.includes("ENVIRONMENT-SENTINEL") && !sent.includes("evil.example"), "environment values are never used");
  } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_BASE_URL; }
  await assert.rejects(loadAnthropicKey({ read: () => { throw new Error("ENOENT SENTINEL-PATH"); } }), { code: "no_key_file", message: "no Anthropic key file is installed" });
  await assert.rejects(loadAnthropicKey({ read: () => "b", unprotect: async () => { throw new Error("boom sk-ant-SECRETLEAK123456"); } }), (e) => e.code === "key_unreadable" && !e.message.includes("SECRETLEAK"));
  await assert.rejects(loadAnthropicKey({ read: () => "b", unprotect: async () => "sk-test-notanthropic-SECRETLEAK" }), (e) => e.code === "bad_key_format" && !e.message.includes("SECRETLEAK"));
  assert.ok(ANTHROPIC_KEY_FILE.endsWith("anthropic-api-key.dpapi"));
});

test("PROOF OF NO EXTERNAL REQUESTS: every socket and fetch in this file went to 127.0.0.1; the source reads no environment and names one external host", () => {
  const hosts = new Set(connects.map((c) => c.replace(/:\d+$/, "")));
  assert.ok(connects.length >= 1, `sockets were recorded (${connects.length}); keep-alive reuses them`);
  assert.deepEqual([...hosts].filter((h) => !["127.0.0.1", "localhost", "::1"].includes(h)), [], "no non-loopback connection");
  assert.ok(fetched.length > 20 && fetched.every((u) => u.startsWith("http://127.0.0.1:")), "every fetch URL is the local fake");
  assert.ok(!connects.some((c) => /:443$/.test(c)), "nothing connected to port 443");
  const src = readFileSync(new URL("../src/providers/anthropic.mjs", import.meta.url), "utf8");
  const secret = readFileSync(new URL("../src/providers/anthropic-secret.mjs", import.meta.url), "utf8");
  assert.ok(!/process\.env/.test(src + secret + readFileSync(new URL("../src/providers/budget.mjs", import.meta.url), "utf8")), "no environment access");
  const named = new Set([...src.matchAll(/https?:\/\/([a-z0-9.\-]+)/gi)].map((m) => m[1].toLowerCase()).filter((h) => !/json-schema\.org$/.test(h)));
  assert.deepEqual([...named], ["api.anthropic.com"], "the only external host the adapter names");
  assert.ok(/redirect: "error"/.test(src));
  assert.ok(!/from "node:(net|dns|tls|child_process|http|https)"/.test(src), "no low-level network or process imports");
});

test("no key, prompt, reply or tool result appears in any log line or console output", () => {
  const all = JSON.stringify(logs) + consoleSeen.join("\n");
  for (const secret of [DUMMY_KEY, "SENTINEL-PROMPT", "SENTINEL-ERRBODY", "SIG-1", "dst_x", "Hello world", "partial"]) assert.ok(!all.includes(secret), `${secret} is not logged`);
  assert.ok(logs.length > 10); const fields = new Set(logs.flatMap(([, f]) => Object.keys(f)));
  assert.deepEqual([...fields].filter((f) => !["round", "messages", "tools", "status", "stop_reason", "tokens", "ms", "code", "retry_after"].includes(f)), [], "only whitelisted fields are ever logged");
});
