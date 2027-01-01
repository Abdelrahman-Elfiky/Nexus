// Consent grants. CHAT grants (the in-app assistant) are MEMORY-ONLY and end after GRANT_TTL_MS or at a restart, with the list of messages that may be sent.
// MCP grants (an outside assistant such as Claude) are what the PERSON chose in the phone app: they are DURABLE (grant-store.mjs), have NO clock expiry, and
// survive a restart. They end only when the person turns them off, the workspace switch ends or changes, the connection is disconnected, the membership
// ends or changes, or the policy version changes. Nothing is ever migrated or restored from the audit file, which is history only and is never read.
// Default deny everywhere.
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { createAudit } from "./audit.mjs";
import { createSwitches } from "./switches.mjs";
import { createGrantStore } from "./grant-store.mjs";
import { hasSecret, minimizeResult } from "./content.mjs";
import { membershipIdOf } from "./authz.mjs";
import { classify, decide, isClientId, POLICY_VERSION } from "./egress-policy.mjs";
import { clientLabel } from "./log-safe.mjs";
import { egressFrom } from "./tool-registry.mjs";
import { TOOLS as CLASSIFICATION } from "./egress-policy.mjs";

/** The import-free classification table must equal the registry's declarations (the registry is authoritative). Throws on any difference. */
export function verifyClassification(table = CLASSIFICATION, declared = egressFrom()) {
  const names = Object.keys(declared);
  if (Object.keys(table).sort().join() !== [...names].sort().join()) throw new Error("tool classification: the tools classified differ from the tools the registry declares");
  for (const n of names) for (const k of ["tier", "kind", "mvpOffered", "confirm"]) if (table[n][k] !== declared[n][k]) throw new Error(`tool classification: ${n}.${k} differs from the registry`);
}
verifyClassification(); // at load: an inconsistent classification stops the server from starting

export const CHAT_CLIENT = "nexus-web";
export const GRANT_TTL_MS = 8 * 3600 * 1000;
const PROVIDER_FIELDS = ["vendor", "endpoint", "model", "account", "configVersion"];

/** A stable id for exactly one provider configuration, from trusted server configuration only. Null if anything is missing. */
export function providerIdentityKey(identity) {
  if (!identity || typeof identity !== "object" || Object.keys(identity).length !== PROVIDER_FIELDS.length) return null;
  const values = PROVIDER_FIELDS.map((k) => identity[k]);
  if (!values.every((v) => typeof v === "string" && /^[\x20-\x7e]{1,200}$/.test(v))) return null;
  return `p_${createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32)}`;
}

/**
 * @param {{ store: any, lock?: {held: () => boolean}|null, providerIdentity?: object|(() => object)|null, now?: () => number, ttlMs?: number,
 *           audit?: any, switches?: any }} o   Without a held instance lock no grant can exist.
 */
