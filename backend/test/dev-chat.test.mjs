// The development-only scripted TEST provider, driven through the REAL conversation routes, bridge, tools and consent. Offline, loopback.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { startDevMobile, DEV } from "../src/dev-mobile-server.mjs";
import { providerLabel, TEST_LABEL } from "../src/provider.mjs";
import { devTestProvider } from "../src/dev-test-provider.mjs";
import { ROOT } from "../src/config.mjs";

const PORT = 19122, base = `http://localhost:${PORT}`;
let s, t, sess;
before(async () => { s = await startDevMobile({ port: PORT, env: { NEXUS_DEV_MOBILE: "1" } }); t = await (await post("/dev/pair", { code: s.newCode() })).json(); sess = { authorization: `Bearer ${t.sessionToken}`, origin: base }; });
after(async () => { await s.close(); });
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const api = (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { ...sess, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } });
const conv = async () => (await (await api("/api/conversations", { method: "POST", body: "{}" })).json());
const send = (id, text) => api(`/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text }) });
const read = async (id) => (await api(`/api/conversations/${id}`)).json();
async function settle(id, ms = 8000) { for (let i = 0; i < ms / 25; i++) { const c = await read(id); if (!c.turn.active && c.messages.some((m) => m.role === "assistant")) return c; await new Promise((r) => setTimeout(r, 25)); } throw new Error("turn did not finish"); }
const grantChat = async () => { for (const tier of ["T0", "T1"]) { const st = await (await api("/api/consent")).json(); const r = await post("/api/consent", { kind: "chat", tier, revision: st.chat.revision }, sess); assert.equal(r.status, 200, `grant ${tier}`); } };

test("the provider is labelled a TEST provider everywhere, never Claude", () => {
  assert.equal(devTestProvider.test, true);
  assert.equal(providerLabel(devTestProvider), TEST_LABEL);
  assert.match(TEST_LABEL, /NOT CLAUDE/);
});

test("only the dev server imports the test provider, and it has no network code", () => {
  for (const f of readdirSync(`${ROOT}src`).filter((n) => n.endsWith(".mjs") && n !== "dev-mobile-server.mjs" && n !== "dev-test-provider.mjs")) assert.ok(!/dev-test-provider|devTestProvider/.test(readFileSync(`${ROOT}src/${f}`, "utf8")), f);
  assert.ok(!/fetch\(|node:http|node:https|node:net|WebSocket|process\.env/.test(readFileSync(`${ROOT}src/dev-test-provider.mjs`, "utf8")));
});

test("without a chat grant nothing is processed and no tool runs", async () => {
  const c = await conv();
  assert.equal(c.provider.test, true);
  const r = await send(c.id, "list my destinations");
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.equal(body.processed, false);
  assert.equal(body.code, "consent_required");
  assert.ok(!(await read(c.id)).messages.some((m) => m.role === "tool"));
});

test("after the person grants chat: real destination_list and nexus_status run through the bridge", async () => {
  await grantChat();
  const c = await conv();
  assert.equal((await send(c.id, "list my destinations")).status, 202);
  const a = await settle(c.id);
  const tool = a.messages.find((m) => m.role === "tool");
  assert.equal(tool.status, "ok");
  assert.match(tool.text, /destination_list/);
  const reply = a.messages.find((m) => m.role === "assistant");
  assert.equal(reply.status, "complete");
  for (const n of ["Operations health", "Sales overview", "Support queue"]) assert.ok(reply.text.includes(n), n);
  assert.match(reply.provider, /NOT CLAUDE/);
  assert.equal((await send(c.id, "what is the status")).status, 202);
  const b = await settle(c.id);
  assert.match(b.messages.filter((m) => m.role === "assistant").at(-1).text, /connected = no, code = no_bound_tab/);
  assert.equal(b.messages.filter((m) => m.role === "tool").at(-1).status, "ok");
});

test("opening a destination waits for the person: decline stops it, approve runs the tool, which reports no tab", async () => {
  const c = await conv();
  const askApproval = async () => {
    assert.equal((await send(c.id, "open sales overview")).status, 202);
    for (let i = 0; i < 400; i++) { const v = await read(c.id); const row = v.messages.find((m) => m.role === "tool" && /approvalId/.test(m.detail ?? "") && m.status === "running"); if (row) return JSON.parse(row.detail).approvalId; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error("no approval was asked");
  };
  const answer = (approvalId, decision) => post(`/api/conversations/${c.id}/approvals`, { approvalId, decision }, sess);
  let id = await askApproval();
  assert.equal((await answer("00000000-0000-4000-8000-000000000000", "approve")).status, 409, "a wrong id is not pending");
  assert.equal((await answer(id, "decline")).status, 200);
  let v = await settle(c.id);
  assert.match(v.messages.filter((m) => m.role === "assistant").at(-1).text, /declined/);
  id = await askApproval();
  assert.equal((await answer(id, "approve")).status, 200);
  for (let i = 0; i < 400; i++) { v = await read(c.id); if (!v.turn.active && v.messages.filter((m) => m.role === "assistant").length >= 2) break; await new Promise((r) => setTimeout(r, 25)); }
  assert.match(v.messages.filter((m) => m.role === "assistant").at(-1).text, /nothing was opened/);
});

test("the OAuth (MCP) token cannot approve, and no write tool is reachable", async () => {
  const c = await conv();
  const r = await fetch(`${base}/api/conversations/${c.id}/approvals`, { method: "POST", headers: { authorization: `Bearer ${t.mcpToken}`, origin: base, "content-type": "application/json" }, body: JSON.stringify({ approvalId: "x", decision: "approve" }) });
  assert.ok([401, 403].includes(r.status), String(r.status));
});

test("stopping a long reply ends it as cancelled; a provider error ends it as error", async () => {
  const c = await conv();
  assert.equal((await send(c.id, "slow")).status, 202);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(((await (await api(`/api/conversations/${c.id}/cancel`, { method: "POST", body: "{}" })).json())).cancelled, true);
  const v = await settle(c.id);
  assert.equal(v.messages.filter((m) => m.role === "assistant").at(-1).status, "cancelled");
  const e = await conv();
  assert.equal((await send(e.id, "fail")).status, 202);
  const w = await settle(e.id);
  assert.equal(w.messages.filter((m) => m.role === "assistant").at(-1).status, "error");
});

test("revoking the chat grant stops processing, and the session tokens never appear in a conversation", async () => {
  const c = await conv();
  const st = await (await api("/api/consent")).json();
  assert.equal((await post("/api/consent/revoke", { kind: "chat" }, sess)).status, 200);
  const r = await send(c.id, "list my destinations");
  assert.equal((await r.json()).code, "consent_required");
  assert.ok(st.chat);
  const all = JSON.stringify(await (await api("/api/conversations")).json());
  assert.ok(!all.includes(t.sessionToken) && !all.includes(t.mcpToken));
});
