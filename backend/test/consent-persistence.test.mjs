// Durable, non-expiring MCP consent grants (what the person allowed an outside assistant such as Claude to do).
// Everything runs on temporary folders with fake ids; it never touches data/. A "restart" is a NEW consent service on the same folder.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { ROOT } from "../src/config.mjs";
import { createConsent, GRANT_TTL_MS } from "../src/consent.mjs";
import { createSwitches } from "../src/switches.mjs";
import { createAudit } from "../src/audit.mjs";
import { Store } from "../src/store.mjs";
import { POLICY_VERSION } from "../src/egress-policy.mjs";
import { editors, memberId } from "./helpers.mjs";

const dirs = [];
const tmp = () => { mkdirSync(`${ROOT}.state`, { recursive: true }); const d = mkdtempSync(`${ROOT}.state/test-persist-`); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const DAY = 86400000;
const ALICE = (org = "org_a", client = "client_claude") => ({ userId: "user_alice", orgId: org, clientId: client, membershipId: memberId("user_alice", org) });
const BOB = (org = "org_a", client = "client_claude") => ({ userId: "user_bob", orgId: org, clientId: client, membershipId: memberId("user_bob", org) });

/** One "process": a consent service over `dir`. Calling it again with the same dir is a restart. Time and the audit are controllable. */
function boot({ dir = tmp(), state = { t: Date.now(), auditOk: true, lines: [] }, grantsPath = undefined } = {}) {
  const store = new Store(`${dir}/store.json`); editors(store, ["user_alice|org_a", "user_alice|org_b", "user_bob|org_a", "user_bob|org_b"]);
  const real = createAudit(`${dir}/audit.jsonl`, { now: () => state.t });
  const audit = { append: (e, f) => { if (!state.auditOk) return false; state.lines.push([e, f]); return real.append(e, f); } };
  const switches = createSwitches(`${dir}/switches.json`, { audit, now: () => state.t });
  const consent = createConsent({ store, lock: { held: () => true }, providerIdentity: null, now: () => state.t, audit, switches, ...(grantsPath ? { grantsPath } : {}) });
  const grant = (a, tier) => consent.grant(a, { kind: "mcp", clientId: a.clientId, tier, revision: consent.describe(a, "mcp", a.clientId).revision });
  const tierOf = (a) => { const d = consent.describe(a, "mcp", a.clientId); return d.active ? d.tier : null; };
  const stepUp = (a, upTo = "T3") => { for (const t of ["T0", "T1", "T2", "T3"]) { const r = grant(a, t); assert.equal(r.ok, true, `${t}: ${r.reason}`); if (t === upTo) break; } };
  return { dir, state, store, audit, switches, consent, grant, tierOf, stepUp, file: `${dir}/consent-grants.json`, again: () => boot({ dir, state }) };
}
const standingOn = (x, org = "org_a") => { assert.equal(x.switches.setGlobal(true), true); assert.equal(x.switches.enableOrgStanding(org), true); };
const seen = (x, a) => x.consent.mcpGuard(a);
const asideFiles = (x) => readdirSync(x.dir).filter((n) => n.startsWith("consent-grants.json.set-aside-"));

test("nothing is granted by default, by turning sharing on, or by a restart (no automatic T0/T1/T2/T3, no migration)", () => {
  const x = boot();
  assert.equal(existsSync(x.file), false, "no grants file exists until a person grants something");
  standingOn(x);
  const a = ALICE(); seen(x, a);
  assert.equal(x.tierOf(a), null);
  const y = x.again();
  assert.equal(y.tierOf(a), null); assert.equal(y.consent.clients(a).length, 0, "no assistant is known or allowed after a restart with no grants");
  assert.equal(existsSync(x.file), false, "loading creates no file and grants nothing");
  // The audit file is history only: grant lines in it never create a grant.
  x.state.lines.length = 0;
  writeFileSync(`${x.dir}/consent-audit.jsonl`, '{"event":"grant","user":"user_alice","org":"org_a","tier":"T3"}\n');
  assert.equal(x.again().tierOf(a), null);
});

test("a grant the person makes survives restarts, has no expiry, and holds only ids", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(); seen(x, a);
  x.stepUp(a, "T3");
  assert.equal(x.tierOf(a), "T3");
  const stored = JSON.parse(readFileSync(x.file, "utf8"));
  assert.equal(stored.version, 1); assert.equal(stored.grants.length, 1);
  assert.deepEqual(Object.keys(stored.grants[0]).sort(), ["clientId", "epoch", "grantedAt", "kind", "membershipId", "orgId", "policyVersion", "recipient", "switchStamp", "tier", "userId"]);
  assert.equal(stored.grants[0].tier, "T3");
  assert.equal(/csv|rows|token|bearer|secret|column/i.test(JSON.stringify(stored)), false, "no data or secrets in the file");
  let y = x;
  for (const [i, jump] of [8 * 3600 * 1000 + 1, 30 * DAY, 400 * DAY, 5 * 365 * DAY].entries()) {
    x.state.t += jump; y = y.again();
    assert.equal(y.switches.on("org_a"), true, "standing sharing has no expiry either");
    assert.equal(y.tierOf(a), "T3", `restart ${i + 1}: still allowed`);
    assert.equal(y.consent.describe(a, "mcp", a.clientId).expiresAt, null);
    assert.equal(y.consent.mcpGuard(a).check("user_source_list") !== null, true, "and the tool gate lets T3 tools through");
  }
  assert.equal(y.consent.clients(a).includes("client_claude"), true, "the phone still lists the assistant after a restart");
  assert.equal(GRANT_TTL_MS, 8 * 3600 * 1000, "the constant still exists and bounds CHAT grants only");
});

