// PURE egress policy. Enforced through src/consent.mjs; also read by the observation-only dry run.
//
// Categories (tiers): T0 conversation, T1 navigation, T2 inventory, T3 schema, T4 definitions, T5 source data. Only T0 and T1 can
// be consented to; a tool result has the category of its tool.
//
// Question answered: may THIS verified user, in THIS organization, through THIS client, send THIS tool's result to an
// external AI recipient? Default answer: NO. Every MCP client is treated as a potential external recipient.
//
// Rules this module enforces:
//   - Identity (userId, orgId, clientId) comes only from the caller's verified actor. Tool arguments are never read.
//   - Consent is a record supplied by the caller. It counts only if every bound field matches the request:
//     user, organization, client, policy version, not revoked, tier at or above the tool's tier.
//   - Layers: global switch, organization switch and ceiling, user consent. All must allow. Anything missing,
//     malformed or throwing means deny.
//   - No persistence, no I/O, no network, no imports, no clock. Consent persistence and enforcement are later stages.
//
// Proposal only (see PHASE-B-DATA-PRIVACY-PLAN.md). Item-level allowance (a single destination) is not modelled here.

export const POLICY_VERSION = 3; // 2: T2 is grantable, for the MCP tool user_source_list only (names and columns of the person's own uploads)

/** Capability tiers, lowest to highest. T0 = conversation only (no tools). */
export const TIERS = Object.freeze(["T0", "T1", "T2", "T3", "T4", "T5"]);
const rank = (t) => TIERS.indexOf(t);

const entry = (tier, kind, mvpOffered, confirm = false) => Object.freeze({ tier, kind, mvpOffered, confirm });

/**
 * Every tool Nexus registers. `tier: null` means never available to an external recipient.
 * mvpOffered: whether the MVP allows it at all (T1 minus the tools still undecided: D5, D6).
 * confirm: an explicit user confirmation is required (M4).
 */
export const TOOLS = Object.freeze({
  nexus_status: entry("T1", "status", true),
  destination_list: entry("T1", "navigation-metadata", true),
  destination_open: entry("T1", "navigation-action", true, true),
  workspace_home: entry("T1", "navigation-action", false, true), // D5: not offered in the MVP
  navigate_back: entry("T1", "navigation-action", false, true), // D5: not offered in the MVP
  schema_get: entry("T1", "static-schema", true), // R1: offered, static document format only (no source names or values)
  propose_dashboard: entry("T1", "dashboard-proposal", true), // R1: records a pending proposal; a person approves it in Nexus
  propose_source: entry("T3", "source-proposal", true), // T3 (policy 3): the assistant may SEND a data file to Nexus as a PENDING proposal. Nothing flows to it; the person approves in the app.
  user_source_list: entry("T2", "source-metadata", true), // names, row counts and column names/types of the person's OWN uploads. Never values.
  dashboard_overview: entry("T2", "metadata", true), // titles, ids, widget types and titles of the person's OWN dashboards and their pending proposals. Never values or chart data.
  list_dashboards: entry("T2", "metadata", false),
  workspace_list: entry("T2", "metadata", false),
  source_list: entry("T2", "metadata", false),
  source_describe: entry("T3", "schema", false),
  get_dashboard: entry("T4", "business-data", false),
  workspace_get: entry("T4", "business-data", false),
  source_query: entry("T5", "business-data", false),
  whoami: entry(null, "identity", false),
  create_dashboard: entry(null, "document-write", false),
  update_dashboard: entry(null, "document-write", false),
  workspace_create: entry(null, "document-write", false),
  workspace_update: entry(null, "document-write", false),
});

/** The classification of a tool, or undefined when unknown. Never inherits from Object.prototype. */
export const classify = (tool) => (typeof tool === "string" && Object.hasOwn(TOOLS, tool) ? TOOLS[tool] : undefined);

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CLIENT = /^[\x21-\x7e]{1,512}$/; // printable ASCII without spaces; a client id can be a URL

export const isId = (v) => typeof v === "string" && ID.test(v);
export const isClientId = (v) => typeof v === "string" && CLIENT.test(v);

/** Valid only if all three are well-formed strings. Returns the clean identity or null. */
export function verifiedIdentity(identity) {
  if (!identity || typeof identity !== "object") return null;
  const { userId, orgId, clientId } = identity;
  if (typeof userId !== "string" || !ID.test(userId)) return null;
  if (typeof orgId !== "string" || !ID.test(orgId)) return null;
  if (typeof clientId !== "string" || !CLIENT.test(clientId)) return null;
  return { userId, orgId, clientId };
}

const deny = (reason, extra = {}) => Object.freeze({ allow: false, reason, ...extra });

/**
 * @param {{ identity: {userId:string, orgId:string, clientId:string}, tool: string,
 *           policy: {version:number, globalEnabled:boolean, orgEnabled:boolean, ceiling:string},
 *           consent: {userId:string, orgId:string, clientId:string, tier:string, policyVersion:number, revokedAt?:unknown}|null|undefined }} input
 *   `identity` must come from the verified token/session. Any `arguments` field on the input is ignored.
 * @returns {{allow:boolean, reason:string, tier?:string, confirm?:boolean}}
 */
export function decide(input) {
  try {
    const id = verifiedIdentity(input?.identity);
    if (!id) return deny("invalid_identity");
    const spec = classify(input?.tool);
    if (!spec) return deny("unknown_tool");
    if (spec.tier === null) return deny("never_available");

    const p = input?.policy;
    if (!p || typeof p !== "object") return deny("policy_missing");
    if (p.version !== POLICY_VERSION) return deny("policy_version_mismatch");
    if (p.globalEnabled !== true) return deny("global_off");
    if (p.orgEnabled !== true) return deny("org_off");
    if (rank(p.ceiling) < 0) return deny("policy_invalid");
    if (rank(spec.tier) > rank(p.ceiling)) return deny("tier_above_ceiling", { tier: spec.tier });
    if (!spec.mvpOffered) return deny("not_offered_in_mvp", { tier: spec.tier });

    const c = input?.consent;
    if (!c || typeof c !== "object") return deny("no_consent", { tier: spec.tier });
    if (c.revokedAt !== undefined && c.revokedAt !== null) return deny("consent_revoked", { tier: spec.tier });
    if (c.policyVersion !== POLICY_VERSION) return deny("consent_version_mismatch", { tier: spec.tier });
    if (c.userId !== id.userId) return deny("consent_user_mismatch", { tier: spec.tier });
    if (c.orgId !== id.orgId) return deny("consent_org_mismatch", { tier: spec.tier });
    if (c.clientId !== id.clientId) return deny("consent_client_mismatch", { tier: spec.tier });
    if (rank(c.tier) < 0) return deny("consent_invalid", { tier: spec.tier });
    if (rank(spec.tier) > rank(c.tier)) return deny("tier_above_consent", { tier: spec.tier });

    return Object.freeze({ allow: true, reason: "allowed", tier: spec.tier, confirm: spec.confirm });
  } catch {
    return deny("error"); // fail closed, whatever went wrong
  }
}
