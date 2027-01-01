// The customer's own workspace sharing switch (phone app). Offline: synthetic tenants, temporary store and switch file; no real provider, no live service.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { A, B, VIEWER, COLLEAGUE, tenants } from "./tenants.mjs";
import { memberId, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { createSwitches } from "../src/switches.mjs";
import { SHARING_ACK } from "../src/app.mjs";

const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_sharing_test", S = "/api/mobile/v1/sharing";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
};
const dir = () => dirname(s.store.path);
const audit = () => readFileSync(join(dir(), "consent-audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const switchFile = () => join(dir(), "egress-switches.json");
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const grantT1 = (t) => {
  const who = { userId: t.user, orgId: t.org, clientId: CLAUDE, membershipId: memberId(t.user, t.org) };
  s.consent.mcpGuard({ userId: t.user, orgId: t.org, clientId: CLAUDE });
  for (const tier of ["T0", "T1"]) assert.equal(s.consent.grant(who, { kind: "mcp", clientId: CLAUDE, tier, revision: s.consent.describe(who, "mcp", CLAUDE).revision }).ok, true);
};
before(async () => {
  s = await tenants(19291, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource);
  // Each customer's own workspace (what first sign-in records), and the operator's global kill switch ON. No workspace switch is on.
  for (const t of [A, B]) s.store.adoptWorkspace(t.user, t.org);
  assert.equal(s.consent.switches.setGlobal(true), true);
});
after(() => s.close());

test("a new workspace is OFF by default, and the owner is told so", async () => {
  const r = await call(phone(A), "GET", S);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { enabled: false, mode: "off", active: false, available: true, canChange: true });
  assert.equal(s.consent.switches.on(A.org), false);
  assert.equal((await call(phone(B), "GET", S)).json.enabled, false);
});

test("enabling needs the explicit confirmation; then it is a standing authorization with no expiry", async () => {
  for (const body of [{}, { acknowledge: "yes" }, { acknowledge: true }]) { const r = await call(phone(A), "POST", `${S}/enable`, body); assert.equal(r.status, 400, JSON.stringify(body)); }
  assert.equal((await call(phone(A), "POST", `${S}/enable`, { acknowledge: SHARING_ACK, orgId: B.org })).status, 400, "no client-named workspace is accepted");
  assert.equal(s.consent.switches.on(A.org), false, "nothing changed yet");
  const r = await call(phone(A), "POST", `${S}/enable`, { acknowledge: SHARING_ACK });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { enabled: true, mode: "standing", active: true, available: true, canChange: true });
  assert.equal(r.json.expiresAt, undefined);
  const entry = JSON.parse(readFileSync(switchFile(), "utf8")).orgs[A.org];
  assert.deepEqual(Object.keys(entry).sort(), ["enabledAt", "mode", "stamp"], "standing: no expiry field at all");
});

test("user A cannot change user B's switch, and B stays off", async () => {
  assert.equal((await call(phone(B), "GET", S)).json.enabled, false);
  assert.equal(s.consent.switches.on(B.org), false);
  // A's token names A's workspace only; there is no way to name B's.
  const r = await call(phone(A), "POST", `${S}/disable`, { orgId: B.org });
  assert.equal(r.status, 400);
  assert.equal(s.consent.switches.on(A.org), true, "A's own switch is untouched by the refused request");
});

test("unauthorized people cannot enable or disable: a viewer, a non-owner colleague, a Claude token, no token", async () => {
  const cases = [["viewer", phone(VIEWER)], ["colleague (editor, not the owner)", phone(COLLEAGUE)], ["claude token", claude(A)], ["anonymous", null]];
  for (const action of ["enable", "disable"]) for (const [label, token] of cases) {
    const r = await call(token, "POST", `${S}/${action}`, action === "enable" ? { acknowledge: SHARING_ACK } : {});
    assert.ok([401, 403].includes(r.status), `${label} ${action}: ${r.status}`);
  }
  assert.equal(s.consent.switches.on(A.org), true, "A is unchanged");
  assert.equal(s.consent.switches.on(VIEWER.org), true, "the viewer shares A's organization: unchanged");
  const denied = audit().filter((e) => e.event === "sharing_denied");
  assert.ok(denied.some((e) => e.user === VIEWER.user) && denied.some((e) => e.user === COLLEAGUE.user), "refused attempts are recorded with who tried");
  const colleague = await call(phone(COLLEAGUE), "GET", S);
  assert.equal(colleague.json.canChange, false, "a non-owner is told it cannot change it");
});

