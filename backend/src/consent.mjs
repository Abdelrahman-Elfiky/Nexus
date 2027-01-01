// MEMORY-ONLY consent grants. Nothing here is ever written to disk or read back: a restart removes every grant and the list of
// messages that may be sent. The audit file is history only and is never read. Default deny everywhere.
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { createAudit } from "./audit.mjs";
import { createSwitches } from "./switches.mjs";
import { hasSecret, minimizeResult } from "./content.mjs";
import { membershipIdOf } from "./authz.mjs";
import { classify, decide, isClientId, POLICY_VERSION } from "./egress-policy.mjs";
import { clientLabel } from "./log-safe.mjs";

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
export function createConsent({ store, lock = null, providerIdentity = null, now = Date.now, ttlMs = GRANT_TTL_MS, audit = undefined, switches = undefined }) {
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

  /** The recipient a request concerns, derived by the server. Null if it can never hold consent. */
  function target(actor, kind, clientId) {
    if (kind === "chat") { const p = providerKey(); return p ? { recipient: p, clientId: CHAT_CLIENT } : null; }
    if (kind !== "mcp" || !isClientId(clientId) || clientId === "unknown" || clientId === CHAT_CLIENT) return null;
    return { recipient: clientId, clientId };
  }

  /** True only if this exact grant may be used right now. A grant that can never be valid again is removed. */
  function alive(g) {
    try {
      const key = keyOf(g, g.kind, g.recipient);
      if (grants.get(key) !== g) return false;
      const t = now();
      if (t >= g.expiresAt || t < g.grantedAt || g.policyVersion !== POLICY_VERSION || store.isRevoked(g.userId, g.clientId) || store.connectionEpoch(g.userId, g.clientId) !== g.epoch ||
        (g.kind === "chat" && providerKey() !== g.recipient)) { grants.delete(key); bump(key); return false; }
      // The organization switch going off ends the grant for good: turning it on again restores nothing.
      if (switches.stamp(g.orgId) !== g.switchStamp) { grants.delete(key); bump(key); return false; }
      if (lock?.held() !== true || blocked.has(who(g))) return false;
      return g.kind !== "chat" || store.role(g.userId, g.orgId) === "editor";
    } catch { return false; }
  }

  const allowsTool = (g, tool) => decide({
    identity: { userId: g.userId, orgId: g.orgId, clientId: g.clientId }, tool,
    policy: { version: POLICY_VERSION, globalEnabled: true, orgEnabled: true, ceiling: "T1" },
    consent: { userId: g.userId, orgId: g.orgId, clientId: g.clientId, tier: g.tier, policyVersion: g.policyVersion, revokedAt: null },
  }).allow === true;

  function grant(actor, { kind, clientId, tier, revision } = /** @type {any} */ ({})) {
    const no = (reason) => ({ ok: false, reason });
    const to = target(actor, kind, clientId);
    if (!to) return no(kind === "chat" ? "no_provider" : "unknown_recipient");
    if (kind === "mcp" && !seen.get(who(actor))?.has(to.clientId)) return no("unknown_recipient");
    if (tier !== "T0" && tier !== "T1") return no("tier_unavailable");
    if (lock?.held() !== true) return no("instance_not_exclusive");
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
    if (!audit.append("grant", { user: actor.userId, org: actor.orgId, client: clientLabel(to.clientId) ?? undefined, tier, policy: POLICY_VERSION })) return no("audit_unavailable");
    const t = now();
    bump(key);
    // A replacement grant starts with nothing visible to the recipient.
    grants.set(key, { kind, userId: actor.userId, orgId: actor.orgId, clientId: to.clientId, recipient: to.recipient, tier, policyVersion: POLICY_VERSION,
      membershipId: actor.membershipId, grantedAt: t, expiresAt: t + ttlMs, epoch: store.connectionEpoch(actor.userId, to.clientId), switchStamp, messages: new Set() });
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
    if (!audit.append("revoke", { user: actor.userId, org: actor.orgId, client: clientLabel(kind === "chat" ? CHAT_CLIENT : clientId) ?? undefined, policy: POLICY_VERSION })) {
      blocked.add(who(actor));
      notify();
      return { ok: false, reason: "audit_failed" };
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
    if (ended) notify();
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

  return {
    grant, revoke, describe, chatTurn, mcpGuard, membership, switches,
    clients: (actor) => [...(seen.get(who(actor)) ?? [])],
    provider: () => { if (!providerKey()) return null; const i = identity(); return { vendor: i.vendor, endpoint: i.endpoint, model: i.model, account: i.account }; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
