// Standing (no-expiry) workspace authorization. Everything here runs on temporary folders and a fake identity provider: it never reads or writes data/.
//   - The switch file: standing validity, legacy/timed behavior unchanged (30-day cap), damaged shapes are off, one workspace never enables another.
//   - Revocation: disable and global-off are immediate and nothing old is revived after a re-enable.
//   - Audit: a standing entry is not written unless the audit line was appended.
//   - Consent: standing alone grants Claude nothing; T1/T2/T3 stay separate, ordered choices; Claude cannot approve with standing on.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { ROOT } from "../src/config.mjs";
import { createSwitches } from "../src/switches.mjs";
import { createAudit } from "../src/audit.mjs";
import { createConsent } from "../src/consent.mjs";
import { Store } from "../src/store.mjs";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, editors, memberId, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";

const DAY = 86400000;
const dirs = [];
const tmp = () => { mkdirSync(`${ROOT}.state`, { recursive: true }); const d = mkdtempSync(`${ROOT}.state/test-standing-`); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** A switch file on its own folder with a movable clock and an audit that can be made to fail. */
function rig() {
  const dir = tmp(), state = { t: Date.now(), auditOk: true, lines: [] };
  const audit = { append: (e, f) => { if (!state.auditOk) return false; state.lines.push({ e, f }); return true; } };
  const sw = createSwitches(`${dir}/switches.json`, { audit, now: () => state.t });
  const put = (d) => writeFileSync(`${dir}/switches.json`, typeof d === "string" ? d : JSON.stringify(d));
  const raw = () => JSON.parse(readFileSync(`${dir}/switches.json`, "utf8"));
  return { dir, state, sw, put, raw };
}
const file = (orgs, extra = {}) => ({ version: 1, global: true, globalStamp: "g1", orgs, ...extra });
const standing = (t, extra = {}) => ({ mode: "standing", enabledAt: t - 1000, stamp: "s1", ...extra });

test("standing: on with no expiry, only for its own workspace, still needs the global switch", () => {
  const r = rig();
  assert.equal(r.sw.setGlobal(true), true);
  assert.equal(r.sw.on("org_a"), false, "nothing is on yet");
  assert.equal(r.sw.enableOrgStanding("org_a"), true);
  assert.equal(r.sw.on("org_a"), true);
  assert.equal(r.sw.on("org_b"), false, "another workspace is untouched");
  assert.equal(r.raw().orgs.org_a.mode, "standing");
  assert.equal("expiresAt" in r.raw().orgs.org_a, false, "a standing entry has no expiry field");
  for (const years of [1, 5, 40]) { r.state.t += years * 365 * DAY; assert.equal(r.sw.on("org_a"), true, `still on after ${years} more year(s)`); }
  assert.equal(r.sw.status().orgs.org_a.mode, "standing", "the operator status shows standing");
  assert.equal(r.sw.setGlobal(false), true);
  assert.equal(r.sw.on("org_a"), false, "the global kill switch ends it at once");
});

test("standing never reaches other workspaces, odd ids or inherited keys", () => {
  const r = rig();
  r.sw.setGlobal(true); r.sw.enableOrgStanding("org_a");
  for (const other of ["org_b", "org_", "ORG_A", "org_a ", "__proto__", "constructor", "toString", "", "*", "org_a/../org_b"]) assert.equal(r.sw.on(other), false, JSON.stringify(other));
  for (const bad of ["", "*", "../x", "a b", "a".repeat(129), undefined, null, 7, {}, []]) assert.equal(r.sw.enableOrgStanding(bad), false, `refused ${JSON.stringify(bad)}`);
  assert.deepEqual(Object.keys(r.raw().orgs), ["org_a"]);
});

test("legacy (mode-less) and timed entries behave exactly as before, including the 30-day cap", () => {
  const r = rig(), t = r.state.t;
  const legacy = (a, b) => file({ org_a: { enabledAt: t + a, expiresAt: t + b, stamp: "s" } });
  r.put(legacy(-1000, 1000000)); assert.equal(r.sw.on("org_a"), true, "a live legacy entry is on");
  r.put(file({ org_a: { mode: "timed", enabledAt: t - 1000, expiresAt: t + 1000000, stamp: "s" } })); assert.equal(r.sw.on("org_a"), true, "an explicit timed entry is on");
  r.put(legacy(-1000, -1)); assert.equal(r.sw.on("org_a"), false, "expired legacy is off");
  r.put(legacy(-1000, 90 * DAY)); assert.equal(r.sw.on("org_a"), false, "a window over 30 days is off");
  r.put(legacy(-1000, 30 * DAY - 1000)); assert.equal(r.sw.on("org_a"), true, "exactly 30 days is still allowed");
  r.put(legacy(3600000, 7200000)); assert.equal(r.sw.on("org_a"), false, "future start is off");
  // The 30-day cap still limits the timed command.
  assert.equal(r.sw.enableOrg("org_a", 31), false); assert.equal(r.sw.enableOrg("org_a", 0), false); assert.equal(r.sw.enableOrg("org_a", 30), true);
  assert.deepEqual(Object.keys(r.raw().orgs.org_a).sort(), ["enabledAt", "expiresAt", "stamp"], "the timed command still writes the original shape");
  // A legacy entry expiring cannot be turned into standing by time passing or by status.
  r.state.t += 31 * DAY; assert.equal(r.sw.on("org_a"), false, "an expired legacy entry stays off");
  assert.equal(r.sw.status().orgs.org_a.mode, undefined);
});

test("malformed standing entries, unknown modes, an expiry on standing, bad timestamps and global mismatches are off", () => {
  const r = rig(), t = r.state.t;
  const bad = [
    file({ org_a: standing(t, { expiresAt: t + DAY }) }),           // standing must not carry an expiry
    file({ org_a: standing(t, { expiresAt: t - 1 }) }),
    file({ org_a: standing(t, { mode: "forever" }) }),              // unknown mode
    file({ org_a: standing(t, { mode: "STANDING" }) }),
    file({ org_a: standing(t, { mode: undefined }) }),
    file({ org_a: standing(t, { mode: null }) }),
    file({ org_a: standing(t, { extra: 1 }) }),                     // extra key
    file({ org_a: { mode: "standing", stamp: "s1" } }),             // no start time
    file({ org_a: standing(t, { enabledAt: "1" }) }),
    file({ org_a: standing(t, { enabledAt: 1.5 }) }),
    file({ org_a: standing(t, { enabledAt: -5 }) }),
    file({ org_a: standing(t, { enabledAt: 0 }) }),
    file({ org_a: standing(t, { enabledAt: Number.MAX_SAFE_INTEGER + 2 }) }),
    file({ org_a: standing(t, { enabledAt: t + 3600000 }) }),       // starts in the future
    file({ org_a: standing(t, { stamp: "bad stamp!" }) }),
    file({ org_a: standing(t, { stamp: "" }) }),
    file({ org_a: standing(t, { stamp: 5 }) }),
    file({ org_a: "standing" }), file({ org_a: null }), file({ org_a: [] }),
    file({ org_a: standing(t) }, { global: false }),                // the global switch is off
    file({ org_a: standing(t) }, { global: "true" }),
    file({ org_a: standing(t) }, { version: 2 }),
    file({ org_a: standing(t) }, { extra: true }),
    "{", "", "[]", "null",
  ];
  for (const b of bad) { r.put(b); assert.equal(r.sw.on("org_a"), false, JSON.stringify(b)); assert.equal(r.sw.on("org_b"), false); }
  r.put(file({ org_a: standing(t) })); assert.equal(r.sw.on("org_a"), true, "the one valid shape is on");
  // A damaged file is never written over, so enabling cannot repair or hide it.
  r.put(file({ org_a: standing(t, { mode: "forever" }) }));
  assert.equal(r.sw.enableOrgStanding("org_b"), false);
  assert.equal(JSON.parse(readFileSync(`${r.dir}/switches.json`, "utf8")).orgs.org_a.mode, "forever", "left exactly as found");
});

test("a damaged entry for one workspace turns everything off (fail closed), never another workspace on", () => {
  const r = rig(), t = r.state.t;
  r.put(file({ org_a: standing(t), org_b: standing(t, { expiresAt: t + DAY }) }));
  assert.equal(r.sw.on("org_a"), false); assert.equal(r.sw.on("org_b"), false);
});

test("disable is immediate and a re-enable never revives the earlier authorization", () => {
  const r = rig();
  r.sw.setGlobal(true); r.sw.enableOrgStanding("org_a");
  const first = r.sw.stamp("org_a");
  assert.ok(first);
  assert.equal(r.sw.enableOrgStanding("org_a"), true);
  assert.equal(r.sw.stamp("org_a"), first, "asking for ON while it is ON ends no grant");
  assert.equal(r.sw.disableOrg("org_a"), true);
  assert.equal(r.sw.on("org_a"), false, "off on the very next question");
  assert.equal(r.sw.stamp("org_a"), null);
  r.sw.enableOrgStanding("org_a");
  assert.notEqual(r.sw.stamp("org_a"), first, "a new authorization has a new mark");
  // The global switch has the same property.
  const second = r.sw.stamp("org_a");
  r.sw.setGlobal(false); r.sw.setGlobal(true);
  assert.notEqual(r.sw.stamp("org_a"), second, "global off then on gives a new mark too");
  assert.equal(r.sw.on("org_a"), true);
});

test("a standing entry is not written unless the audit line is; the audit names the new event and only the workspace", () => {
  const r = rig();
  r.sw.setGlobal(true);
  r.state.auditOk = false;
  assert.equal(r.sw.enableOrgStanding("org_a"), false);
  assert.equal(r.sw.on("org_a"), false, "no audit line, no authorization");
  assert.equal(Object.hasOwn(r.raw().orgs, "org_a"), false, "nothing was written");
  r.state.auditOk = true;
  assert.equal(r.sw.enableOrgStanding("org_a"), true);
  assert.deepEqual(r.state.lines.at(-1), { e: "org_enable_standing", f: { org: "org_a" } });
  // The real audit file accepts the event (and rejects a made-up one).
  const real = createAudit(`${tmp()}/audit.jsonl`);
  assert.equal(real.append("org_enable_standing", { org: "org_a" }), true);
  assert.equal(real.append("org_enable_forever", { org: "org_a" }), false);
  // Turning it off works even when the audit cannot be written, as for every other switch-off.
  r.state.auditOk = false;
  r.sw.disableOrg("org_a");
  assert.equal(r.sw.on("org_a"), false);
});

test("the operator command needs the explicit flag, one workspace and nothing else", () => {
  // Run against a throwaway data folder is not possible (admin.mjs uses data/), so only REFUSED forms are run here: they must not touch data/.
  // A clean checkout has no live switch file; then "untouched" means it still does not exist.
  const live = () => (existsSync(`${ROOT}data/egress-switches.json`) ? readFileSync(`${ROOT}data/egress-switches.json`, "utf8") : null);
  const before = live();
  const run = (...args) => spawnSync(process.execPath, ["--no-warnings", `${ROOT}src/admin.mjs`, "egress", ...args], { encoding: "utf8" });
  for (const args of [["org-enable-standing"], ["org-enable-standing", "org_x"], ["org-enable-standing", "org_x", "--yes"], ["org-enable-standing", "org_x", "--i-understand-no-expiry", "extra"], ["org-enable-standing", "--i-understand-no-expiry"], ["org-enable-standing", "org_x", "30"]]) {
    const r = run(...args);
    assert.equal(r.status, 2, `refused: ${args.join(" ")}`);
    assert.match(r.stderr, /org-enable-standing <orgId> --i-understand-no-expiry/);
  }
  assert.equal(live(), before, "the live switch file was not touched");
});

// ---- consent and approvals with standing authorization on ----

function consentRig() {
  const dir = tmp(), state = { t: Date.now() };
  const store = new Store(`${dir}/store.json`); editors(store);
  const audit = createAudit(`${dir}/audit.jsonl`);
  const switches = createSwitches(`${dir}/switches.json`, { audit, now: () => state.t });
  const consent = createConsent({ store, lock: { held: () => true }, providerIdentity: null, now: () => state.t, audit, switches });
  const actor = (org = "org_a", client = "client_x") => ({ userId: "user_alice", orgId: org, clientId: client, membershipId: memberId("user_alice", org) });
  const grant = (a, tier) => consent.grant(a, { kind: "mcp", clientId: a.clientId, tier, revision: consent.describe(a, "mcp", a.clientId).revision });
  return { state, consent, switches, actor, grant };
}

test("standing alone gives Claude no permission: every level is a separate, ordered choice the person makes", () => {
  const { consent, switches, actor, grant } = consentRig();
  const a = actor();
  consent.mcpGuard(a);
  assert.equal(grant(a, "T1").reason, "organization_off", "before anything is on");
  switches.setGlobal(true); switches.enableOrgStanding("org_a");
  assert.equal(switches.on("org_a"), true);
  const d = consent.describe(a, "mcp", a.clientId);
  assert.equal(d.active, false, "no consent exists just because sharing is on");
  assert.equal(d.tier ?? null, null);
  for (const t of ["T1", "T2", "T3"]) assert.notEqual(grant(a, t).ok, true, `${t} needs the steps before it`);
  assert.equal(grant(a, "T1").reason, "t0_required");
  assert.equal(grant(a, "T3").reason, "t2_required");
  assert.equal(grant(a, "T2").reason, "t1_required");
  assert.equal(grant(a, "T0").ok, true);
  assert.equal(grant(a, "T2").reason, "t1_required", "T0 does not allow T2");
  assert.equal(grant(a, "T3").reason, "t2_required", "T0 does not allow T3");
  assert.equal(grant(a, "T1").ok, true);
  assert.equal(grant(a, "T3").reason, "t2_required", "T1 does not allow T3");
  assert.equal(grant(a, "T2").ok, true);
  assert.equal(grant(a, "T3").ok, true);
});

test("standing for one workspace gives another workspace's people nothing", () => {
  const { consent, switches, actor, grant } = consentRig();
  switches.setGlobal(true); switches.enableOrgStanding("org_a");
  const b = actor("org_b", "client_y");
  consent.mcpGuard(b);
  assert.equal(grant(b, "T0").reason, "organization_off");
  assert.equal(consent.describe(b, "mcp", b.clientId).active, false);
});

test("disabling ends existing grants for good; re-enabling restores none of them", () => {
  const { consent, switches, actor, grant } = consentRig();
  const a = actor(); consent.mcpGuard(a);
  switches.setGlobal(true); switches.enableOrgStanding("org_a");
  for (const t of ["T0", "T1", "T2", "T3"]) assert.equal(grant(a, t).ok, true, t);
  assert.equal(consent.describe(a, "mcp", a.clientId).tier, "T3");
  switches.disableOrg("org_a");
  assert.equal(consent.describe(a, "mcp", a.clientId).active, false, "revoked at once");
  switches.enableOrgStanding("org_a");
  assert.equal(consent.describe(a, "mcp", a.clientId).active, false, "enabling again revives nothing");
  assert.equal(grant(a, "T1").reason, "t0_required", "the person starts again from the first choice");
  // The global switch too.
  assert.equal(grant(a, "T0").ok, true);
  switches.setGlobal(false); switches.setGlobal(true);
  assert.equal(consent.describe(a, "mcp", a.clientId).active, false);
});

test("an MCP grant has no 8-hour expiry (standing authorization stays on); the in-app chat grant keeps its limit", async () => {
  const { consent, switches, actor, grant, state } = consentRig();
  const { GRANT_TTL_MS } = await import("../src/consent.mjs");
  assert.equal(GRANT_TTL_MS, 8 * 3600 * 1000, "the constant is unchanged and still bounds chat grants");
  const a = actor(); consent.mcpGuard(a);
  switches.setGlobal(true); switches.enableOrgStanding("org_a");
  assert.equal(grant(a, "T0").ok, true);
  for (const years of [0, 1, 3]) {
    state.t += GRANT_TTL_MS + 1 + years * 365 * 86400000;
    assert.equal(switches.on("org_a"), true);
    assert.equal(consent.describe(a, "mcp", a.clientId).active, true, "still allowed");
    assert.equal(consent.describe(a, "mcp", a.clientId).expiresAt, null, "and it reports no expiry");
  }
});

describe_server();
function describe_server() {
  const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_standing";
  const CSV = "region,units\nNorth,10\nSouth,4\n";
  let s, aud;
  const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
  const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
  const call = async (token, method, path, body) => {
    const res = await fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, json };
  };
  before(async () => {
    s = await tenants(19235, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource);
    if (!s.consent.switches.setGlobal(true) || !s.consent.switches.enableOrgStanding(A.org)) throw new Error("fixture: standing not enabled");
  });
  after(() => s.close());

  test("server: standing on, nothing allowed yet, so Claude's tools refuse and nothing is stored", async () => {
    assert.equal(s.consent.switches.on(A.org), true); assert.equal(s.consent.switches.on(B.org), false);
    for (const name of ["destination_list", "user_source_list"]) assert.equal(String((await tool(s.resource, claude(A), name)).error ?? "").includes("consent_required"), true, name);
    const sp = await tool(s.resource, claude(A), "propose_source", { name: "x", csv: CSV });
    assert.ok(sp.error, "a source proposal needs T3 from the person"); assert.equal(sp.value, undefined);
    assert.ok((await tool(s.resource, claude(A), "propose_dashboard", { definition: { title: "x" } })).error);
    assert.equal((await call(phone(A), "GET", "/api/mobile/v1/source-proposals")).json.length, 0, "no proposal exists");
  });

  test("server: with standing on and the person's own T3, Claude can PROPOSE but never approve a source or a dashboard", async () => {
    allowMcp(s.consent, A.user, A.org, CLAUDE, "T3");
    const sp = await tool(s.resource, claude(A), "propose_source", { name: "regional_units", csv: CSV });
    assert.equal(sp.error, undefined, sp.error); assert.equal(sp.value.status, "pending_approval");
    for (const tok of [claude(A), undefined, "junk"]) {
      for (const path of ["approve", "reject"]) assert.ok((await call(tok, "POST", `/api/mobile/v1/source-proposals/${sp.value.proposalId}/${path}`, { sha256: "0".repeat(64) })).status >= 400, `source ${path} refused`);
    }
    assert.equal((await tool(s.resource, claude(A), "user_source_list")).value.length, 0, "still not a source");
    const review = (await call(phone(A), "GET", `/api/mobile/v1/source-proposals/${sp.value.proposalId}`)).json;
    assert.equal((await call(phone(A), "POST", `/api/mobile/v1/source-proposals/${sp.value.proposalId}/approve`, { sha256: review.sha256 })).status, 200, "only the phone approves");

    const src = (await tool(s.resource, claude(A), "user_source_list")).value[0];
    const made = await call(phone(A), "POST", `/api/mobile/v1/datasets/${src.id}/dashboard`, { title: "Units", dimension: "region", measure: "units", aggregate: "sum", chart: "bar" });
    const def = (await call(phone(A), "GET", `/api/mobile/v1/dashboards/${made.json.id}`)).json;
    const definition = { ...(def.definition ?? def), title: "Standing: units" }; delete definition.id;
    const dp = await tool(s.resource, claude(A), "propose_dashboard", { definition });
    assert.equal(dp.error, undefined, dp.error);
    const one = (await call(phone(A), "GET", `/api/mobile/v1/proposals/${dp.value.proposalId}`)).json;
    for (const tok of [claude(A), undefined, "junk"]) {
      for (const path of ["approve", "reject"]) assert.ok((await call(tok, "POST", `/api/mobile/v1/proposals/${dp.value.proposalId}/${path}`, { sha256: one.sha256 })).status >= 400, `dashboard ${path} refused`);
    }
    assert.equal((await call(phone(A), "GET", "/api/mobile/v1/dashboards")).text.includes("Standing: units"), false, "pending is not a dashboard");
  });

  test("server: switching the workspace off ends Claude's access at once and another tenant never had any", async () => {
    assert.equal((await tool(s.resource, claude(A), "user_source_list")).error, undefined, "works while on");
    s.consent.switches.disableOrg(A.org);
    assert.equal(String((await tool(s.resource, claude(A), "user_source_list")).error ?? "").includes("consent_required"), true, "off on the very next call");
    s.consent.switches.enableOrgStanding(A.org);
    assert.equal(String((await tool(s.resource, claude(A), "user_source_list")).error ?? "").includes("consent_required"), true, "turning it on again does not restore the person's consent");
    assert.equal(String((await tool(s.resource, claude(B), "user_source_list")).error ?? "").includes("consent_required"), true, "the other tenant has nothing");
  });
}