test("disabling takes effect on the very next MCP request, even for a client that was already connected; re-enabling revives nothing", async () => {
  grantT1(A);
  const token = claude(A);
  const before = await tool(s.resource, token, "nexus_status");
  assert.equal(before.error, undefined, "while on, with consent, the connected client is served");
  const off = await call(phone(A), "POST", `${S}/disable`, {});
  assert.equal(off.status, 200); assert.deepEqual(off.json, { enabled: false, mode: "off", active: false, available: true, canChange: true });
  const after = await tool(s.resource, token, "nexus_status");
  assert.match(after.error ?? "", /consent_required/, "the same token, the same session: refused");
  assert.equal((await tool(s.resource, token, "user_source_list")).error?.includes("consent_required"), true);
  assert.equal((await call(phone(A), "POST", `${S}/enable`, { acknowledge: SHARING_ACK })).status, 200);
  assert.match((await tool(s.resource, token, "nexus_status")).error ?? "", /consent_required/, "an earlier grant is not revived by turning sharing back on");
  grantT1(A);
  assert.equal((await tool(s.resource, token, "nexus_status")).error, undefined, "the person grants again in the app");
});

test("another customer's assistant never gets A's sharing: B's own OAuth connection turns on B's own workspace only, once", async () => {
  const who = { userId: B.user, orgId: B.org, clientId: CLAUDE, membershipId: memberId(B.user, B.org) };
  s.consent.mcpGuard({ userId: B.user, orgId: B.org, clientId: CLAUDE });
  assert.equal(s.consent.grant(who, { kind: "mcp", clientId: CLAUDE, tier: "T0", revision: s.consent.describe(who, "mcp", CLAUDE).revision }).ok, false, "B cannot even grant consent while B's workspace is off");
  const first = await tool(s.resource, claude(B), "nexus_status");
  assert.equal(first.error, undefined, "authorizing the connection through OAuth is B's decision to connect their own Claude");
  assert.equal(JSON.stringify(first).includes(A.user), false);
  assert.equal(s.consent.switches.on(A.org), true, "A's workspace is untouched");
  // The decision is made once: after B turns it off in the app, a later request does not turn it back on.
  assert.equal((await call(phone(B), "POST", `${S}/disable`, {})).status, 200);
  assert.match((await tool(s.resource, claude(B), "nexus_status")).error ?? "", /consent_required/);
});

test("the state survives a backend restart (a new switch reader on the same file), and a permanent mode set by the operator is kept", async () => {
  const again = createSwitches(switchFile());
  assert.deepEqual(again.describe(A.org), { mode: "standing", global: true, active: true });
  assert.equal(again.describe(B.org).mode, "off", "B turned it off in the app after connecting");
  const before = JSON.parse(readFileSync(switchFile(), "utf8")).orgs[A.org].stamp;
  assert.equal((await call(phone(A), "POST", `${S}/enable`, { acknowledge: SHARING_ACK })).status, 200);
  assert.equal(JSON.parse(readFileSync(switchFile(), "utf8")).orgs[A.org].stamp, before, "enabling an already-permanent workspace keeps its stamp: no grant is ended");
});

test("audit: enable, disable and refusals are recorded with who and which workspace, and nothing else", async () => {
  const lines = audit().filter((e) => ["org_enable_standing", "org_disable", "sharing_denied"].includes(e.event));
  assert.ok(lines.some((e) => e.event === "org_enable_standing" && e.user === A.user && e.org === A.org));
  assert.ok(lines.some((e) => e.event === "org_disable" && e.user === A.user && e.org === A.org));
  for (const e of lines) assert.deepEqual(Object.keys(e).filter((k) => e[k] !== undefined).sort().every((k) => ["ts", "event", "user", "org"].includes(k)), true, JSON.stringify(e));
});