test("the in-app chat grant is NOT durable and keeps its 8-hour limit", () => {
  const x = boot({}); standingOn(x);
  const prov = { vendor: "v", endpoint: "http://127.0.0.1/x", model: "m", account: "a", configVersion: "1" };
  const consent = createConsent({ store: x.store, lock: { held: () => true }, providerIdentity: prov, now: () => x.state.t, audit: x.audit, switches: x.switches });
  const a = { userId: "user_alice", orgId: "org_a", clientId: "nexus-web", membershipId: memberId("user_alice", "org_a") };
  const r = consent.grant(a, { kind: "chat", clientId: "nexus-web", tier: "T0", revision: consent.describe(a, "chat", "nexus-web").revision });
  assert.equal(r.ok, true);
  assert.equal(consent.describe(a, "chat", "nexus-web").active, true);
  assert.equal(existsSync(x.file), false, "a chat grant is never written to the grants file");
  x.state.t += GRANT_TTL_MS + 1;
  assert.equal(consent.describe(a, "chat", "nexus-web").active, false, "chat still ends after 8 hours");
});

test("levels stay separate and ordered, also across restarts; sharing and loading never raise a level", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(); seen(x, a);
  assert.equal(x.grant(a, "T3").reason, "t2_required"); assert.equal(x.grant(a, "T2").reason, "t1_required"); assert.equal(x.grant(a, "T1").reason, "t0_required");
  assert.equal(x.grant(a, "T0").ok, true); assert.equal(x.grant(a, "T1").ok, true);
  const y = x.again();
  assert.equal(y.tierOf(a), "T1", "restart keeps exactly T1");
  assert.equal(y.grant(a, "T3").reason, "t2_required", "T1 does not unlock T3");
  assert.equal(y.consent.mcpGuard(a).check("user_source_list"), null, "T2 tools stay closed");
  assert.equal(y.consent.mcpGuard(a).check("propose_source"), null, "T3 tools stay closed");
  assert.equal(y.grant(a, "T2").ok, true);
  assert.equal(y.again().tierOf(a), "T2");
  assert.equal(y.again().consent.mcpGuard(a).check("propose_source"), null, "T3 still needs its own explicit choice");
});