export function createConsent({ store, lock = null, providerIdentity = null, now = Date.now, ttlMs = GRANT_TTL_MS, audit = undefined, switches = undefined, grantsPath = undefined }) {
  const dir = dirname(store.path);
  audit ??= createAudit(join(dir, "consent-audit.jsonl"), { now });
  switches ??= createSwitches(join(dir, "egress-switches.json"), { audit, now });
  const boot = randomUUID().slice(0, 8);
  const grants = new Map(), revisions = new Map(), blocked = new Set(), seen = new Map(), listeners = new Set();

  const identity = () => (typeof providerIdentity === "function" ? providerIdentity() : providerIdentity);
  const providerKey = () => { try { return providerIdentityKey(identity()); } catch { return null; } };
  const who = (actor) => `${actor.orgId}|${actor.userId}`;
  const keyOf = (actor, kind, recipient) => JSON.stringify([actor.orgId, actor.userId, kind, recipient]);
  const revisionOf = (key) => `${boot}.${revisions.get(key) ?? 0}`;
  const bump = (key) => revisions.set(key, (revisions.get(key) ?? 0) + 1);
  const notify = () => { for (const fn of listeners) { try { fn(); } catch { /* one listener never stops revocation */ } } };

  // Durable MCP grants: loaded once, here, exactly as stored. A file that is damaged or incompatible was set aside and means "no grants"; if it could not even
  // be set aside, no MCP grant can be made. Loading never grants anything new, and every loaded grant is checked again by alive() before each use.
  const gstore = createGrantStore(grantsPath ?? join(dir, "consent-grants.json"), { isClientId: (v) => isClientId(v) && v !== "unknown" && v !== CHAT_CLIENT, policyVersion: POLICY_VERSION, now }); // the same recipients target() accepts
  let storageUsable = true;
  { const loaded = gstore.load(); storageUsable = loaded.usable;
    for (const g of loaded.grants) { grants.set(keyOf(g, "mcp", g.recipient), { ...g, expiresAt: null, messages: new Set() }); const set = seen.get(who(g)) ?? new Set(); set.add(g.clientId); seen.set(who(g), set); } }
  const persist = () => { try { gstore.save([...grants.values()].filter((g) => g.kind === "mcp")); return true; } catch { return false; } };

  /** The recipient a request concerns, derived by the server. Null if it can never hold consent. */
  function target(actor, kind, clientId) {
    if (kind === "chat") { const p = providerKey(); return p ? { recipient: p, clientId: CHAT_CLIENT } : null; }
    if (kind !== "mcp" || !isClientId(clientId) || clientId === "unknown" || clientId === CHAT_CLIENT) return null;
    return { recipient: clientId, clientId };
  }

  /** Ends a grant that can never be valid again. An MCP grant is also removed from durable storage (if that fails the grant is still gone from memory and from every later check). */
  function drop(key, g) { grants.delete(key); bump(key); if (g.kind === "mcp") persist(); }

  /** True only if this exact grant may be used right now. A grant that can never be valid again is removed. */
  function alive(g) {
    try {
      const key = keyOf(g, g.kind, g.recipient);
      if (grants.get(key) !== g) return false;
      const t = now();
      // Only a CHAT grant is bounded by the clock. An MCP grant is the person's standing choice and ends only by the other conditions below.
      if ((g.kind === "chat" && (t >= g.expiresAt || t < g.grantedAt)) || g.policyVersion !== POLICY_VERSION || store.isRevoked(g.userId, g.clientId) || store.connectionEpoch(g.userId, g.clientId) !== g.epoch ||
        (g.kind === "chat" && providerKey() !== g.recipient)) { drop(key, g); return false; }
      // The organization switch going off ends the grant for good: turning it on again restores nothing.
      if (switches.stamp(g.orgId) !== g.switchStamp) { drop(key, g); return false; }
      if (lock?.held() !== true || blocked.has(who(g))) return false;
      return g.kind !== "chat" || store.role(g.userId, g.orgId) === "editor";
    } catch { return false; }
  }

  const allowsTool = (g, tool) => decide({
    identity: { userId: g.userId, orgId: g.orgId, clientId: g.clientId }, tool,
    policy: { version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T3" },
    consent: { userId: g.userId, orgId: g.orgId, clientId: g.clientId, tier: g.tier, policyVersion: g.policyVersion, revokedAt: null },
  }).allow === true;

  function grant(actor, { kind, clientId, tier, revision } = /** @type {any} */ ({})) {
    const no = (reason) => ({ ok: false, reason });
    const to = target(actor, kind, clientId);
    if (!to) return no(kind === "chat" ? "no_provider" : "unknown_recipient");
    if (kind === "mcp" && !seen.get(who(actor))?.has(to.clientId)) return no("unknown_recipient");
    if (tier !== "T0" && tier !== "T1" && !((tier === "T2" || tier === "T3") && kind === "mcp")) return no("tier_unavailable");
    if (lock?.held() !== true) return no("instance_not_exclusive");
    if (kind === "mcp" && !storageUsable) return no("storage_unavailable");
    const switchStamp = switches.stamp(actor.orgId);
    if (switchStamp === null) return no("organization_off");
    if (blocked.has(who(actor))) return no("blocked_until_restart");
    if (store.isRevoked(actor.userId, to.clientId)) return no("disconnected");
    if (kind === "chat" && store.role(actor.userId, actor.orgId) !== "editor") return no("not_allowed");
    const key = keyOf(actor, kind, to.recipient);
    if (revision !== revisionOf(key)) return no("stale");
    // A grant belongs to ONE membership instance. Without an identity for it, no grant can exist.
    if (!membershipIdOf(actor.membershipId)) return no("membership_unknown");
    const current = grants.get(key);
    // T1 is its own, later choice on top of a T0 grant that is in force now.
    if (tier === "T1" && !(current && alive(current))) return no("t0_required");
    // T2 (names and columns of the person's own uploads) is a third, separate choice on top of a T1 grant that is in force now.
    if (tier === "T2" && !(current && alive(current) && (current.tier === "T1" || current.tier === "T2" || current.tier === "T3"))) return no("t1_required");
    // T3 (sending a data file to Nexus for the person to approve) is a fourth, separate choice on top of a T2 grant that is in force now.
    if (tier === "T3" && !(current && alive(current) && (current.tier === "T2" || current.tier === "T3"))) return no("t2_required");
    if (!audit.append("grant", { user: actor.userId, org: actor.orgId, client: clientLabel(to.clientId) ?? undefined, tier, policy: POLICY_VERSION })) return no("audit_unavailable");
    const t = now();
    // A replacement grant starts with nothing visible to the recipient.
    const record = { kind, userId: actor.userId, orgId: actor.orgId, clientId: to.clientId, recipient: to.recipient, tier, policyVersion: POLICY_VERSION,
      membershipId: actor.membershipId, grantedAt: t, expiresAt: kind === "mcp" ? null : t + ttlMs, epoch: store.connectionEpoch(actor.userId, to.clientId), switchStamp, messages: new Set() };
    const previous = grants.get(key);
    grants.set(key, record);
    // An MCP grant exists only once it is on disk. If it cannot be stored it is not granted (and the audit says so).
    if (kind === "mcp" && !persist()) {
      if (previous) grants.set(key, previous); else grants.delete(key);
      persist();
      audit.append("revoke", { user: actor.userId, org: actor.orgId, client: clientLabel(to.clientId) ?? undefined, policy: POLICY_VERSION });
      return no("storage_unavailable");
    }
    bump(key);
    notify();
    return { ok: true };
  }

  /** Always available. Memory first; success is reported only once the audit line is confirmed. */
  function revoke(actor, { kind, clientId } = /** @type {any} */ ({})) {
    const found = [];
    if (kind === "chat") { for (const [key, g] of grants) if (g.kind === "chat" && g.userId === actor.userId && g.orgId === actor.orgId) found.push(key); }
    else if (kind === "mcp" && isClientId(clientId)) found.push(keyOf(actor, "mcp", clientId));
    else return { ok: false, reason: "unknown_recipient" };
    for (const key of found) { grants.delete(key); bump(key); }
    const to = target(actor, kind, clientId);
    if (to && !found.includes(keyOf(actor, kind, to.recipient))) bump(keyOf(actor, kind, to.recipient)); // a grant request prepared before this is stale
    notify();
    // The removal must reach disk too, or a restart would bring the grant back. Memory is already off; if the file cannot be updated nothing more is used for this person.
    const saved = kind === "mcp" ? persist() : true;
    const audited = audit.append("revoke", { user: actor.userId, org: actor.orgId, client: clientLabel(kind === "chat" ? CHAT_CLIENT : clientId) ?? undefined, policy: POLICY_VERSION });
    if (!audited || !saved) {
      blocked.add(who(actor));
      notify();
      return { ok: false, reason: audited ? "storage_failed" : "audit_failed" };
    }
    return { ok: true };
  }

  /**
   * The answer of an authoritative membership lookup. "Not a member" ends every grant of that person in that organization; a
   * different membership ID ends every grant made under the old one, so removal and re-adding never revives consent. Any other
   * answer (no identity, a failed lookup) changes nothing here: nothing is granted or used on the strength of it.
   */
  function membership(userId, orgId, answer) {
    const gone = answer === false || answer === null, id = membershipIdOf(answer);
    if (!gone && !id) return;
    let ended = false;
    for (const [key, g] of grants) if (g.userId === userId && g.orgId === orgId && (gone || g.membershipId !== id)) { grants.delete(key); bump(key); ended = true; }
    if (ended) { persist(); notify(); }
  }

  function describe(actor, kind, clientId) {
    const to = target(actor, kind, clientId);
    if (!to) return null;
    const key = keyOf(actor, kind, to.recipient), g = grants.get(key), active = !!g && alive(g);
    return { tier: active ? g.tier : null, active, expiresAt: active ? g.expiresAt : null, revision: revisionOf(key) };
  }

  /** Everything a single chat reply needs, bound to the grant that exists NOW. Null without one. */
  function chatTurn(actor) {
    const p = providerKey();
    const g = p ? grants.get(keyOf(actor, "chat", p)) : undefined;
    if (!g || g.membershipId !== actor.membershipId || !alive(g)) return null;
    return {
      tier: g.tier,
      membershipId: g.membershipId,
      /** Membership was confirmed removed: the grants of this person in this organization end now. */
      end: () => membership(g.userId, g.orgId, false),
      alive: () => alive(g),
      /** The last check before bytes leave. Synchronous on purpose: nothing may happen between it and the request. */
      gate: (payload) => alive(g) && !hasSecret(payload),
      eligible: (id) => g.messages.has(id),
      remember: (id) => { if (typeof id === "string" && grants.get(keyOf(g, "chat", g.recipient)) === g) g.messages.add(id); },
      allows: (tool) => alive(g) && allowsTool(g, tool),
      needsApproval: (tool) => classify(tool)?.confirm === true,
      nameOf: (destinationId) => {
        const d = typeof destinationId === "string" ? store.destination(destinationId) : null;
        return d && d.orgId === g.orgId && d.ownerId === g.userId ? String(d.definition.name) : null;
      },
      minimize: minimizeResult,
    };
  }

  /** What an MCP client may see and run. Tools that need a person's confirmation have no MCP approval path and are not offered. */
  function mcpGuard(actor) {
    const to = target(actor, "mcp", actor.clientId);
    if (to) { const set = seen.get(who(actor)) ?? new Set(); if (set.size < 50) set.add(to.clientId); seen.set(who(actor), set); }
    return {
      offers: (tool) => classify(tool)?.mvpOffered === true && classify(tool).confirm !== true,
      /** The grant in force now, or null. */
      check(tool) { const g = to ? grants.get(keyOf(actor, "mcp", to.recipient)) : undefined; return g && g.membershipId === actor.membershipId && alive(g) && allowsTool(g, tool) ? g : null; },
      still: (g) => alive(g),
      minimize: minimizeResult,
      secret: hasSecret,
    };
  }

  /** Account deletion: every grant of this person, of any kind, ends now and is removed from disk. Never audited under the raw id here (the caller records the event). */
  function forgetUser(userId) {
    for (const [key, g] of [...grants]) if (g.userId === userId) { grants.delete(key); bump(key); }
    for (const k of [...seen.keys()]) if (k.endsWith(`|${userId}`)) seen.delete(k);
    for (const k of [...blocked]) if (k.endsWith(`|${userId}`)) blocked.delete(k);
    notify();
    return persist();
  }

  return {
    grant, revoke, describe, chatTurn, mcpGuard, membership, switches, forgetUser,
    knownUsers: () => [...new Set([...grants.values()].map((g) => g.userId))],
    clients: (actor) => [...(seen.get(who(actor)) ?? [])],
    provider: () => { if (!providerKey()) return null; const i = identity(); return { vendor: i.vendor, endpoint: i.endpoint, model: i.model, account: i.account }; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
