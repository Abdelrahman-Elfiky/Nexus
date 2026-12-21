// AUTHORIZATION only: what may this authenticated principal do? Nexus decides, not Clerk. Default deny.
import { SCOPE_READ, SCOPE_WRITE } from "./config.mjs";

export const NEEDS = { whoami: SCOPE_READ, list_dashboards: SCOPE_READ, get_dashboard: SCOPE_READ, create_dashboard: SCOPE_WRITE, update_dashboard: SCOPE_WRITE,
  schema_get: SCOPE_READ, source_list: SCOPE_READ, source_describe: SCOPE_READ, source_query: SCOPE_READ,
  workspace_list: SCOPE_READ, workspace_get: SCOPE_READ, workspace_create: SCOPE_WRITE, workspace_update: SCOPE_WRITE,
  // Navigation: reading is the read scope. Moving the user's screen is an action, so it takes the write scope AND the editor
  // role, exactly like the tools that change documents. No new scope exists and none is needed.
  destination_list: SCOPE_READ, nexus_status: SCOPE_READ, destination_open: SCOPE_WRITE, workspace_home: SCOPE_WRITE, navigate_back: SCOPE_WRITE };

/** A membership lookup answers the membership's own ID, false/null for "not a member", or (no identity) true. */
export const membershipIdOf = (answer) => typeof answer === "string" && /^[\x21-\x7e]{1,200}$/.test(answer) ? answer : null;

/** Checks everything that does not depend on one particular dashboard. */
export async function admit(principal, { store, isMember }) {
  if (!principal.orgId) return { ok: false, reason: "token names no organization" };
  if (store.isRevoked(principal.userId, principal.clientId)) return { ok: false, reason: "this connection was disconnected in Nexus" };
  let member = false;
  try { member = await isMember(principal.userId, principal.orgId); } catch { return { ok: false, reason: "membership could not be confirmed" }; }
  if (!member) return { ok: false, reason: "not a member of the organization" };
  // The membership instance, when the lookup names one. Always overwritten: a principal can never bring its own.
  return { ok: true, actor: { ...principal, role: store.role(principal.userId, principal.orgId), membershipId: membershipIdOf(member) } };
}

/**
 * Destinations and groups. Anyone with the read scope may read their own. Changing them is allowed only for the
 * signed-in browser user (`viaSession`, set by the session verifier and by nothing else): an OAuth access token,
 * whatever scopes it holds, can never create, change or delete one. Capability is checked before existence, so
 * a refused write never tells a caller whether an object exists.
 */
export function allowedDestination(actor, action, doc) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  const write = action === "create" || action === "update" || action === "delete";
  if (!["list", "read"].includes(action) && !write) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(SCOPE_READ)) return { ok: false, code: "insufficient_scope" };
  if (write && (actor.viaSession !== true || actor.role !== "editor")) return { ok: false, code: "forbidden" };
  if (doc !== undefined && (doc === null || doc.orgId !== actor.orgId || doc.ownerId !== actor.userId)) return { ok: false, code: "not_found" };
  return { ok: true };
}

const named = (x) => typeof x === "string" && x !== "";
/** A principal without a user, an organization and scopes is no principal: two missing values must never "match". */
const complete = (actor) => named(actor?.userId) && named(actor?.orgId) && Array.isArray(actor.scopes);

/**
 * The browser side of the Claude link (stream, state, acknowledgements). Only a verified browser session may use it, never an
 * OAuth access token, and only a user who could be sent navigation commands at all (editor role): the same rule the MCP
 * tools apply, checked again here so that neither side relies on the other.
 */
export function allowedSession(actor) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (actor.viaSession !== true) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(SCOPE_READ)) return { ok: false, code: "insufficient_scope" };
  if (actor.role !== "editor") return { ok: false, code: "forbidden" };
  return { ok: true };
}

/**
 * Conversations. Private to their owner: a signed-in browser session only (an OAuth token, whatever its scopes, can never read
 * or write a conversation). Anything that can later cause an action (sending a message, cancelling, binding a tab) also needs
 * the editor role, like navigation. Another person's conversation is indistinguishable from a missing one.
 */
export function allowedChat(actor, action, doc) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (!["list", "create", "read", "delete", "send", "cancel", "bind"].includes(action)) return { ok: false, code: "forbidden" };
  if (actor.viaSession !== true) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(SCOPE_READ)) return { ok: false, code: "insufficient_scope" };
  if (["send", "cancel", "bind"].includes(action) && actor.role !== "editor") return { ok: false, code: "forbidden" };
  if (doc !== undefined && (doc === null || doc.orgId !== actor.orgId || doc.ownerId !== actor.userId)) return { ok: false, code: "not_found" };
  return { ok: true };
}

// `dashboard` is any owned document (dashboard or workspace): the same organization AND owner rule applies.
export function allowed(actor, tool, dashboard) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (!Object.hasOwn(NEEDS, tool)) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(NEEDS[tool])) return { ok: false, code: "insufficient_scope" };
  if (NEEDS[tool] === SCOPE_WRITE && actor.role !== "editor") return { ok: false, code: "forbidden" };
  // Another tenant's or another user's dashboard is indistinguishable from a missing one.
  if (dashboard !== undefined && (dashboard === null || dashboard.orgId !== actor.orgId || dashboard.ownerId !== actor.userId)) return { ok: false, code: "not_found" };
  return { ok: true };
}
