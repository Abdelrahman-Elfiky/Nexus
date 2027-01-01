// Customer-initiated account deletion (see ACCOUNT-DELETION-DESIGN.md).
//
//   request  -> a persistent tombstone (store.deletions) is written; from that moment EVERY surface refuses the account (authz.admit), sharing is switched off and
//               grants are ended. Nothing is deleted yet: the grace period lets the person cancel.
//   sweep    -> after the grace period each removal step runs, is recorded, and is safe to run again after any failure. The account is "completed" only when
//               (1) every application-managed copy is gone (live files AND backups, verified by scanning for the ids) AND (2) the identity provider confirmed
//               deletion. Neither is ever assumed: an unconfigured or failing provider leaves the status at "awaiting_identity" and is retried.
//
// The identity provider is a boundary (`identity`): this file never needs a Clerk credential and never pretends an external deletion succeeded.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { createAudit } from "./audit.mjs";
import { replaceFile, withLock } from "./file-lock.mjs";
import { deletionRef } from "./store.mjs";

export const GRACE_MS = 7 * 24 * 3600 * 1000;
/** No application-managed backup is kept longer than this, whoever it holds. */
export const BACKUP_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
export const DELETION_ACK = "delete-account-v1";
export const DELETION_PHRASE = "DELETE";
const NONCE_MS = 5 * 60 * 1000;
const sha = (s) => createHash("sha256").update(s).digest("hex");
/** A one-way label that stands in for an id once the account is gone. It is in the audit alphabet. */
export const labelOf = (id) => `h_${sha(`nexus-audit-label|${id}`).slice(0, 16)}`;

/** The identity provider that deletes the person's sign-in account. This default does nothing and says so: it never reports success. */
export const noIdentityProvider = Object.freeze({
  async deleteOrganization() { return { ok: false, code: "not_configured" }; },
  async deleteUser() { return { ok: false, code: "not_configured" }; },
});

/** Clerk's backend API behind the boundary. A missing identity (404) counts as deleted; any other failure is reported as a short code and retried. Never logs a secret. */
export function clerkIdentityProvider(clerk) {
  const run = async (fn) => {
    try { await fn(); return { ok: true }; }
    catch (e) { return e?.status === 404 ? { ok: true } : { ok: false, code: `clerk_${Number.isInteger(e?.status) ? e.status : "error"}` }; }
  };
  return {
    // An organization that has anyone else in it is never deleted with this account.
    async deleteOrganization(orgId) {
      try { const o = await clerk.organizations.getOrganization({ organizationId: orgId }); if ((o?.membersCount ?? 0) > 1) return { ok: true, retained: true }; }
      catch (e) { if (e?.status === 404) return { ok: true }; return { ok: false, code: `clerk_${Number.isInteger(e?.status) ? e.status : "error"}` }; }
      return run(() => clerk.organizations.deleteOrganization(orgId));
    },
    deleteUser: (userId) => run(() => clerk.users.deleteUser(userId)),
  };
}

/** Removes one person's records from a store document (the live store or a backup copy of it). Returns what it removed. Pure apart from `d`. */
export function scrubUser(d, userId) {
  const n = { dashboards: 0, destinations: 0, groups: 0, layouts: 0, sources: 0, proposals: 0, sourceProposals: 0 };
  const mine = (v) => v !== null && typeof v === "object" && v.ownerId === userId;
  for (const [coll, key] of [["dashboards", "dashboards"], ["destinations", "destinations"], ["groups", "groups"], ["userSources", "sources"], ["proposals", "proposals"], ["sourceProposals", "sourceProposals"]]) {
    const t = d[coll];
    if (t) for (const [id, v] of Object.entries(t)) if (mine(v)) { delete t[id]; n[key]++; }
  }
  if (d.workspaces) for (const [k, v] of Object.entries(d.workspaces)) { if (k === userId && typeof v === "string") delete d.workspaces[k]; else if (mine(v)) { delete d.workspaces[k]; n.layouts++; } }
  for (const coll of ["roles", "seeded", "revoked", "connectionEpochs", "connectDecided"]) if (d[coll]) for (const k of Object.keys(d[coll])) if (k.startsWith(`${userId}|`)) delete d[coll][k];
  return n;
}
/** Records of OTHER people inside this organization. A personal workspace has none; if there are any the organization must not be deleted with this account. */
const othersIn = (d, orgId, userId) => ["dashboards", "destinations", "groups", "userSources", "proposals", "sourceProposals", "workspaces"]
  .reduce((n, c) => n + Object.values(d[c] ?? {}).filter((v) => v !== null && typeof v === "object" && v.orgId === orgId && v.ownerId !== userId).length, 0)
  + ["roles", "seeded", "revoked"].reduce((n, c) => n + Object.keys(d[c] ?? {}).filter((k) => k.endsWith(`|${orgId}`) && !k.startsWith(`${userId}|`)).length, 0);

