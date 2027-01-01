// Sharing with an outside AI, chosen in the mobile app. The same rules as the browser route, proved on the real server stack:
// only the signed-in person, only their own workspace, only a client that has actually called, operator switch required, no Origin.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B } from "./tenants.mjs";
import { tenants } from "./tenants.mjs";
import { enableOrg, sign, tool } from "./helpers.mjs";

const AUD = "nexus-mobile-native-app", CLAUDE = "https://claude.example/oauth/client.json";
let s;
const native = (t) => sign(AUD, { user: t.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: t.org, scope: undefined, client_id: undefined, sid: `sess_${t.user}` } });
const mcp = (t) => sign(s.resource, { user: t.user, org: t.org, claims: { client_id: CLAUDE } });
const call = async (token, method, path, body, headers = {}) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json };
};
const P = "/api/mobile/v1/consent";
before(async () => { s = await tenants(19151, { nativeAudience: AUD }); });
after(() => s.close());

test("mobile consent: nothing until the client has called, nothing until the operator allows the organization, then T0 then T1, scoped to this person only", async () => {
  const a = native(A), b = native(B);
  assert.equal((await call(null, "GET", P)).status, 401);
  assert.equal((await call(a, "GET", P, undefined, { origin: "http://evil.example" })).status, 403); // a browser page never reaches this surface
  assert.deepEqual((await call(a, "GET", P)).json.mcp, []); // Claude has not called yet: there is nothing to allow
  assert.equal((await tool(s.resource, mcp(A), "nexus_status")).error?.includes("consent_required"), true); // this call is what makes the client known
  const list = (await call(a, "GET", P)).json;
  assert.equal(list.organizationEnabled, false);
  assert.equal(list.mcp.length, 1); assert.equal(list.mcp[0].clientId, CLAUDE); assert.equal(list.mcp[0].active, false);
  const grant = (tok, tier, revision) => call(tok, "POST", P, { kind: "mcp", clientId: CLAUDE, tier, revision });
  assert.equal((await grant(a, "T0", list.mcp[0].revision)).json.error, "organization_off"); // the operator's switch is not the user's to flip
  enableOrg(s.consent, A.org); // operator action, outside the app
  assert.equal((await call(b, "GET", P)).json.organizationEnabled, false); // only A's organization
  assert.deepEqual((await call(b, "GET", P)).json.mcp, []); // B sees nothing of A's connection
  assert.equal((await grant(b, "T0", 0)).status, 404); // and cannot grant it
  assert.equal((await grant(a, "T1", list.mcp[0].revision)).json.error, "t0_required");
  const t0 = await grant(a, "T0", list.mcp[0].revision); assert.equal(t0.status, 200);
  const rev = t0.json.mcp[0].revision;
  assert.equal((await grant(a, "T1", rev)).status, 200);
  const status = await tool(s.resource, mcp(A), "nexus_status"); assert.equal(status.error, undefined);
  assert.equal((await tool(s.resource, mcp(B), "nexus_status")).error?.includes("consent_required"), true); // B stays refused
  const after1 = (await call(a, "GET", P)).json.mcp[0];
  assert.equal(after1.active, true); assert.equal(after1.tier, "T1");
  assert.equal((await call(a, "POST", `${P}/revoke`, { kind: "mcp", clientId: CLAUDE })).status, 200);
  assert.equal((await tool(s.resource, mcp(A), "nexus_status")).error?.includes("consent_required"), true);
  assert.equal((await call(a, "POST", P, { kind: "mcp", clientId: CLAUDE, tier: "T0", revision: 0, extra: 1 })).status, 400); // unknown fields refused
});
