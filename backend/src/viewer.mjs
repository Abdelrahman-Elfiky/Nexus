// How a registered destination is shown inside Nexus, with the narrowest policy the architecture allows.
//
// The Nexus page itself may frame only its own origin (`frame-src 'self'`). To show a destination, the signed-in tab asks the
// server for a ticket (an authenticated call: the server checks session, membership, ownership and the stored address). The
// tab then loads `/view/<ticket>` in a same-origin frame. That response is a tiny page whose own CSP lets it frame exactly ONE
// origin: the destination's, taken from the server's store, never from the browser. The destination is then framed inside
// that page, sandboxed. Nothing is proxied, no header of the destination is touched, and no credential passes through Nexus.
//
// The ticket is a capability in a URL, which is why it is: random (128 bits), single use, short lived, bound to one user,
// organization and destination, never logged, and the page it opens is served with `Referrer-Policy: no-referrer`.
import { randomBytes } from "node:crypto";
import { ID, checkUrl } from "./destinations.mjs";

export const TICKET = /^[A-Za-z0-9_-]{22,64}$/;
export const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-downloads";

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export class ViewerTickets {
  constructor({ now = Date.now, ttlMs = 30000, maxOutstanding = 10, maxPerMinute = 60 } = {}) {
    Object.assign(this, { now, ttlMs, maxOutstanding, maxPerMinute });
    this.tickets = new Map();
    this.recent = new Map();
  }
  #prune() {
    const t = this.now();
    for (const [id, x] of this.tickets) if (x.expiresAt <= t) this.tickets.delete(id);
    for (const [u, l] of this.recent) { const keep = l.filter((x) => t - x < 60000); if (keep.length) this.recent.set(u, keep); else this.recent.delete(u); }
  }
  /** @returns {{ok:true, ticket:string} | {ok:false, code:string}} */
  issue({ userId, orgId, destinationId, clientId, epoch }) {
    this.#prune();
    if (typeof userId !== "string" || typeof orgId !== "string" || typeof destinationId !== "string" || !ID.test(destinationId)) return { ok: false, code: "invalid" };
    const recent = this.recent.get(userId) ?? [];
    if (recent.length >= this.maxPerMinute || [...this.tickets.values()].filter((x) => x.userId === userId).length >= this.maxOutstanding) return { ok: false, code: "rate_limited" };
    recent.push(this.now()); this.recent.set(userId, recent);
    const ticket = randomBytes(16).toString("base64url");
    this.tickets.set(ticket, { userId, orgId, destinationId, clientId, epoch, expiresAt: this.now() + this.ttlMs });
    return { ok: true, ticket };
  }
  /** Single use: the ticket is gone after the first look, valid or not. */
  take(ticket) {
    this.#prune();
    if (typeof ticket !== "string" || !TICKET.test(ticket)) return null;
    const x = this.tickets.get(ticket) ?? null;
    this.tickets.delete(ticket);
    return x;
  }
}

/**
 * Everything the server must be sure of before a destination is framed. `destination` comes from the store, never from the
 * request. Returns the origin to allow and the address to load, or why not.
 */
export function framePlan({ destination, userId, orgId, nexusOrigin, devLoopback }) {
  if (!destination || destination.ownerId !== userId || destination.orgId !== orgId) return { ok: false, code: "not_found" };
  const checked = checkUrl(destination.definition.url, { devLoopback });
  // A stored address that is not acceptable HERE (for example a development address in a production server) is never framed.
  if (!checked.ok) return { ok: false, code: "not_allowed" };
  // A page of Nexus's own origin could remove its sandbox, so Nexus never frames itself.
  if (checked.value.origin === nexusOrigin) return { ok: false, code: "same_origin" };
  return { ok: true, origin: checked.value.origin, url: checked.value.url, name: destination.definition.name };
}

export const viewerCsp = (origin) => `default-src 'none'; script-src 'self'; style-src 'self'; frame-src ${origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;

export const viewerHeaders = (origin) => ({
  "content-type": "text/html; charset=utf-8", "content-security-policy": viewerCsp(origin), "x-frame-options": "SAMEORIGIN",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
});

export const viewerPage = ({ url, name }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(name)}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app/viewer-frame.css"></head>
<body><iframe id="site" src="${escape(url)}" title="${escape(name)}" sandbox="${SANDBOX}" referrerpolicy="no-referrer" allow="fullscreen"></iframe>
<script src="/app/viewer-frame.js"></script></body></html>
`;