test("turning a permission off (or lowering it) takes effect at once and stays off after a restart", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(); seen(x, a); x.stepUp(a, "T3");
  assert.equal(x.consent.revoke(a, { kind: "mcp", clientId: a.clientId }).ok, true);
  assert.equal(x.tierOf(a), null, "off at once");
  assert.equal(JSON.parse(readFileSync(x.file, "utf8")).grants.length, 0, "and removed from disk");
  assert.equal(x.again().tierOf(a), null, "a restart does not bring it back");
  { const y = x.again(); seen(y, a); assert.equal(y.grant(a, "T1").reason, "t0_required", "the person starts again from the first choice"); }
  // Lowering: choosing a lower level replaces the higher one, durably.
  x.stepUp(a, "T3");
  assert.equal(x.grant(a, "T0").ok, true);
  assert.equal(x.tierOf(a), "T0"); assert.equal(x.again().tierOf(a), "T0");
  assert.equal(x.again().consent.mcpGuard(a).check("destination_list"), null, "a lowered grant loses the higher tools");
});

test("disabling the workspace invalidates its grants for good; re-enabling revives nothing, in this process or after a restart", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(), b = ALICE("org_b", "client_claude"); seen(x, a);
  x.stepUp(a, "T3");
  assert.equal(x.switches.disableOrg("org_a"), true);
  assert.equal(x.tierOf(a), null, "off on the very next question");
  assert.equal(x.switches.enableOrgStanding("org_a"), true);
  assert.equal(x.tierOf(a), null, "enabling again revives nothing");
  assert.equal(x.again().tierOf(a), null, "nor after a restart");
  assert.equal(JSON.parse(readFileSync(x.file, "utf8")).grants.length, 0, "the dead grant was removed from disk too");
  assert.equal(x.grant(a, "T1").reason, "t0_required", "fresh approvals are required");
  // Disable done while the backend is stopped: the next process still refuses the old grant.
  const y = boot(); standingOn(y); seen(y, a); y.stepUp(a, "T2");
  const dir = y.dir; y.switches.disableOrg("org_a"); y.switches.enableOrgStanding("org_a");
  assert.equal(boot({ dir, state: y.state }).tierOf(a), null, "a switch changed between restarts still ends the grant");
  // Global off and on likewise.
  const z = boot(); standingOn(z); seen(z, a); z.stepUp(a, "T1");
  z.switches.setGlobal(false); z.switches.setGlobal(true);
  assert.equal(z.again().tierOf(a), null);
  void b;
});

test("a timed switch that expires ends the grants made under it, and they do not return", () => {
  const x = boot(); assert.equal(x.switches.setGlobal(true), true); assert.equal(x.switches.enableOrg("org_a", 2), true);
  const a = ALICE(); seen(x, a); x.stepUp(a, "T1");
  assert.equal(x.again().tierOf(a), "T1");
  x.state.t += 3 * DAY;
  assert.equal(x.again().tierOf(a), null, "timed sharing ended, so did the consent");
  x.switches.enableOrg("org_a", 2);
  assert.equal(x.again().tierOf(a), null, "a new timed window revives nothing");
});

test("grants belong to one user, one workspace and one assistant: no cross-tenant or cross-user reuse, also after a restart", () => {
  const x = boot(); standingOn(x); assert.equal(x.switches.enableOrgStanding("org_b"), true);
  const a = ALICE(), b = BOB(), aOther = ALICE("org_b"), cl2 = ALICE("org_a", "client_other");
  for (const who of [a, b, aOther, cl2]) seen(x, who);
  x.stepUp(a, "T3");
  assert.equal(x.again().consent.clients(b).length, 0, "another user does not even see Alice's assistant listed after a restart");
  const y = x.again();
  assert.equal(y.tierOf(a), "T3");
  for (const [name, who] of [["another user", b], ["same user, other workspace", aOther], ["another assistant", cl2]]) {
    assert.equal(y.tierOf(who), null, name);
    assert.equal(y.consent.mcpGuard(who).check("destination_list"), null, name);
  }
  // A different membership instance (removed and re-added) cannot use it either.
  const reAdded = { ...a, membershipId: "orgmem_user_alice_org_a_NEW" };
  assert.equal(y.consent.mcpGuard(reAdded).check("destination_list"), null);
  // Membership answers end the grants and the removal is durable.
  y.consent.membership("user_alice", "org_a", false);
  assert.equal(y.tierOf(a), null); assert.equal(y.again().tierOf(a), null);
});

