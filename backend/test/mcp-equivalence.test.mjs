import { NEEDS_APPROVAL } from "../src/tools.mjs";
// SUCCESSFUL external MCP execution, on the wire, and its equivalence with the internal bridge. The official MCP client SDK talks Streamable
// HTTP to the real app (createApp) on an ephemeral 127.0.0.1 port. Synthetic people, destinations and tokens (a locally generated
// signing key), temporary folder, in-memory switch stand-in: no real account, provider or egress exists here and no switch is on.
// The raw JSON-RPC request and response of every call are captured and asserted on (and printed as diagnostics as evidence).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app.mjs";
import { createSessionVerifier, createVerifier } from "../src/auth.mjs";
import { createToolBridge } from "../src/bridge.mjs";
import { createConsent } from "../src/consent.mjs";
import { minimizeResult } from "../src/content.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { Store } from "../src/store.mjs";
import { TOOL_REGISTRY, toolsOn } from "../src/tool-registry.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, sign } from "./helpers.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname !== "127.0.0.1") throw new Error(`test tried to reach ${hostname}`);
  return realFetch(input, init);
};

const CLIENT = "client_test";
const ALICE = { userId: "user_alice", orgId: "org_a" }, BOB = { userId: "user_bob", orgId: "org_b" };
const PRIVATE = ["private-path-xyz", "view=1", "alice-internal-note", "synthetic-alias", "board.alice.example.test", "Bob Secret Board"];

async function nexus(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-mcp-equiv-"));
  const store = new Store(join(dir, "store.json"));
  const hub = new SessionHub();
  let handler;
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  const origin = `http://127.0.0.1:${server.address().port}`, resource = `${origin}/mcp`;
  const x = { dir, store, hub, resource, origin, clients: [], wire: [], members: new Map([["user_alice|org_a", "orgmem_alice_1"], ["user_bob|org_b", "orgmem_bob_1"]]) };
  x.consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: { stamp: () => "synthetic", on: () => true } });
  handler = createApp({
    verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    verifySession: createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin, jwtKey: KEY.publicKey }),
    publishableKey: PK, issuer: ISSUER, resource, store, hub, consent: x.consent, isMember: async (u, o) => x.members.get(`${u}|${o}`) ?? null,
  });
  t.after(async () => { for (const c of x.clients) await c.close(); server.closeAllConnections(); await new Promise((ok) => server.close(ok)); rmSync(dir, { recursive: true, force: true }); });
  new Store(store.path).seed(ALICE.userId, ALICE.orgId); new Store(store.path).seed(BOB.userId, BOB.orgId);
  const s = new Store(store.path);
  assert.equal(s.createDestination(ALICE, { name: "Sales Board", url: "https://board.alice.example.test/private-path-xyz?view=1", description: "alice-internal-note", aliases: ["synthetic-alias"] }).ok, true);
  assert.equal(s.createDestination(BOB, { name: "Bob Secret Board", url: "https://board.bob.example.test/" }).ok, true);
  return x;
}

async function connect(x, who = ALICE, more = {}) {
  const bearer = sign(x.resource, { user: who.userId, org: who.orgId, ...more });
  const listening = Promise.withResolvers();
  const transport = new StreamableHTTPClientTransport(new URL(x.resource), {
    authProvider: { token: async () => bearer },
    fetch: async (url, init) => {
      const res = await fetch(url, init);
      if (init?.method === "GET") listening.resolve();
      if (typeof init?.body === "string" && /"tools\/call"/.test(init.body)) {
        const text = await res.clone().text();
        x.wire.push({ request: JSON.parse(init.body), status: res.status, response: text });
      }
      return res;
    },
  });
  const client = new Client({ name: "nexus-equivalence", version: "0.0.0" });
  await client.connect(transport);
  x.clients.push(client);
  await listening.promise;
  return client;
}
const grant = (x, who = ALICE, tiers = ["T0", "T1"]) => {
  const actor = { ...who, clientId: CLIENT, membershipId: x.members.get(`${who.userId}|${who.orgId}`) };
  for (const tier of tiers) assert.deepEqual(x.consent.grant(actor, { kind: "mcp", clientId: CLIENT, tier, revision: x.consent.describe(actor, "mcp", CLIENT).revision }), { ok: true });
  return actor;
};
const run = async (c, name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return { isError: r.isError === true, text: r.content?.[0]?.text ?? "" }; };
const leaks = (text) => PRIVATE.filter((p) => text.includes(p));

test("successful external calls on the wire: exact request and response, only registry-declared fields, nothing of another tenant", async (t) => {
  const x = await nexus(t);
  const c = await connect(x);
  grant(x);
  const list = await run(c, "destination_list"), status = await run(c, "nexus_status");
  assert.equal(list.isError, false); assert.equal(status.isError, false);
  const declared = (name) => Object.keys(TOOL_REGISTRY.find((e) => e.name === name).result.fields);
  const items = JSON.parse(list.text);
  assert.deepEqual(items.map((d) => d.name), ["Sales Board"]);
  assert.deepEqual(Object.keys(items[0]), declared("destination_list"));
  assert.match(items[0].id, /^dst_/);
  assert.deepEqual(Object.keys(JSON.parse(status.text)).filter((k) => !declared("nexus_status").includes(k)), []);
  assert.deepEqual(JSON.parse(status.text), { authenticated: true, workspace: JSON.parse(status.text).workspace, phoneApprovalRequired: true, approval: "nexus_mobile_app", browserLinkConnected: false, browserLinkCode: "no_active_session", connected: false, code: "no_active_session" });
  assert.match(JSON.parse(status.text).workspace, /^wsf_[0-9a-f]{16}$/);
  assert.equal(x.wire.length, 2);
  for (const w of x.wire) {
    assert.equal(w.status, 200);
    assert.deepEqual(leaks(w.response), [], "no private field and no other tenant on the wire");
    assert.ok(!/"url"|"host"|"aliases"|"description"|"ownerId"|"orgId"/.test(w.response));
    t.diagnostic(`WIRE ${JSON.stringify({ request: { method: w.request.method, params: w.request.params }, status: w.status, response: w.response.replace(/\s+/g, " ").slice(0, 400) })}`);
  }
});

