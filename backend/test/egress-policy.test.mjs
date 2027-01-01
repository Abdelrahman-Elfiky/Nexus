// Unit tests for the pure egress policy (B-5.1). No server, no network, no files written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { NEEDS } from "../src/authz.mjs";
import { TOOL_REGISTRY } from "../src/tool-registry.mjs";
import { POLICY_VERSION, TIERS, TOOLS, classify, decide, verifiedIdentity } from "../src/egress-policy.mjs";

const WRITE = ["create_dashboard", "update_dashboard", "workspace_create", "workspace_update"];
const id = { userId: "user_alice", orgId: "org_a", clientId: "client_x" };
const policy = { version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T1" };
const consent = { ...id, tier: "T1", policyVersion: POLICY_VERSION };
const ask = (o = {}) => decide({ identity: id, tool: "destination_list", policy, consent, ...o });
const why = (o) => ask(o).reason;

test("default OFF: no consent, no policy, nothing at all means deny", () => {
  assert.equal(ask().allow, true); // the only way in is a complete, matching set
  assert.equal(why({ consent: undefined }), "no_consent");
  assert.equal(why({ consent: null }), "no_consent");
  assert.equal(why({ policy: undefined }), "policy_missing");
  assert.equal(decide({}).allow, false);
  assert.equal(decide(undefined).allow, false);
  assert.equal(decide(null).allow, false);
  for (const t of Object.keys(TOOLS)) assert.equal(decide({ identity: id, tool: t }).allow, false, t);
});

test("global and organization switches each deny on their own, and must be exactly true", () => {
  assert.equal(why({ policy: { ...policy, globalEnabled: false } }), "global_off");
  assert.equal(why({ policy: { ...policy, orgEnabled: false } }), "org_off");
  for (const v of [1, "true", undefined, null, {}]) {
    assert.equal(why({ policy: { ...policy, globalEnabled: v } }), "global_off");
    assert.equal(why({ policy: { ...policy, orgEnabled: v } }), "org_off");
  }
});

test("user isolation: another user's consent never counts", () => {
  assert.equal(why({ consent: { ...consent, userId: "user_bob" } }), "consent_user_mismatch");
  assert.equal(why({ identity: { ...id, userId: "user_bob" } }), "consent_user_mismatch");
});

test("organization isolation: consent in one organization does not apply in another", () => {
  assert.equal(why({ consent: { ...consent, orgId: "org_b" } }), "consent_org_mismatch");
  assert.equal(why({ identity: { ...id, orgId: "org_b" } }), "consent_org_mismatch");
});

test("MCP client isolation: consent for one client does not apply to another, and a client is never trusted for having connected", () => {
  assert.equal(why({ consent: { ...consent, clientId: "client_y" } }), "consent_client_mismatch");
  assert.equal(why({ identity: { ...id, clientId: "client_y" } }), "consent_client_mismatch");
  assert.equal(why({ identity: { ...id, clientId: "https://example.test/client.json" } }), "consent_client_mismatch");
  assert.equal(decide({ identity: { ...id, clientId: "https://example.test/client.json" }, tool: "nexus_status", policy, consent: { ...consent, clientId: "https://example.test/client.json" } }).allow, true);
});

test("policy version mismatch: in the policy and in the consent", () => {
  assert.equal(why({ policy: { ...policy, version: POLICY_VERSION + 1 } }), "policy_version_mismatch");
  assert.equal(why({ policy: { ...policy, version: undefined } }), "policy_version_mismatch");
  assert.equal(why({ consent: { ...consent, policyVersion: POLICY_VERSION - 1 } }), "consent_version_mismatch");
  assert.equal(why({ consent: { ...consent, policyVersion: undefined } }), "consent_version_mismatch");
  assert.equal(why({ consent: { ...consent, policyVersion: String(POLICY_VERSION) } }), "consent_version_mismatch");
});

test("revoked consent denies, including any non-null revocation marker", () => {
  for (const r of [1, "2026-01-01", true, {}, 0, ""]) assert.equal(why({ consent: { ...consent, revokedAt: r } }), "consent_revoked");
  assert.equal(ask({ consent: { ...consent, revokedAt: null } }).allow, true);
});

test("tier restrictions: consent and ceiling must both reach the tool's tier; higher tiers stay closed in the MVP", () => {
  assert.equal(why({ consent: { ...consent, tier: "T0" } }), "tier_above_consent");
  assert.equal(why({ consent: { ...consent, tier: "nonsense" } }), "consent_invalid");
  assert.equal(why({ policy: { ...policy, ceiling: "T0" } }), "tier_above_ceiling");
  assert.equal(why({ policy: { ...policy, ceiling: "T9" } }), "policy_invalid");
  // Even with everything at T4, tools the MVP does not offer are denied.
  const top = { policy: { ...policy, ceiling: "T5" }, consent: { ...consent, tier: "T5" } };
  for (const t of ["list_dashboards", "workspace_list", "source_list", "source_describe", "get_dashboard", "workspace_get", "source_query", "workspace_home", "navigate_back"])
    assert.equal(decide({ identity: id, tool: t, ...top }).reason, "not_offered_in_mvp", t);
  // The MVP set: status and navigation of destinations, and opening asks for explicit confirmation.
  // R1 adds the static document schema and the pending-only dashboard proposal, both T1. Nothing above T1 (source names, definitions, values) is opened.
  for (const t of ["nexus_status", "destination_list", "destination_open", "schema_get", "propose_dashboard"]) assert.equal(decide({ identity: id, tool: t, policy, consent }).allow, true, t);
  assert.equal(decide({ identity: id, tool: "propose_dashboard", policy, consent }).confirm, false);
  assert.equal(decide({ identity: id, tool: "destination_open", policy, consent }).confirm, true);
  assert.equal(decide({ identity: id, tool: "destination_list", policy, consent }).confirm, false);
});

test("never available: whoami and the four document-write tools are denied at every setting", () => {
  const top = { policy: { ...policy, ceiling: "T4" }, consent: { ...consent, tier: "T4" } };
  for (const t of ["whoami", ...WRITE]) { assert.equal(decide({ identity: id, tool: t, ...top }).reason, "never_available", t); assert.equal(classify(t).tier, null); }
});

test("unknown tools and prototype names are denied", () => {
  for (const t of ["", "nope", "__proto__", "constructor", "toString", "hasOwnProperty", "DESTINATION_LIST", " destination_list", undefined, null, 5, {}, ["destination_list"]])
    assert.equal(why({ tool: t }), "unknown_tool", String(t));
  assert.equal(classify("constructor"), undefined);
});

test("invalid and missing identity is denied before anything else", () => {
  const bad = [undefined, null, "user_alice", 5, [], {}, { ...id, userId: "" }, { ...id, orgId: "" }, { ...id, clientId: "" }, { ...id, userId: undefined },
    { ...id, userId: 5 }, { ...id, orgId: null }, { ...id, userId: "a b" }, { ...id, userId: "a|b" }, { ...id, orgId: "x".repeat(129) },
    { ...id, clientId: "has space" }, { ...id, clientId: "tab\t" }, { ...id, clientId: "x".repeat(513) }, { ...id, userId: "user\u0000" }];
  for (const identity of bad) assert.equal(why({ identity }), "invalid_identity", JSON.stringify(identity));
  assert.equal(verifiedIdentity({ ...id, extra: "ignored" }) !== null, true);
  assert.deepEqual(Object.keys(verifiedIdentity({ ...id, extra: "ignored" })).sort(), ["clientId", "orgId", "userId"]);
});

test("identity and consent in tool arguments are never trusted", () => {
  const forged = { userId: "user_bob", orgId: "org_b", clientId: "client_y", consent: { ...consent, userId: "user_bob" }, tier: "T4" };
  const base = decide({ identity: id, tool: "destination_list", policy });
  assert.equal(base.allow, false);
  // Extra fields on the input, such as the call's arguments, are not read.
  assert.deepEqual(decide({ identity: id, tool: "destination_list", policy, arguments: forged, args: forged, userId: "user_bob", orgId: "org_b", clientId: "client_y", tier: "T4" }), base);
  assert.equal(decide({ identity: id, tool: "destination_list", policy, consent, arguments: forged }).allow, true);
  assert.equal(decide({ identity: id, tool: "destination_list", policy, consent: { ...consent, userId: "user_bob" }, arguments: { userId: "user_alice" } }).allow, false);
});

test("fail closed: hostile or throwing inputs deny and never throw", () => {
  const thrower = { get userId() { throw new Error("boom"); }, orgId: "org_a", clientId: "client_x" };
  assert.equal(why({ identity: thrower }), "error");
  assert.equal(why({ policy: { get version() { throw new Error("boom"); } } }), "error");
  assert.equal(why({ consent: { get userId() { throw new Error("boom"); }, policyVersion: POLICY_VERSION, tier: "T1" } }), "error");
  assert.equal(why({ tool: { toString() { throw new Error("boom"); } } }), "unknown_tool");
  const circular = {}; circular.self = circular;
  assert.equal(decide({ identity: id, tool: "destination_list", policy: circular, consent: circular }).allow, false);
  assert.equal(Object.isFrozen(decide({})), true);
});

test("classification is complete: every tool Nexus registers is classified, and nothing else is", () => {
  const registered = [...readFileSync(new URL("../src/tools.mjs", import.meta.url), "utf8").matchAll(/^\s*tool\("([a-z_]+)"/gm)].map((m) => m[1]).sort();
  assert.equal(registered.length, 22);
  assert.deepEqual(Object.keys(TOOLS).sort(), registered);
  assert.deepEqual(TIERS, ["T0", "T1", "T2", "T3", "T4", "T5"]);
  assert.deepEqual([classify("get_dashboard").tier, classify("source_query").tier], ["T4", "T5"], "definitions and source data are separate categories");
  assert.equal(Object.isFrozen(TOOLS) && Object.isFrozen(TOOLS.nexus_status), true);
});

test("the policy is pure, only the listed modules use it, and the four write handlers are kept", () => {
  const dir = new URL("../src/", import.meta.url);
  const own = readFileSync(new URL("egress-policy.mjs", dir), "utf8");
  assert.doesNotMatch(own, /^\s*import\s/m); // no imports: no fs, no network, no clock
  assert.doesNotMatch(own, /\bfetch\b|process\.|Date\.|Math\.random|require\(/);
  for (const f of readdirSync(dir, { recursive: true }).filter((x) => String(x).endsWith(".mjs") && !String(x).endsWith("egress-policy.mjs")))
    if (!["egress-dryrun.mjs", "log-safe.mjs", "consent.mjs"].includes(String(f))) assert.doesNotMatch(readFileSync(new URL(String(f), dir), "utf8"), /egress-policy/, `${f} must not import the policy (B-5.2.2: only the dry-run observer and log-safe do)`);
  const tools = readFileSync(new URL("tools.mjs", dir), "utf8");
  for (const w of WRITE) { assert.match(tools, new RegExp(`tool\\("${w}"`)); assert.equal(NEEDS[w], "nexus:dashboards.write"); assert.deepEqual(TOOL_REGISTRY.find((e) => e.name === w), { ...TOOL_REGISTRY.find((e) => e.name === w), access: "write", surfaces: [] }); } // was a text match on authz.mjs; NEEDS is now derived from the registry, so the same property is checked on the values
  assert.match(readFileSync(new URL("app.mjs", dir), "utf8"), /createMcpHandler\(\(\) => buildServer\(actor, store, hub, \{ external, commit, fingerprint: workspaceFingerprint, publicOrigin: origin \}\)\)/);
});