test("disconnecting a connection ends its grant; reconnecting never revives it", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(); seen(x, a); x.stepUp(a, "T2");
  x.store.setRevoked("user_alice", "client_claude", true);
  assert.equal(x.tierOf(a), null);
  x.store.setRevoked("user_alice", "client_claude", false);
  assert.equal(x.tierOf(a), null, "reconnecting is a new connection");
  assert.equal(x.again().tierOf(a), null);
});

test("damaged, incomplete or incompatible storage fails closed: nothing is loaded, the file is set aside, never repaired or deleted", () => {
  const good = (x) => { const a = ALICE(); seen(x, a); x.stepUp(a, "T2"); return JSON.parse(readFileSync(x.file, "utf8")); };
  const base = boot(); standingOn(base); const stored = good(base); const g = stored.grants[0];
  const cases = {
    "not json": "{{{", "empty file": "", "array": "[]", "null": "null",
    "wrong version": JSON.stringify({ ...stored, version: 2 }),
    "extra top-level key": JSON.stringify({ ...stored, extra: 1 }),
    "grants not a list": JSON.stringify({ version: 1, grants: {} }),
    "extra field in a grant": JSON.stringify({ version: 1, grants: [{ ...g, expiresAt: null }] }),
    "missing field": JSON.stringify({ version: 1, grants: [Object.fromEntries(Object.entries(g).filter(([k]) => k !== "switchStamp"))] }),
    "unknown tier": JSON.stringify({ version: 1, grants: [{ ...g, tier: "T9" }] }),
    "tier T4": JSON.stringify({ version: 1, grants: [{ ...g, tier: "T4" }] }),
    "chat kind": JSON.stringify({ version: 1, grants: [{ ...g, kind: "chat" }] }),
    "old policy version": JSON.stringify({ version: 1, grants: [{ ...g, policyVersion: POLICY_VERSION - 1 }] }),
    "future policy version": JSON.stringify({ version: 1, grants: [{ ...g, policyVersion: POLICY_VERSION + 1 }] }),
    "bad client id": JSON.stringify({ version: 1, grants: [{ ...g, clientId: "unknown", recipient: "unknown" }] }),
    "recipient differs": JSON.stringify({ version: 1, grants: [{ ...g, recipient: "client_other" }] }),
    "time as text": JSON.stringify({ version: 1, grants: [{ ...g, grantedAt: "1" }] }),
    "time negative": JSON.stringify({ version: 1, grants: [{ ...g, grantedAt: -1 }] }),
    "time far in the future": JSON.stringify({ version: 1, grants: [{ ...g, grantedAt: Date.now() + 30 * DAY }] }),
    "empty user": JSON.stringify({ version: 1, grants: [{ ...g, userId: "" }] }),
    "duplicate grant": JSON.stringify({ version: 1, grants: [g, g] }),
    "one good one bad": JSON.stringify({ version: 1, grants: [g, { ...g, clientId: "client_two", recipient: "client_two", tier: "T9" }] }),
  };
  for (const [name, text] of Object.entries(cases)) {
    const first = boot(); standingOn(first);
    writeFileSync(first.file, text);
    const x = first.again(); // the next start finds the damaged file
    const a = ALICE(); seen(x, a);
    assert.equal(x.tierOf(a), null, `${name}: nothing granted`);
    assert.equal(x.consent.mcpGuard(a).check("destination_list"), null, name);
    const aside = asideFiles(x);
    assert.equal(aside.length, 1, `${name}: the damaged file was set aside`);
    assert.equal(readFileSync(`${x.dir}/${aside[0]}`, "utf8"), text, `${name}: kept exactly as found`);
    assert.equal(existsSync(x.file), false, `${name}: nothing was written over it`);
    assert.equal(x.consent.clients(a).includes("client_claude"), true, "the assistant is known again only by contacting us");
    // The person can simply choose again; nothing old comes back.
    assert.equal(x.grant(a, "T1").reason, "t0_required", `${name}: starts again from the first choice`);
    assert.equal(x.grant(a, "T0").ok, true);
    assert.equal(x.again().tierOf(a), "T0");
  }
});

