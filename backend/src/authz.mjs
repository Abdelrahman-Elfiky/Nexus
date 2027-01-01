// AUTHORIZATION only: what may this authenticated principal do? Nexus decides, not Clerk. Default deny.
import { SCOPE_READ, SCOPE_WRITE } from "./config.mjs";
import { needsFrom, registryByName, roleOf } from "./tool-registry.mjs";

// Derived from the tool registry (tool-registry.mjs), the one declaration of every tool: read access needs the read scope,
// navigation and writes need the write scope (and the editor role, below). A tool the registry does not declare is not here: default deny.
export const NEEDS = needsFrom();

/** A membership lookup answers the membership's own ID, false/null for "not a member", or (no identity) true. */
export const membershipIdOf = (answer) => typeof answer === "string" && /^[\x21-\x7e]{1,200}$/.test(answer) ? answer : null;

/** Checks everything that does not depend on one particular dashboard. */
export async function admit(principal, { store, isMember, allowDeletionPending = false }) {
  if (!principal.orgId) return { ok: false, reason: "token names no organization" };
  // A closed (deletion requested) account is refused on every surface, for every token and session, however it was issued. Only the account's own
  // status/cancel routes ask to see past this (app.mjs), and they do not go through commit().
  if (allowDeletionPending !== true && store.deletionOf(principal.userId)) return { ok: false, reason: "account deletion requested" };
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

/**
 * A workspace's external-AI sharing switch. Anyone signed in on the phone may READ their own workspace's status. CHANGING it is security-sensitive and needs all of:
 * a verified human session (never an OAuth/MCP token), the editor role, and being the workspace's OWNER (the person it was provisioned for: store.workspaceOf(user) === org).
 * `owns` is computed by the caller from the store, never from anything the client sent.
 */
export function allowedSharing(actor, action, owns) {
  if (!complete(actor) || actor.viaSession !== true) return { ok: false, code: "forbidden" };
  if (action === "read") return { ok: true };
  if (action !== "enable" && action !== "disable") return { ok: false, code: "forbidden" };
  return actor.role === "editor" && owns === true ? { ok: true } : { ok: false, code: "forbidden" };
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

/**
 * Dashboard proposals. Reviewing, approving and rejecting are for the signed-in person only: a verified browser or mobile session
 * (`viaSession`), never an OAuth access token, whatever its scopes, so the client that proposed (Claude) can never approve its own
 * proposal. Approving and rejecting also need the editor role. Another person's proposal is indistinguishable from a missing one.
 */
export function allowedProposal(actor, action, doc) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (!["list", "read", "approve", "reject"].includes(action)) return { ok: false, code: "forbidden" };
  if (actor.viaSession !== true) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(SCOPE_READ)) return { ok: false, code: "insufficient_scope" };
  if (["approve", "reject"].includes(action) && actor.role !== "editor") return { ok: false, code: "forbidden" };
  if (doc !== undefined && (doc === null || doc.orgId !== actor.orgId || doc.ownerId !== actor.userId)) return { ok: false, code: "not_found" };
  return { ok: true };
}

/** Data-file proposals: the same rule as dashboard proposals. The signed-in person only, never an OAuth token, so the assistant that sent a file can never approve it. */
export function allowedSourceProposal(actor, action, doc) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (!["list", "read", "approve", "reject"].includes(action)) return { ok: false, code: "forbidden" };
  if (actor.viaSession !== true) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(SCOPE_READ)) return { ok: false, code: "insufficient_scope" };
  if (["approve", "reject"].includes(action) && actor.role !== "editor") return { ok: false, code: "forbidden" };
  if (doc !== undefined && (doc === null || doc.orgId !== actor.orgId || doc.ownerId !== actor.userId)) return { ok: false, code: "not_found" };
  return { ok: true };
}

/**
 * Uploaded data sources: a verified human session only (viaSession), never an OAuth token, so Claude or any other MCP client can neither
 * upload, list, read nor delete one. Reading needs the read scope; uploading, deleting and creating a dashboard from one need the editor role.
 */
export function allowedSource(actor, action) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (!["list", "read", "create", "delete", "map"].includes(action)) return { ok: false, code: "forbidden" };
  if (actor.viaSession !== true) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(SCOPE_READ)) return { ok: false, code: "insufficient_scope" };
  if (action !== "list" && action !== "read" && actor.role !== "editor") return { ok: false, code: "forbidden" };
  return { ok: true };
}

// `dashboard` is any owned document (dashboard or workspace): the same organization AND owner rule applies.
export function allowed(actor, tool, dashboard) {
  if (!complete(actor)) return { ok: false, code: "forbidden" };
  if (!Object.hasOwn(NEEDS, tool)) return { ok: false, code: "forbidden" };
  if (!actor.scopes.includes(NEEDS[tool])) return { ok: false, code: "insufficient_scope" };
  // The role each tool needs comes from the registry: navigation, writes and proposals need an editor.
  if (roleOf(registryByName().get(tool)) === "editor" && actor.role !== "editor") return { ok: false, code: "forbidden" };
  // Another tenant's or another user's dashboard is indistinguishable from a missing one.
  if (dashboard !== undefined && (dashboard === null || dashboard.orgId !== actor.orgId || dashboard.ownerId !== actor.userId)) return { ok: false, code: "not_found" };
  return { ok: true };
}