test("external and internal execution enforce the same authorization and return the same minimal data", async (t) => {
  const x = await nexus(t);
  const c = await connect(x);
  const actor = grant(x);
  const person = { ...ALICE, scopes: [], role: "viewer" };
  let still = person;
  const bridge = createToolBridge({ actor: person, store: x.store, hub: x.hub, recheck: async () => still });
  // success: the external answer equals the internal answer cut by the same registry allowlist
  const external = JSON.parse((await run(c, "destination_list")).text);
  const internal = await bridge.call("destination_list", {});
  assert.equal(internal.ok, true);
  assert.deepEqual(external, minimizeResult("destination_list", internal).value);
  assert.ok(internal.value.every((d) => !JSON.stringify(d).includes("Bob")), "internal: own tenant only");
  // another tenant: the same person asking for it gets nothing, both ways
  assert.ok(!(await run(c, "destination_list")).text.includes("Bob Secret Board"));
  // unknown / not exposed: refused on both paths
  for (const name of ["create_dashboard", "whoami", "no_such_tool"]) {
    assert.equal((await run(c, name).catch((e) => ({ isError: true, text: String(e.message) }))).isError, true, `external ${name}`);
    assert.equal((await bridge.call(name, {})).error, "unknown_tool", `internal ${name}`);
  }
  assert.equal((await run(c, "destination_open", { destinationId: "dst_x" }).catch(() => ({ isError: true }))).isError, true, "navigation is not external");
  // membership removed: both paths stop
  x.members.delete("user_alice|org_a"); still = null;
  assert.equal((await run(c, "destination_list").catch(() => ({ isError: true }))).isError, true);
  assert.deepEqual(await bridge.call("destination_list", {}), { ok: false, error: "not_authorized" });
  assert.ok(actor);
});

test("refusals leak nothing: no other tenant, no private field, no token, no internal detail", async (t) => {
  const x = await nexus(t);
  const c = await connect(x);
  const refusals = [];
  refusals.push(await run(c, "destination_list"));                                   // no consent
  grant(x); x.consent.revoke({ ...ALICE, clientId: CLIENT, membershipId: "orgmem_alice_1" }, { kind: "mcp", clientId: CLIENT });
  refusals.push(await run(c, "destination_list"));                                   // revoked
  refusals.push(await run(c, "nexus_status", { extra: "Bob Secret Board" }).catch((e) => ({ isError: true, text: String(e.message) })));
  refusals.push(await run(c, "no_such_tool").catch((e) => ({ isError: true, text: String(e.message) })));
  for (const r of refusals) {
    assert.equal(r.isError, true);
    assert.deepEqual(leaks(r.text.replace("Bob Secret Board", "")), []);
    assert.ok(!/eyJ|sk_|Bearer|stack|\\n\s+at /i.test(r.text), "no token, key or stack");
  }
  assert.deepEqual(JSON.parse(refusals[0].text), { error: "consent_required", message: NEEDS_APPROVAL });
  assert.deepEqual(JSON.parse(refusals[1].text), { error: "consent_required", message: NEEDS_APPROVAL });
  for (const w of x.wire) assert.deepEqual(leaks(w.response), []);
});

test("another tenant's caller gets only its own data, and a token for the wrong organization cannot execute", async (t) => {
  const x = await nexus(t);
  const bob = await connect(x, BOB);
  grant(x, BOB);
  const mine = JSON.parse((await run(bob, "destination_list")).text);
  assert.deepEqual(mine.map((d) => d.name), ["Bob Secret Board"]);
  assert.ok(!JSON.stringify(mine).includes("Sales Board"));
  await assert.rejects(connect(x, { userId: "user_bob", orgId: "org_a" }), "a member of org_b naming org_a is refused before any tool exists");
  await assert.rejects(connect(x, ALICE, { claims: { exp: Math.floor(Date.now() / 1000) - 60 } }), "an expired token cannot connect");
});

test("client cancellation and later revocation stop execution; the next call needs a fresh grant", async (t) => {
  const x = await nexus(t);
  const c = await connect(x);
  const actor = grant(x);
  assert.equal((await run(c, "destination_list")).isError, false);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(c.callTool({ name: "destination_list", arguments: {} }, { signal: abort.signal }));
  assert.equal((await run(c, "destination_list")).isError, false, "an aborted request does not damage the session");
  x.consent.revoke(actor, { kind: "mcp", clientId: CLIENT });
  assert.deepEqual(JSON.parse((await run(c, "destination_list")).text), { error: "consent_required", message: NEEDS_APPROVAL });
  x.store.setRevoked(ALICE.userId, CLIENT, true);
  assert.equal((await run(c, "nexus_status").catch(() => ({ isError: true }))).isError, true);
});

test("what /mcp lists is exactly the registry's external surface, and none of it can write", async (t) => {
  const x = await nexus(t);
  const c = await connect(x);
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...toolsOn("mcp")].sort());
  for (const tool of tools) assert.ok(["read", "propose"].includes(TOOL_REGISTRY.find((e) => e.name === tool.name).access), `${tool.name} cannot write or approve`);
});
