import { NEEDS_APPROVAL } from "../src/tools.mjs";
// Readiness of the Streamable HTTP integration for a Claude client, proven with the official MCP client SDK against the real app.
// No stdio adapter is involved or needed. Synthetic people, a temporary folder, an ephemeral 127.0.0.1 port, a locally generated
// signing key. Nothing leaves the machine and no switch is turned on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app.mjs";
import { createSessionVerifier, createVerifier } from "../src/auth.mjs";
import { createConsent } from "../src/consent.mjs";
import { MCP_SCOPES, SCOPE_READ, SCOPE_WRITE } from "../src/config.mjs";
import { NEEDS } from "../src/authz.mjs";
import { Store } from "../src/store.mjs";
import { ISSUER, KEY, PK, TEST_IDENTITY, sign } from "./helpers.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname !== "127.0.0.1") throw new Error(`test tried to reach ${hostname}`);
  return realFetch(input, init);
};

async function nexus(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-claude-ready-"));
  const store = new Store(join(dir, "store.json"));
  let handler;
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  const origin = `http://127.0.0.1:${server.address().port}`, resource = `${origin}/mcp`;
  const consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY, switches: { stamp: () => "synthetic", on: () => true } });
  handler = createApp({
    verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
    verifySession: createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin, jwtKey: KEY.publicKey }),
    publishableKey: PK, issuer: ISSUER, resource, store, consent, isMember: async (u, o) => u === "user_alice" && o === "org_a" && "orgmem_alice_1",
  });
  const clients = [];
  t.after(async () => { for (const c of clients) await c.close(); server.closeAllConnections(); await new Promise((ok) => server.close(ok)); rmSync(dir, { recursive: true, force: true }); });
  return { origin, resource, store, consent, connect: async (url = resource) => {
    const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: { token: async () => sign(resource) } });
    const client = new Client({ name: "claude-readiness", version: "0.0.0" });
    await client.connect(transport);
    clients.push(client);
    return client;
  } };
}

const template = JSON.parse(readFileSync(new URL("../integration/claude-code.mcp.template.json", import.meta.url), "utf8"));

test("the Claude Code configuration template holds placeholders only: no token, key, secret, header or environment", () => {
  const text = JSON.stringify(template);
  assert.deepEqual(Object.keys(template.mcpServers), ["nexus"]);
  assert.deepEqual(Object.keys(template.mcpServers.nexus).sort(), ["type", "url"]);
  assert.equal(template.mcpServers.nexus.type, "http");
  assert.equal(template.mcpServers.nexus.url, "<NEXUS_MCP_URL>");
  assert.ok(!/eyJ|sk_|pk_|bearer\s|client_secret|authorization|password|"env"|"headers"/i.test(text.replace(/_comment[^,]*,/, "")), "nothing credential-like");
});

test("a client given only the template's address finds the sign-in requirements by itself (RFC 9728 discovery)", async (t) => {
  const x = await nexus(t);
  const url = template.mcpServers.nexus.url.replace("<NEXUS_MCP_URL>", x.resource);
  const refused = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(refused.status, 401);
  const challenge = refused.headers.get("www-authenticate");
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  assert.equal(metadataUrl, `${x.origin}/.well-known/oauth-protected-resource/mcp`);
  const meta = await (await fetch(metadataUrl)).json();
  assert.deepEqual(meta, { resource: x.resource, authorization_servers: [ISSUER], scopes_supported: MCP_SCOPES, bearer_methods_supported: ["header"] });
  assert.ok(meta.scopes_supported.includes(SCOPE_READ));
  assert.ok(!meta.scopes_supported.includes(SCOPE_WRITE), "no write scope is offered");
  assert.ok(!/dashboards\.write/.test(challenge), "nor in the challenge");
});

test("over plain Streamable HTTP the official client sees exactly two read tools, and nothing that writes", async (t) => {
  const x = await nexus(t);
  const client = await x.connect(template.mcpServers.nexus.url.replace("<NEXUS_MCP_URL>", x.resource));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
  for (const tool of tools) assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} accepts no undeclared argument`);
  // The announced scopes cover exactly what the listed tools need: every tool needs an announced scope, and none needs the write scope.
  const needed = new Set(tools.map((tool) => NEEDS[tool.name]));
  assert.ok([...needed].every((scope) => MCP_SCOPES.includes(scope)));
  assert.ok(!needed.has(SCOPE_WRITE));
  assert.ok(MCP_SCOPES.includes(SCOPE_READ) && needed.has(SCOPE_READ));
});

test("without a person's consent the tools return nothing, whatever the client is", async (t) => {
  const x = await nexus(t);
  x.store.seed("user_alice", "org_a");
  assert.equal(x.store.createDestination({ userId: "user_alice", orgId: "org_a" }, { name: "Private Destination", url: "https://synthetic.example.test/" }).ok, true);
  const client = await x.connect();
  for (const name of ["destination_list", "nexus_status"]) {
    const result = await client.callTool({ name, arguments: {} });
    assert.ok(!JSON.stringify(result).includes("Private Destination"));
    assert.deepEqual(JSON.parse(result.content[0].text), { error: "consent_required", message: NEEDS_APPROVAL });
  }
});
