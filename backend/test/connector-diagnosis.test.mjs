import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseConnector } from "../src/connector-diagnosis.mjs";

const origin = "https://nexus.example";
const good = { origin, dns: "ok", metadata: { status: 200, body: { resource: `${origin}/mcp`, authorization_servers: ["https://issuer.example"] } }, mcp: { status: 401, wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` } };

test("a healthy connector URL passes every step", () => {
  const r = diagnoseConnector(good);
  assert.equal(r.ok, true);
  assert.equal(r.steps.length, 4);
});
test("a retired tunnel hostname fails at dns and says what to update", () => {
  const r = diagnoseConnector({ ...good, dns: "fail", metadata: null, mcp: null });
  assert.equal(r.failing, "dns");
  assert.match(r.steps[0].detail, /new address/);
});
test("nothing serving: fails at metadata", () => assert.equal(diagnoseConnector({ ...good, metadata: { status: 530, body: null } }).failing, "protected-resource-metadata"));
test("origin mismatch (wrong NEXUS_PUBLIC_ORIGIN) is named, not accepted", () => {
  const r = diagnoseConnector({ ...good, metadata: { status: 200, body: { resource: "https://other.example/mcp", authorization_servers: ["https://issuer.example"] } } });
  assert.equal(r.failing, "resource-matches-url");
});
test("an http issuer, or none, or two, is rejected", () => {
  for (const as of [["http://i.example"], [], ["https://a.example", "https://b.example"]]) assert.equal(diagnoseConnector({ ...good, metadata: { status: 200, body: { resource: `${origin}/mcp`, authorization_servers: as } } }).failing, "authorization-server");
});
test("an unauthenticated /mcp that does not challenge with resource_metadata is a failure", () => {
  assert.equal(diagnoseConnector({ ...good, mcp: { status: 200, wwwAuthenticate: "" } }).failing, "challenge");
  assert.equal(diagnoseConnector({ ...good, mcp: { status: 401, wwwAuthenticate: "Bearer" } }).failing, "challenge");
});