test("a grant that cannot be written to disk is not granted; a removal that cannot be written blocks use and says so", () => {
  // Cannot write: the target path is a directory.
  const x = boot(); standingOn(x);
  mkdirSync(x.file);
  const a = ALICE(); seen(x, a);
  assert.equal(x.grant(a, "T0").reason, "storage_unavailable");
  assert.equal(x.tierOf(a), null, "not granted");
  assert.equal(x.state.lines.at(-1)[0], "revoke", "the audit records that the attempt did not stand");
  rmSync(x.file, { recursive: true });
  // A removal that cannot be saved: memory is off, further use is blocked, and the answer is not ok.
  const y = boot(); standingOn(y); const b = ALICE(); seen(y, b); y.stepUp(b, "T1");
  unlinkSync(y.file); mkdirSync(y.file);
  const r = y.consent.revoke(b, { kind: "mcp", clientId: b.clientId });
  assert.deepEqual(r, { ok: false, reason: "storage_failed" });
  assert.equal(y.tierOf(b), null);
  assert.equal(y.consent.mcpGuard(b).check("destination_list"), null);
  assert.equal(y.grant(b, "T0").reason, "blocked_until_restart");
});

test("an audit failure prevents a grant and writes nothing; a failed revocation record still blocks use", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(); seen(x, a);
  x.state.auditOk = false;
  assert.equal(x.grant(a, "T0").reason, "audit_unavailable");
  assert.equal(existsSync(x.file), false, "nothing stored");
  x.state.auditOk = true; x.stepUp(a, "T1");
  x.state.auditOk = false;
  assert.deepEqual(x.consent.revoke(a, { kind: "mcp", clientId: a.clientId }), { ok: false, reason: "audit_failed" });
  assert.equal(x.tierOf(a), null, "the grant is off even though the record failed");
  assert.equal(x.again().tierOf(a), null, "and it was removed from disk");
});

