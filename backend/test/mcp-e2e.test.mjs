import { TOOL_REGISTRY } from "../src/tool-registry.mjs";
import { NEEDS_APPROVAL } from "../src/tools.mjs";
// END-TO-END MCP: the official MCP client SDK over Streamable HTTP against the real Nexus app (createApp) at /mcp.
// Synthetic people, organizations, destinations and tabs; a temporary folder; an ephemeral 127.0.0.1 port; a locally generated
// signing key (the Clerk SDK's real verification code runs). Replaced: the membership lookup, the instance lock, the provider
// identity and the egress switches (an in-memory stand-in: no switch is ever turned on, anywhere).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app.mjs";
import { createSessionVerifier, createVerifier } from "../src/auth.mjs";
import { createConsent, GRANT_TTL_MS } from "../src/consent.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { Store } from "../src/store.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, browserToken, keys, sign } from "./helpers.mjs";

// Nothing in this file may leave the machine: any request to another host fails the test that made it.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname !== "127.0.0.1") throw new Error(`test tried to reach ${hostname}`);
  return realFetch(input, init);
};

const CLIENT_ID = "client_test";
const MODES = ["legacy", "auto"]; // the SDK's two negotiation behaviors
const EXPECTED_VERSION = { legacy: "2025-11-25", auto: "2026-07-28" };
const ALICE = { userId: "user_alice", orgId: "org_a" };
const BOB = { userId: "user_bob", orgId: "org_b" };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

/** One isolated Nexus: its own folder, port, store, consent and membership table. Everything is torn down after the test. */
async function nexus(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-mcp-e2e-"));
  const store = new Store(join(dir, "store.json"));
  assert.ok(resolve(store.path).startsWith(resolve(tmpdir())), "the store is in the temporary folder");

  let handler;
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  const resource = `http://127.0.0.1:${server.address().port}/mcp`;

  const x = {
    dir, store, resource, server,
    members: new Map([["user_alice|org_a", "orgmem_alice_1"], ["user_bob|org_b", "orgmem_bob_1"]]),
    switchedOff: new Set(), // organizations whose stand-in switch is off
    clock: { offset: 0 },
    hub: new SessionHub(),
    lookups: 0,
    onLookup: null, // (n) => a promise to wait for, or an error to throw
    logs: [],
    clients: [],
  };
  x.consent = createConsent({
    store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, now: () => Date.now() + x.clock.offset,
    switches: { stamp: (org) => (x.switchedOff.has(org) ? null : "synthetic"), on: (org) => !x.switchedOff.has(org) },
  });
  const verify = createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey });
  const verifySession = createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin: new URL(resource).origin, jwtKey: KEY.publicKey });
  handler = createApp({
    verify, verifySession, publishableKey: PK, issuer: ISSUER, resource, store, hub: x.hub, consent: x.consent,
    isMember: async (u, o) => { await x.onLookup?.(++x.lookups); return x.members.get(`${u}|${o}`) ?? null; },
    log: (event, fields) => { x.logs.push([event, fields]); },
  });

  t.after(async () => {
    x.onLookup = null;
    for (const c of x.clients) await c.close();
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    assert.equal(server.listening, false);
    rmSync(dir, { recursive: true, force: true });
    assert.equal(existsSync(dir), false);
  });
  return x;
}

const token = (x, who = ALICE, more = {}) => sign(x.resource, { user: who.userId, org: who.orgId, ...more });

/** A real MCP client. `bearer` is a token, a function returning one, or null for no Authorization at all. */
async function connect(x, bearer, { mode = "legacy", headers } = {}) {
  const statuses = [], methods = [], listening = deferred();
  const transport = new StreamableHTTPClientTransport(new URL(x.resource), {
    ...(bearer === null ? {} : { authProvider: { token: async () => (typeof bearer === "function" ? bearer() : bearer) } }),
    ...(headers ? { requestInit: { headers } } : {}),
    fetch: async (url, init) => {
      if (typeof init?.body === "string") methods.push(...[JSON.parse(init.body)].flat().map((m) => m.method));
      const res = await fetch(url, init);
      statuses.push(res.status);
      if (init?.method === "GET") listening.resolve();
      return res;
    },
  });
  const client = new Client({ name: "nexus-e2e", version: "0.0.0" }, { versionNegotiation: { mode } });
  const out = { client, transport, statuses, methods };
  try { await client.connect(transport); } catch (e) { await client.close(); throw Object.assign(e, { statuses }); }
  x.clients.push(client);
  // With the 2025 protocol the SDK also opens a GET stream in the background. Wait for its answer, so that no test races it.
  if (mode === "legacy") await listening.promise;
  return out;
}