export function createAccountDeletion({ store, consent, chats, identity = noIdentityProvider, audit = undefined, dataDir = dirname(store.path), now = Date.now, graceMs = GRACE_MS, backupMaxAgeMs = BACKUP_MAX_AGE_MS, log = () => {} }) {
  audit ??= createAudit(join(dataDir, "consent-audit.jsonl"), { now });
  const backups = join(dataDir, "backups"), sourcesDir = join(dataDir, "sources");
  const nonces = new Map();

  // ---- what the person is shown before confirming -----------------------------------------------------------------------------------------------------
  function summary(actor) {
    const d = store.read(), mine = (v) => v?.ownerId === actor.userId;
    const sources = Object.values(d.userSources ?? {}).filter(mine);
    return {
      dashboards: Object.values(d.dashboards).filter(mine).length,
      sources: sources.length,
      rows: sources.reduce((n, s) => n + (Number.isInteger(s.rowCount) ? s.rowCount : 0), 0),
      pendingProposals: [...Object.values(d.proposals ?? {}), ...Object.values(d.sourceProposals ?? {})].filter((p) => mine(p) && p.status === "pending").length,
      conversations: chats.list(actor).length,
      graceDays: Math.round(graceMs / 86400000),
    };
  }
  /** Step 1 of 2: a short-lived, single-use confirmation bound to this person and this sign-in session. Changes nothing. */
  function prepare(actor, sid) {
    for (const [k, v] of nonces) if (v.exp <= now()) nonces.delete(k);
    const id = randomBytes(16).toString("hex"), exp = now() + NONCE_MS;
    nonces.set(id, { userId: actor.userId, sid: sid ?? null, exp });
    return { confirmationId: id, expiresAt: new Date(exp).toISOString(), summary: summary(actor) };
  }

  // ---- request / cancel / status ---------------------------------------------------------------------------------------------------------------------------
  /** Ends access NOW: the tombstone (checked by every request) plus sharing off and grants ended. Idempotent. */
  function closeAccess(userId, orgId) {
    let ok = true;
    try { if (orgId && consent.switches.disableOrg(orgId, userId) !== true) ok = false; } catch { ok = false; }
    try { if (consent.forgetUser(userId) !== true) ok = false; } catch { ok = false; }
    return ok;
  }
  /**
   * `actor` is the verified phone session. The workspace is derived from the store, never from the request; only the owner of a workspace can close it.
   * Fail closed: without a confirmed audit line nothing is changed.
   */
  function request(actor, { confirmationId, phrase, acknowledge }, { sid = null, jti = null, expiresAt = null } = {}) {
    if (actor?.viaSession !== true || typeof actor.userId !== "string" || typeof actor.orgId !== "string") return { ok: false, status: 403, error: "forbidden" };
    if (store.workspaceOf(actor.userId) !== actor.orgId) return { ok: false, status: 403, error: "forbidden" };
    if (acknowledge !== DELETION_ACK || phrase !== DELETION_PHRASE) return { ok: false, status: 400, error: "confirmation_required" };
    const n = typeof confirmationId === "string" ? nonces.get(confirmationId) : undefined;
    if (!n || n.exp <= now() || n.userId !== actor.userId || n.sid !== (sid ?? null)) return { ok: false, status: 400, error: "confirmation_expired" };
    nonces.delete(confirmationId);
    if (!audit.append("account_deletion_requested", { user: actor.userId, org: actor.orgId })) return { ok: false, status: 503, error: "deletion_unavailable" };
    let r;
    try { r = store.requestDeletion(actor.userId, actor.orgId, { now: now(), graceMs }); } catch { return { ok: false, status: 503, error: "deletion_unavailable" }; }
    // The tombstone is written, so access is already closed. The rest is best effort here and is repeated by the purge job.
    try { if (jti && typeof expiresAt === "number") store.revokeToken(jti, expiresAt); if (sid) store.revokeToken(`sid:${sid}`, Math.floor(now() / 1000) + 7 * 24 * 3600); } catch { /* the tombstone already refuses this session */ }
    closeAccess(actor.userId, actor.orgId);
    return { ok: true, status: 200, state: view(r.record) };
  }
  function cancel(userId) {
    const r = store.cancelDeletion(userId, now());
    if (!r.ok) return { ok: false, status: r.reason === "none" ? 404 : 409, error: r.reason === "none" ? "no_deletion" : "too_late" };
    audit.append("account_deletion_cancelled", { user: userId });
    return { ok: true, status: 200, state: view(null) };
  }
  /** What the person is told. Never contains an id. `completed` means data AND identity are gone; `awaiting_identity` means the data is gone but the sign-in account is not yet. */
  function view(rec) {
    if (!rec) return { state: "none" };
    const t = (ms) => new Date(ms).toISOString();
    return {
      state: rec.status, requestedAt: t(rec.requestedAt), purgeAfter: t(rec.purgeAfter),
      canCancel: rec.status === "pending" && now() < rec.purgeAfter,
      dataRemoved: rec.status === "awaiting_identity" || rec.status === "completed", identityRemoved: rec.status === "completed",
    };
  }
  const status = (userId) => view(store.deletionOf(userId));

  // ---- removal steps (each idempotent) ----------------------------------------------------------------------------------------------------------------
  const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
  function removeSources(userId) {
    const ids = Object.entries(store.read().userSources ?? {}).filter(([, v]) => v?.ownerId === userId).map(([id]) => id);
    for (const id of ids) { try { unlinkSync(join(sourcesDir, `${id}.json`)); } catch (e) { if (e?.code !== "ENOENT") throw e; } }
    return ids.length;
  }
  /** Every application-managed copy outside the live store: backups of the store and files set aside because they could not be read. */
  function scrubCopies(userId, orgId, keepOrg) {
    const hit = (text) => text.includes(userId) || (!keepOrg && orgId && text.includes(orgId));
    if (existsSync(backups)) for (const name of readdirSync(backups)) {
      const p = join(backups, name);
      let text; try { text = readFileSync(p, "utf8"); } catch { continue; }
      if (!hit(text)) continue;
      let d = null; try { d = JSON.parse(text); } catch { /* damaged copy: removed below */ }
      if (d && typeof d === "object") { scrubUser(d, userId); withLock(p, () => replaceFile(p, JSON.stringify(d, null, 2))); try { unlinkSync(`${p}.lock`); } catch { /* the lock helper file; harmless if it stays */ } if (!hit(readFileSync(p, "utf8"))) continue; }
      unlinkSync(p); // a copy that cannot be cleaned is removed rather than kept
    }
    for (const name of existsSync(dataDir) ? readdirSync(dataDir) : []) {
      if (!/\.set-aside-\d+$/.test(name)) continue;
      const p = join(dataDir, name);
      try { if (hit(readFileSync(p, "utf8"))) unlinkSync(p); } catch { /* unreadable: left, and reported by the residue scan if it holds the ids */ }
    }
  }
  /** Every place a copy can be, as text, with the deletion records themselves left out. */
  function residueFiles(userId, orgId, keepOrg) {
    const hit = (text) => text.includes(userId) || (!keepOrg && orgId && text.includes(orgId));
    const found = [];
    const check = (label, text) => { if (hit(text)) found.push(label); };
    try { const { deletions: _omit, ...d } = store.read(); check("store", JSON.stringify(d)); } catch { found.push("store_unreadable"); }
    for (const f of ["conversations.json", "consent-grants.json", "egress-switches.json", "consent-audit.jsonl"]) { const p = join(dataDir, f); if (existsSync(p)) { try { check(f, readFileSync(p, "utf8")); } catch { found.push(`${f}_unreadable`); } } }
    for (const [dir, label] of [[sourcesDir, "sources"], [backups, "backups"]]) if (existsSync(dir)) for (const name of readdirSync(dir)) { try { check(`${label}/${name}`, readFileSync(join(dir, name), "utf8")); } catch { found.push(`${label}_unreadable`); } }
    for (const name of existsSync(dataDir) ? readdirSync(dataDir) : []) if (/\.set-aside-\d+$/.test(name)) { try { check(name, readFileSync(join(dataDir, name), "utf8")); } catch { found.push("set_aside_unreadable"); } }
    return found;
  }

  const STEPS = [
    ["access", (r) => { if (!closeAccess(r.userId, r.orgId)) throw new Error("access"); }],
    ["conversations", (r) => { chats.removeOwnedBy(r.userId); }],
    ["sources", (r) => { removeSources(r.userId); }],
    ["records", (r) => { store.change((d) => { r.keepOrg = othersIn(d, r.orgId, r.userId) > 0; scrubUser(d, r.userId); }); }],
    ["copies", (r) => { scrubCopies(r.userId, r.orgId, r.keepOrg === true); }],
    ["audit", (r) => { if (audit.pseudonymize({ [r.userId]: labelOf(r.userId), ...(r.keepOrg === true ? {} : { [r.orgId]: labelOf(r.orgId) }) }) === -1) throw new Error("audit"); }],
  ];

  /** Runs what is due for one deletion record. Returns the resulting state. Safe to call at any time, any number of times. */
  async function advance(rec, at = now()) {
    const userId = rec.userId;
    if (!userId || rec.status === "completed") return rec.status;
    if (at < rec.purgeAfter) return rec.status;
    if (rec.status === "pending") rec = store.updateDeletion(userId, (r) => { r.status = "purging"; }) ?? rec;
    if (rec.status === "purging") {
      for (const [name, fn] of STEPS) {
        if (rec.done.includes(name)) continue;
        const ctx = { userId, orgId: rec.orgId, keepOrg: rec.keepOrg };
        try { fn(ctx); } catch (e) { log("account_deletion_step_failed", { step: name, code: e?.code ?? "error" }); store.updateDeletion(userId, (r) => { r.lastError = name; }); return "purging"; }
        rec = store.updateDeletion(userId, (r) => { r.done.push(name); if (ctx.keepOrg !== undefined) r.keepOrg = ctx.keepOrg; delete r.lastError; }) ?? rec;
      }
      const left = residueFiles(userId, rec.orgId, rec.keepOrg === true);
      if (left.length > 0) { log("account_deletion_residue", { places: left.length }); store.updateDeletion(userId, (r) => { r.lastError = "residue"; r.done = r.done.filter((x) => x === "access"); }); return "purging"; } // never "removed" while a copy remains; the steps run again
      audit.append("account_data_removed", { user: labelOf(userId), org: rec.keepOrg === true ? undefined : labelOf(rec.orgId) });
      rec = store.updateDeletion(userId, (r) => { r.status = "awaiting_identity"; delete r.lastError; }) ?? rec;
    }
    if (rec.status === "awaiting_identity") {
      if (typeof rec.identity.nextAttemptAt === "number" && at < rec.identity.nextAttemptAt) return rec.status;
      const id = { ...rec.identity };
      if (id.org !== "deleted") {
        if (rec.keepOrg === true) id.org = "retained";
        else { const o = await identity.deleteOrganization(rec.orgId); id.org = o.ok ? (o.retained === true ? "retained" : "deleted") : "failed"; if (!o.ok) id.lastCode = String(o.code ?? "error").slice(0, 40); }
      }
      if (id.user !== "deleted") { const u = await identity.deleteUser(userId); id.user = u.ok ? "deleted" : "failed"; if (!u.ok) id.lastCode = String(u.code ?? "error").slice(0, 40); }
      const finished = id.user === "deleted" && (id.org === "deleted" || id.org === "retained");
      id.attempts = (id.attempts ?? 0) + 1;
      if (!finished) id.nextAttemptAt = at + Math.min(2 ** id.attempts * 5 * 60 * 1000, 6 * 3600 * 1000); else { delete id.nextAttemptAt; delete id.lastCode; }
      if (finished) {
        audit.append("account_deleted", { user: labelOf(userId), org: id.org === "deleted" ? labelOf(rec.orgId) : undefined });
        store.change((d) => { const k = deletionRef(userId); d.deletions[k] = { status: "completed", requestedAt: rec.requestedAt, purgeAfter: rec.purgeAfter, completedAt: at, identity: { user: "deleted", org: id.org } }; }); // no ids remain
        return "completed";
      }
      store.updateDeletion(userId, (r) => { r.identity = id; });
      return "awaiting_identity";
    }
    return rec.status;
  }

  /** Called at start-up and on a timer. Also bounds backup retention for everybody. */
  async function sweep(at = now()) {
    const out = { advanced: 0, backupsPruned: 0 };
    for (const rec of store.deletionRecords()) {
      if (!rec.userId) continue;
      try { await advance(rec, at); out.advanced++; } catch (e) { log("account_deletion_failed", { code: e?.code ?? e?.name ?? "error" }); }
    }
    out.backupsPruned = pruneBackups(at);
    return out;
  }
  /** Bounded retention for application-managed backups: older than the maximum are removed. */
  function pruneBackups(at = now()) {
    let n = 0;
    if (!existsSync(backups)) return 0;
    for (const name of readdirSync(backups)) {
      const p = join(backups, name);
      try { if (at - statSync(p).mtimeMs > backupMaxAgeMs) { unlinkSync(p); n++; } } catch { /* retried next time */ }
    }
    return n;
  }

  return { prepare, request, cancel, status, sweep, advance, pruneBackups, summary, closeAccess };
}