test("with the audit file and the grants file the same, one grant writes one audit line without any private content", () => {
  const x = boot(); standingOn(x);
  const a = ALICE(); seen(x, a); x.stepUp(a, "T1");
  const lines = readFileSync(`${x.dir}/audit.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.event === "grant");
  assert.equal(lines.length, 2);
  for (const l of lines) assert.deepEqual(Object.keys(l).sort(), ["client", "event", "org", "policy", "tier", "ts", "user"]);
  assert.equal(JSON.stringify(lines).includes("client_claude"), false, "the assistant appears only as a pseudonym");
});

// ---- the whole server stack: the phone grants, the server restarts, Claude still works; the phone revokes, it stays off ----
import { A, B, tenants } from "./tenants.mjs";
import { sign, tool } from "./helpers.mjs";

test("server stack: a grant made from the phone survives a backend restart; revoking from the phone stays off after another", async () => {
  const AUD = "nexus-mobile-native-app", CLAUDE = "https://claude.example/oauth/client.json", P = "/api/mobile/v1/consent";
  const native = (t) => sign(AUD, { user: t.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: t.org, scope: undefined, client_id: undefined, sid: `sess_${t.user}` } });
  let s = await tenants(19231, { nativeAudience: AUD });
  const store = s.store, servers = [s];
  const mcp = (srv, t) => sign(srv.resource, { user: t.user, org: t.org, claims: { client_id: CLAUDE } });
  const call = async (srv, token, method, path, body) => {
    const res = await fetch(new URL(path, srv.resource), { method, headers: { connection: "close", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ } return { status: res.status, json };
  };
  const denied = async (srv, t) => String((await tool(srv.resource, mcp(srv, t), "user_source_list")).error).includes("consent_required");
  try {
    // Standing sharing for workspace A only. Nothing is granted by that.
    assert.equal(s.consent.switches.setGlobal(true), true); assert.equal(s.consent.switches.enableOrgStanding(A.org), true);
    assert.equal(await denied(s, A), true, "sharing alone gives Claude nothing");
    let list = (await call(s, native(A), "GET", P)).json;
    assert.equal(list.organizationEnabled, true); assert.equal(list.mcp[0].active, false);
    let rev = list.mcp[0].revision;
    for (const tier of ["T0", "T1", "T2", "T3"]) {
      const r = await call(s, native(A), "POST", P, { kind: "mcp", clientId: CLAUDE, tier, revision: rev });
      assert.equal(r.status, 200, `${tier}: ${JSON.stringify(r.json)}`); rev = r.json.mcp[0].revision;
    }
    assert.equal(await denied(s, A), false, "T2 tools work once the person allowed T2");
    assert.equal((await call(s, native(A), "GET", P)).json.mcp[0].expiresAt, null, "the phone is told there is no expiry");

    // RESTART: a new server on the same folder.
    await s.close(); s = await tenants(19232, { nativeAudience: AUD, store }); servers.push(s);
    assert.equal(await denied(s, A), false, "still allowed after the restart: no new approval needed");
    assert.equal(await denied(s, B), true, "another workspace never was");
    const after = (await call(s, native(A), "GET", P)).json;
    assert.equal(after.mcp[0].active, true); assert.equal(after.mcp[0].tier, "T3"); assert.equal(after.mcp[0].expiresAt, null);
    assert.equal((await call(s, native(B), "GET", P)).json.mcp.every((c) => c.active === false), true, "B sees no active permission");

    // Revoke from the phone, restart, still off.
    assert.equal((await call(s, native(A), "POST", `${P}/revoke`, { kind: "mcp", clientId: CLAUDE })).status, 200);
    assert.equal(await denied(s, A), true, "off at once");
    await s.close(); s = await tenants(19233, { nativeAudience: AUD, store }); servers.push(s);
    assert.equal(await denied(s, A), true, "and still off after a restart");
    assert.equal((await call(s, native(A), "GET", P)).json.mcp[0].active ?? false, false);

    // Grant again, then the operator turns the workspace off and on: a restart brings nothing back.
    list = (await call(s, native(A), "GET", P)).json; rev = list.mcp[0].revision;
    for (const tier of ["T0", "T1"]) { const r = await call(s, native(A), "POST", P, { kind: "mcp", clientId: CLAUDE, tier, revision: rev }); assert.equal(r.status, 200); rev = r.json.mcp[0].revision; }
    assert.equal(s.consent.switches.disableOrg(A.org), true);
    assert.equal(await denied(s, A), true, "workspace off: off on the very next call");
    await s.close(); s = await tenants(19234, { nativeAudience: AUD, store }); servers.push(s);
    assert.equal(s.consent.switches.enableOrgStanding(A.org), true);
    assert.equal(await denied(s, A), true, "re-enabled: nothing is restored");
    const fresh = (await call(s, native(A), "GET", P)).json.mcp[0];
    assert.equal(fresh.active, false);
    assert.equal((await call(s, native(A), "POST", P, { kind: "mcp", clientId: CLAUDE, tier: "T1", revision: fresh.revision })).json.error, "t0_required", "fresh, ordered approvals are needed");
  } finally { for (const srv of servers) { try { await srv.close(); } catch { /* already closed */ } } }
});