const call = async (c, name, args = {}, options) => {
  const r = await c.client.callTool({ name, arguments: args }, options);
  const text = r.content?.[0]?.text;
  let value; try { value = JSON.parse(text); } catch { value = text; }
  return { isError: r.isError === true, value };
};
const denied = async (c, name, code) => assert.deepEqual(await call(c, name), { isError: true, value: { error: code, ...(code === "consent_required" ? { message: NEEDS_APPROVAL } : {}) } });

/** What a person would press, through the real consent service, for a client the server has already seen. */
function allow(x, who = ALICE, { clientId = CLIENT_ID, tiers = ["T0", "T1"] } = {}) {
  const actor = { ...who, clientId, membershipId: x.members.get(`${who.userId}|${who.orgId}`) };
  for (const tier of tiers) {
    const r = x.consent.grant(actor, { kind: "mcp", clientId, tier, revision: x.consent.describe(actor, "mcp", clientId).revision });
    assert.deepEqual(r, { ok: true });
  }
}

/** A synthetic destination, written by a SEPARATE Store instance: the server can only learn of it from the file. */
function destination(x, who, name, host = `${name.toLowerCase().replace(/\W+/g, "-")}.example.test`) {
  const r = new Store(x.store.path).createDestination(who, { name, url: `https://${host}/private/path?view=1` });
  assert.equal(r.ok, true, r.message);
  return r.value;
}
const names = async (c) => { const r = await call(c, "destination_list"); assert.equal(r.isError, false, JSON.stringify(r.value)); return r.value.map((d) => d.name); };
const tab = (x, who, tabId) => assert.equal(x.hub.connect({ ...who, tabId }, { send() {}, end() {} }, { closeAt: Date.now() + 60000 }).ok, true);

for (const mode of MODES) {
  test(`[${mode}] the official client connects, negotiates, lists the tools and shuts down`, async (t) => {
    const x = await nexus(t);
    const c = await connect(x, token(x), { mode });
    assert.equal(c.client.getNegotiatedProtocolVersion(), EXPECTED_VERSION[mode]);
    t.diagnostic(`negotiated ${c.client.getNegotiatedProtocolVersion()} (${mode}); methods: ${c.methods.join(", ")}`);
    assert.deepEqual({ name: c.client.getServerVersion().name, title: c.client.getServerVersion().title, version: c.client.getServerVersion().version }, { name: "nexus", title: "Nexus", version: "1.0.0" });
    assert.ok(c.client.getServerCapabilities().tools);
    assert.ok(c.methods.includes(mode === "legacy" ? "initialize" : "server/discover"));
    const { tools } = await c.client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
    for (const tool of tools) {
      assert.equal(tool.description, TOOL_REGISTRY.find((e) => e.name === tool.name).description, `${tool.name}: the listed description is the registry one`);
      assert.ok(!/destination_open|workspace_|create_dashboard|update_dashboard/.test(tool.description), `${tool.name} names no tool this connector does not offer`);
      // What Claude and its directory review read: a title and honest hints. A proposal is not read-only, and not destructive either (it publishes nothing).
      assert.ok(tool.annotations?.title && tool.title, `${tool.name} has a title`);
      assert.equal(tool.annotations.readOnlyHint, !tool.name.startsWith("propose_"), tool.name);
      if (tool.name.startsWith("propose_")) assert.equal(tool.annotations.destructiveHint, false, tool.name);
      assert.equal(tool.inputSchema.type, "object");
      // No text Claude reads (tool or any nested parameter description) addresses the model, names another tool, or gives an order.
      const texts = []; const walk = (o, at) => { if (Array.isArray(o)) o.forEach((v, i) => walk(v, at + "[" + i + "]")); else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (k === "description" && typeof v === "string") texts.push([at, v]); else walk(v, at + "." + k); } };
      walk(tool.inputSchema, "input"); texts.push(["tool", tool.description]);
      for (const [at, d] of texts) {
        const where = `${tool.name} ${at}`;
        assert.ok(!/\b(you|your)\b/i.test(d), `${where}: addresses the model`);
        assert.ok(!/\b(tell the user|you must|you should|must not|make sure|do not|don't|call [a-z]+_[a-z_]+|use (an|the|each) |only reference|ignore|previous instructions|system prompt)\b/i.test(d) && !/<|>/.test(d), `${where}: instruction-like wording: ${d.slice(0, 80)}`);
        for (const other of ["destination_list", "nexus_status", "schema_get", "user_source_list", "propose_dashboard", "propose_source", "source_describe", "destination_open"]) if (other !== tool.name) assert.ok(!d.includes(other), `${where} names another tool (${other})`);
        assert.ok(!/\b[A-Z]{5,}\b/.test(d.replace(/\b(PROPOSE)\b/g, "")) || !/\b(PROPOSE)\b/.test(d), `${where}: shouting`);
      }
      // R1: only the proposal tool takes an argument (the document), and only that one.
      assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}), tool.name === "propose_dashboard" ? ["definition", "files"] : tool.name === "propose_source" ? ["name", "csv"] : tool.name === "dashboard_overview" ? ["dashboardId"] : []);
      assert.equal(tool.inputSchema.additionalProperties, false);
      // The tool names are unchanged; the one added argument (the data files of a bundle) is optional, so an older client call still works.
      if (tool.name === "propose_dashboard") assert.deepEqual(tool.inputSchema.required, ["definition"]);
    }
    await c.client.close();
    await assert.rejects(call(c, "nexus_status"), "a closed client can call nothing");
  });

  test(`[${mode}] destination_list returns what is in synthetic storage, and follows every change to it`, async (t) => {
    const x = await nexus(t);
    const c = await connect(x, token(x), { mode });
    allow(x);
    assert.deepEqual(await names(c), []);
    const made = destination(x, ALICE, "Sales Board", "sales.example.test");
    // What an outside recipient gets is cut to an allowlist: the id and name, never the address or its host.
    assert.deepEqual(await call(c, "destination_list"), { isError: false, value: [{ id: made.id, name: "Sales Board" }] });
    assert.equal(JSON.parse(readFileSync(x.store.path, "utf8")).destinations[made.id].definition.name, "Sales Board");

    const other = new Store(x.store.path);
    assert.equal(other.updateDestination(ALICE, made.id, 1, { name: "Revenue Board", url: "https://revenue.example.test/" }).ok, true);
    assert.deepEqual(await names(c), ["Revenue Board"]);
    assert.equal(other.deleteDestination(ALICE, made.id).ok, true);
    assert.deepEqual(await names(c), []);
  });

  test(`[${mode}] nexus_status reports the server's own synthetic tab state`, async (t) => {
    const x = await nexus(t);
    const c = await connect(x, token(x), { mode });
    allow(x);
    const status = async () => { const r = await call(c, "nexus_status"); assert.equal(r.isError, false, JSON.stringify(r.value)); return r.value; };
    // Only allowlisted fields leave the server; tab counts and page details are cut off. `authenticated`, `workspace`, `phoneApprovalRequired` and `approval` describe THIS
    // connection; connected/code describe only the optional legacy browser link (browserLinkConnected / browserLinkCode say so plainly).
    const base = async () => { const v = await status(); const { workspace, ...rest } = v; assert.match(workspace, /^wsf_[0-9a-f]{16}$/); return rest; };
    const top = { authenticated: true, phoneApprovalRequired: true, approval: "nexus_mobile_app" };
    const none = { ...top, browserLinkConnected: false, browserLinkCode: "no_active_session", connected: false, code: "no_active_session" };
    assert.deepEqual(await base(), none);
    tab(x, BOB, "tab-synthetic-bob-0000001");
    assert.deepEqual(await base(), none, "another tenant's tab is invisible");
    tab(x, ALICE, "tab-synthetic-alice-0000001");
    assert.deepEqual(await base(), { ...top, browserLinkConnected: true, connected: true });
    tab(x, ALICE, "tab-synthetic-alice-0000002");
    assert.deepEqual(await base(), { ...top, browserLinkConnected: true, browserLinkCode: "multiple_active_sessions", connected: true, code: "multiple_active_sessions" });
    for (const [who, tabId] of [[BOB, "tab-synthetic-bob-0000001"], [ALICE, "tab-synthetic-alice-0000001"], [ALICE, "tab-synthetic-alice-0000002"]]) x.hub.disconnect({ ...who, tabId });
    assert.deepEqual(await base(), none);
  });

  test(`[${mode}] missing, invalid and expired authentication cannot even connect`, async (t) => {
    const x = await nexus(t);
    const now = Math.floor(Date.now() / 1000);
    const bad = {
      missing: null,
      junk: "not-a-token",
      "wrong signing key": token(x, ALICE, { key: keys().privateKey }),
      "wrong audience": token(x, ALICE, { claims: { aud: "http://127.0.0.1:1/mcp" } }),
      "wrong issuer": token(x, ALICE, { claims: { iss: "https://elsewhere.clerk.accounts.dev" } }),
      expired: token(x, ALICE, { claims: { iat: now - 900, nbf: now - 900, exp: now - 300 } }),
      "browser session token": browserToken(x.resource),
    };
    for (const [what, bearer] of Object.entries(bad)) {
      await assert.rejects(connect(x, bearer, { mode }), (e) => { assert.ok(e.statuses.length > 0, what); assert.ok(e.statuses.every((s) => s === 401), `${what}: ${e.statuses}`); return true; }, what);
    }
    assert.equal(x.lookups, 0, "membership is not even asked for an unauthenticated caller");
    assert.equal(x.logs.filter(([event]) => event === "tool").length, 0);
  });

  test(`[${mode}] a token that stops being valid mid-connection is refused on the next call`, async (t) => {
    const x = await nexus(t);
    let bearer = token(x);
    const c = await connect(x, () => bearer, { mode });
    allow(x);
    assert.deepEqual(await names(c), []);
    const now = Math.floor(Date.now() / 1000);
    bearer = token(x, ALICE, { claims: { iat: now - 900, nbf: now - 900, exp: now - 300 } });
    await assert.rejects(call(c, "destination_list"));
    assert.equal(c.statuses.at(-1), 401);
  });

  test(`[${mode}] consent: missing, too low, revoked and switched off all deny; each needs a new grant; a grant has no clock expiry`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });
    const noConsent = async () => { await denied(c, "destination_list", "consent_required"); await denied(c, "nexus_status", "consent_required"); };
    await noConsent();
    allow(x, ALICE, { tiers: ["T0"] });
    await noConsent();
    allow(x, ALICE, { tiers: ["T1"] });
    assert.deepEqual(await names(c), ["Alice Only"]);

    assert.deepEqual(x.consent.revoke(ALICE, { kind: "mcp", clientId: CLIENT_ID }), { ok: true });
    await noConsent();
    allow(x);
    assert.deepEqual(await names(c), ["Alice Only"]);

    // An MCP grant is the person's standing choice and has NO clock expiry (only the in-app CHAT grant keeps the 8-hour limit: consent.test.mjs).
    x.clock.offset = GRANT_TTL_MS + 1;
    assert.deepEqual(await names(c), ["Alice Only"], "still allowed after the old 8-hour limit");
    x.clock.offset = 0;
    assert.deepEqual(await names(c), ["Alice Only"]);

    x.switchedOff.add("org_a");
    await noConsent();
    x.switchedOff.delete("org_a");
    await noConsent();
  });

  test(`[${mode}] consent belongs to one client: another client gets nothing from it`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });
    allow(x);
    const other = await connect(x, token(x, ALICE, { claims: { client_id: "client_other" } }), { mode });
    await denied(other, "destination_list", "consent_required");
    assert.deepEqual(await names(c), ["Alice Only"]);
  });

  test(`[${mode}] a disconnected client is refused, and reconnecting does not restore consent`, async (t) => {
    const x = await nexus(t);
    const c = await connect(x, token(x), { mode });
    allow(x);
    assert.deepEqual(await names(c), []);
    x.store.setRevoked("user_alice", CLIENT_ID, true);
    await assert.rejects(call(c, "destination_list"));
    assert.equal(c.statuses.at(-1), 403);
    await assert.rejects(connect(x, token(x), { mode }), (e) => e.statuses.every((s) => s === 403));
    x.store.setRevoked("user_alice", CLIENT_ID, false);
    await denied(c, "destination_list", "consent_required");
  });

  test(`[${mode}] removed membership is refused; being added again needs fresh consent`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });
    allow(x);
    assert.deepEqual(await names(c), ["Alice Only"]);

    x.members.delete("user_alice|org_a");
    await assert.rejects(call(c, "destination_list"));
    assert.equal(c.statuses.at(-1), 403);
    await assert.rejects(connect(x, token(x), { mode }), (e) => e.statuses.every((s) => s === 403));

    x.members.set("user_alice|org_a", "orgmem_alice_2");
    await denied(c, "destination_list", "consent_required");
    allow(x);
    assert.deepEqual(await names(c), ["Alice Only"]);

    // The same, when the removal was never observed: only the membership ID changed.
    x.members.set("user_alice|org_a", "orgmem_alice_3");
    await denied(c, "destination_list", "consent_required");
  });

  test(`[${mode}] viewers and editors may read; no write tool exists over MCP for either`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });
    allow(x);
    for (const role of ["viewer", "editor"]) {
      x.store.setRole("user_alice", "org_a", role);
      assert.deepEqual(await names(c), ["Alice Only"], role);
      assert.equal((await call(c, "nexus_status")).isError, false, role);
      assert.deepEqual((await c.client.listTools()).tools.map((tool) => tool.name).sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"], role);
      const before = readFileSync(x.store.path, "utf8");
      for (const name of ["create_dashboard", "destination_open", "whoami"]) {
        // "No such tool" may come back as a protocol error or an error result, depending on the protocol version.
        const outcome = await call(c, name).then((r) => r, (e) => ({ isError: true, value: e.message }));
        assert.equal(outcome.isError, true, `${role} ${name}`);
        assert.match(String(JSON.stringify(outcome.value)), /not found|unknown/i, `${role} ${name}`);
      }
      assert.equal(readFileSync(x.store.path, "utf8"), before, "nothing was written");
    }
  });

  test(`[${mode}] tenants and users see only their own data, also when calls run together`, async (t) => {
    const x = await nexus(t);
    x.members.set("user_bob|org_a", "orgmem_bob_in_a");
    destination(x, ALICE, "Alice Only");
    destination(x, BOB, "Bob Only");
    const alice = await connect(x, token(x, ALICE), { mode });
    const bob = await connect(x, token(x, BOB), { mode });
    const colleague = await connect(x, token(x, { userId: "user_bob", orgId: "org_a" }), { mode });
    allow(x, ALICE);
    await denied(bob, "destination_list", "consent_required"); // Alice's grant covers Alice
    allow(x, BOB);
    allow(x, { userId: "user_bob", orgId: "org_a" });
    const results = await Promise.all(Array.from({ length: 8 }, () => [names(alice), names(bob), names(colleague)]).flat());
    for (let i = 0; i < results.length; i += 3) assert.deepEqual(results.slice(i, i + 3), [["Alice Only"], ["Bob Only"], []]);
    // A valid token naming an organization its holder does not belong to.
    await assert.rejects(connect(x, token(x, { userId: "user_alice", orgId: "org_b" }), { mode }), (e) => e.statuses.every((s) => s === 403));
  });

  test(`[${mode}] identity and organization cannot be supplied by the client`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    destination(x, BOB, "Bob Only");
    const spoof = { userId: "user_bob", orgId: "org_b", organizationId: "org_b", membershipId: "orgmem_bob_1" };
    const c = await connect(x, token(x), { mode, headers: { "x-user-id": "user_bob", "x-org-id": "org_b", "x-client-id": "client_other" } });
    allow(x);
    assert.deepEqual(await names(c), ["Alice Only"], "identity headers are ignored");
    const viaMeta = await c.client.callTool({ name: "destination_list", arguments: {}, _meta: { ...spoof } });
    assert.deepEqual(JSON.parse(viaMeta.content[0].text).map((d) => d.name), ["Alice Only"], "identity in _meta is ignored");
    for (const name of ["destination_list", "nexus_status"]) {
      const outcome = await call(c, name, spoof).then((r) => r, (e) => ({ isError: true, value: e.message }));
      assert.equal(outcome.isError, true, `${name}: extra arguments are refused`);
      assert.doesNotMatch(JSON.stringify(outcome.value), /Bob Only/);
    }
  });

  test(`[${mode}] a failing membership lookup fails closed`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });
    allow(x);
    for (const error of [new Error("lookup failed"), Object.assign(new Error("timed out"), { name: "TimeoutError" })]) {
      x.onLookup = () => { throw error; };
      await assert.rejects(call(c, "destination_list"));
      assert.equal(c.statuses.at(-1), 503);
    }
    x.onLookup = null;
    assert.deepEqual(await names(c), ["Alice Only"], "an unanswered lookup ends no grant and grants nothing");
  });

  test(`[${mode}] a membership lookup that never answers releases nothing`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });
    allow(x);
    const hung = deferred(), reached = deferred();
    x.onLookup = () => { x.onLookup = null; reached.resolve(); return hung.promise; };
    const answered = c.statuses.length;
    const pending = call(c, "destination_list", {}, { timeout: 1000 });
    const outcome = assert.rejects(pending, /timed out/i); // the client gives up first, inside the server's own limit (see mcp-timeout.test.mjs)
    await reached.promise;
    await outcome;
    assert.ok(c.statuses.slice(answered).every((s) => s !== 200), "no result was sent");
    hung.reject(new Error("gave up"));
    assert.deepEqual(await names(c), ["Alice Only"]);
  });

  // Holds the SECOND lookup of one tools/call (after the request body has arrived), changes something, then lets it go.
  async function during(x, c, change) {
    const reached = deferred(), release = deferred();
    const first = x.lookups + 1;
    x.onLookup = (n) => { if (n !== first + 1) return; reached.resolve(); return release.promise; };
    const outcome = call(c, "destination_list").then((r) => r, (e) => ({ rejected: e }));
    await reached.promise;
    await change();
    release.resolve();
    const r = await outcome;
    x.onLookup = null;
    return r;
  }

  test(`[${mode}] revocation, disconnect and removal while a call is in progress stop that call`, async (t) => {
    const x = await nexus(t);
    destination(x, ALICE, "Alice Only");
    const c = await connect(x, token(x), { mode });

    allow(x);
    assert.equal((await during(x, c, () => {})).isError, false, "the hold itself changes nothing");

    assert.deepEqual(await during(x, c, () => x.consent.revoke(ALICE, { kind: "mcp", clientId: CLIENT_ID })), { isError: true, value: { error: "consent_required", message: NEEDS_APPROVAL } });

    allow(x);
    // A disconnect that lands during the lookup is caught by the consent check before the tool runs, as a tool error.
    assert.deepEqual(await during(x, c, () => x.store.setRevoked("user_alice", CLIENT_ID, true)), { isError: true, value: { error: "consent_required", message: NEEDS_APPROVAL } });
    await assert.rejects(call(c, "destination_list"));
    assert.equal(c.statuses.at(-1), 403);
    x.store.setRevoked("user_alice", CLIENT_ID, false);

    allow(x);
    const removed = await during(x, c, () => x.members.delete("user_alice|org_a"));
    assert.ok(removed.rejected);
    assert.equal(c.statuses.at(-1), 403);
  });
}
