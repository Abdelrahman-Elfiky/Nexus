// Fake data only. A JSON file written atomically; re-read on each call so admin.mjs takes effect at once.
// Every change holds the cross-process lock (file-lock.mjs) from its read to its write.
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SqliteBacking } from "./store-sqlite.mjs";
import { UserSources } from "./user-sources.mjs";
import { ingestCsv } from "./csv-ingest.mjs";
import { bindingProblem } from "./data.mjs";
import { LOCK_TIMEOUT_MS, QUEUE_TIMEOUT_MS, replaceFile, withLock, withLockAsync, writing } from "./file-lock.mjs";
import { checkDashboard, checkWorkspace, sampleDashboard, describeRefusal } from "./dashboards.mjs";

import { LIMITS, checkDestinationInput, checkGroupInput, findCollision, nameKey } from "./destinations.mjs";

/** Which engine holds the store at `path`: the marker written by a verified migration (store-migrate.mjs), or NEXUS_STORE_FORCE=sqlite (test runs of the whole suite on SQLite). */
export function storeBackendOf(path) {
  if (process.env.NEXUS_STORE_FORCE === "sqlite") return "sqlite";
  try { return basename(path) === "store.json" && JSON.parse(readFileSync(join(dirname(path), "store-backend.json"), "utf8")).backend === "sqlite" ? "sqlite" : "json"; } catch { return "json"; }
}
export const sqliteFileOf = (path) => join(dirname(path), `${basename(path, ".json")}.sqlite`);
function openSqlite(path) {
  const file = sqliteFileOf(path), fresh = !existsSync(file);
  const db = new SqliteBacking(file, { ephemeral: process.env.NEXUS_STORE_FORCE === "sqlite" });
  // A forced test run on a folder that holds a JSON store (or none): import it once so the same files mean the same data.
  if (fresh && db.empty && existsSync(path)) db.importDoc(JSON.parse(readFileSync(path, "utf8")));
  db.change((x) => { for (const k of ["dashboards", "roles", "revoked", "seeded"]) if (!table(x[k])) x[k] = {}; });
  return db;
}
const empty = () => ({ dashboards: {}, roles: {}, revoked: {}, seeded: {} });
const table = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** A file that is not a store is never treated as an empty one, and so never written over. */
const checkShape = (d) => {
  if (!table(d) || !Object.keys(empty()).every((k) => table(d[k]))) throw Object.assign(new Error("the store file is damaged"), { code: "store_damaged" });
  return d;
};

/** The label under which an account's deletion record is kept: one-way, so a finished deletion leaves no raw user id behind. */
export const deletionRef = (userId) => createHash("sha256").update(`nexus-account-deletion|${userId}`).digest("hex").slice(0, 32);
const newId = () => randomUUID().replaceAll("-", "").slice(0, 16);
const isOwner = (actor, doc) => doc.orgId === actor.orgId && doc.ownerId === actor.userId;
/** Every mutator of owned records needs both halves of an identity from its caller. */
const trusted = (actor) => [actor?.userId, actor?.orgId].every((x) => typeof x === "string" && x !== "");
const forbidden = () => ({ ok: false, reason: "forbidden", path: "$", message: "Not allowed." });
const ownedBy = (actor, table) => Object.entries(table).filter(([, v]) => isOwner(actor, v)).map(([id, v]) => ({ id, ...v }));
const notFound = () => ({ ok: false, reason: "not_found", path: "$", message: "Not found." });
const limit = (what, max) => ({ ok: false, reason: "limit", path: "$", message: `You can have at most ${max} ${what}.` });
const groupClash = (name) => ({ ok: false, reason: "duplicate_name", path: "$.name", message: `A group named "${name}" already exists.` });
/** Every group a destination names must be one of the same person's own groups. */
const groupProblem = (actor, groups, ids) => {
  const mine = new Set(ownedBy(actor, groups).map((g) => g.id));
  const missing = ids.find((g) => !mine.has(g));
  return missing === undefined ? null : { ok: false, reason: "unknown_group", path: "$.groupIds", message: "One of the chosen groups does not exist." };
};

/** Limits of the dashboard-proposal queue. A proposal is only ever a pending record: it is not a dashboard until a person approves it. */
export const PROPOSALS = Object.freeze({ maxPending: 10, ttlMs: 24 * 3600 * 1000, keepDecidedMs: 7 * 24 * 3600 * 1000, maxBytes: 64 * 1024 });
const PLACEHOLDER = "d_proposal";
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v !== null && typeof v === "object"
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
/** The fingerprint a person is shown and sends back when approving: the same bytes they saw are the bytes that are saved. */
export const definitionHash = (definition) => createHash("sha256").update(canonical(definition)).digest("hex");
/** Pending proposals past their time read as expired, without anything having to run to change them. */
/** A dashboard proposal MAY carry the data files it is built on (a "bundle"). Still only PENDING; one approval by the person creates the sources and the dashboard together. */
export const BUNDLE = Object.freeze({ maxFiles: 5, maxFileChars: 90000, maxTotalBytes: 300 * 1024, maxPending: 3, ref: /^file-[a-z0-9][a-z0-9_-]{0,40}$/ });
/** What a person approves for a bundle: the dashboard plus each file's name, label and content hash. */
export const bundleHash = (definition, files) => definitionHash({ definition, files: files.map((f) => ({ ref: f.ref, name: f.name, sha256: f.sha256 })) });
const swapSources = (definition, map) => ({ ...definition, data: Object.fromEntries(Object.entries(definition.data ?? {}).map(([k, b]) => [k, Object.hasOwn(map, b?.source) ? { ...b, source: map[b.source] } : b])) });
export const SOURCE_PROPOSALS = Object.freeze({ maxPending: 5, ttlMs: 24 * 3600 * 1000, keepDecidedMs: 24 * 3600 * 1000 });
/**
 * Retention for one map of proposals: a proposal that can no longer be approved (decided, or past its time) gives up the CSV text it carries at once, and its
 * record is removed `keep` ms after it was decided or expired. Pending proposals that are still open are never touched.
 */
export function sweepProposalMap(all, now, keep) {
  for (const [k, v] of Object.entries(all)) {
    if (proposalStatus(v, now) === "pending") continue;
    delete v.csv;
    for (const f of v.files ?? []) delete f.csv;
    if (now - (v.decidedAt ?? v.expiresAt ?? v.createdAt) > keep) delete all[k];
  }
}
export const proposalStatus = (p, now = Date.now()) => (p.status === "pending" && p.expiresAt <= now ? "expired" : p.status);

export class Store {
  constructor(path, { lockTimeoutMs = LOCK_TIMEOUT_MS, backend = undefined } = {}) { this.path = path; this.explicitBackend = backend !== undefined; this.backend = backend ?? storeBackendOf(path); this.lockTimeoutMs = lockTimeoutMs; mkdirSync(dirname(path), { recursive: true }); this.sources = new UserSources(this, join(dirname(path), "sources"));  this.db = this.backend === "sqlite" ? openSqlite(path) : null; }
  /** A person's uploaded tables are visible to a verified human session only; an OAuth client (Claude) binds to the synthetic catalog alone. */
  #src(actor) { return actor?.viaSession === true ? this.sources.forActor(actor) : undefined; }
  /** JSON mode: a fresh parse each call. SQLite mode: the committed document, frozen and shared (nothing may modify what read() returns; change() is the only writer). */
  read() { if (this.db) return this.#sqliteDoc(); return existsSync(this.path) ? checkShape(JSON.parse(readFileSync(this.path, "utf8"))) : empty(); }
  /** Checked under the lock, so a migration (which holds the same lock) cannot slip in between the check and the write. */
  #stillJson() { if (!this.explicitBackend && storeBackendOf(this.path) === "sqlite") throw Object.assign(new Error("the store moved to SQLite while this program was running; restart it"), { code: "store_switched" }); }
  #sqliteDoc() { return this.db.read(); }
  /** A copy of the whole store as plain JSON (what backups, account deletion and rollback understand), whichever engine holds it. False if there is nothing to copy. */
  backupJson(dest) { if (this.db) { writeFileSync(dest, JSON.stringify(this.db.exportDoc(), null, 2)); return true; } if (!existsSync(this.path)) return false; copyFileSync(this.path, dest); return true; }
  close() { this.db?.close(); }
  /** Runs `fn` with the lock held: what it reads cannot change before what it writes. */
  locked(fn) { return withLock(this.path, fn, { timeoutMs: this.lockTimeoutMs }); }
  change(fn) {
    // A program that started on JSON must not keep writing to store.json after a verified migration has moved the data: that change would be lost. Fail closed.
    if (this.db) return this.locked(() => writing(this.path, () => { const out = this.db.change(fn, checkShape); if (process.env.NEXUS_STORE_FORCE === "sqlite") writeFileSync(this.path, JSON.stringify(this.db.read())); /* test runs only: tests that look at the JSON file still see the data */ return out; })); return this.locked(() => writing(this.path, () => { this.#stillJson(); const d = this.read(); const out = fn(d); replaceFile(this.path, JSON.stringify(checkShape(d), null, 2)); return out; })); }
  /** `check` (may await) says who is writing, or null to refuse; `commit` then makes the change. Both under one lock. See commit.mjs. */
  authorized(check, commit) {
    // An explicit lockTimeoutMs is honored as given; only the default waits longer for its turn (see QUEUE_TIMEOUT_MS).
    const timeoutMs = this.lockTimeoutMs === LOCK_TIMEOUT_MS ? QUEUE_TIMEOUT_MS : this.lockTimeoutMs;
    return withLockAsync(this.path, async (run) => { const who = await check(); return who ? run(() => commit(who)) : forbidden(); }, { timeoutMs });
  }

  // Write access is only ever what was recorded: no record (or an unreadable one) means viewer.
  role(userId, orgId) { return this.read().roles[`${userId}|${orgId}`] === "editor" ? "editor" : "viewer"; }
  setRole(userId, orgId, role) { this.change((d) => { d.roles[`${userId}|${orgId}`] = role; }); }
  /** The person's own workspace (one per person). Optional key, so older stores need no migration. */
  workspaceOf(userId) { const w = this.read().workspaces?.[userId]; return typeof w === "string" ? w : null; }
  /** First writer wins; a second call returns the first answer. Also records the editor role inside that person's own workspace. */
  adoptWorkspace(userId, orgId) { return this.change((d) => { if (d.deletions && Object.hasOwn(d.deletions, deletionRef(userId))) throw Object.assign(new Error("account deleted"), { code: "account_deleted" }); const w = (d.workspaces ??= {}); if (typeof w[userId] === "string") return { orgId: w[userId], created: false }; w[userId] = orgId; d.roles[`${userId}|${orgId}`] = "editor"; return { orgId, created: true }; }); }
  // ---- Account deletion records (src/account-deletion.mjs). A record exists from the request until it is cancelled; after completion only a label remains. ----
  /** The deletion record of this person, or null. While one exists the account is closed to every request except its own status and cancellation. */
  deletionOf(userId) { const x = this.read().deletions; const r = x && Object.hasOwn(x, deletionRef(userId)) ? x[deletionRef(userId)] : null; return r ? { ...r } : null; }
  deletionRecords() { return Object.entries(this.read().deletions ?? {}).map(([ref, v]) => ({ ref, ...v })); }
  /** First request wins; a repeat returns the existing record (idempotent). */
  requestDeletion(userId, orgId, { now = Date.now(), graceMs }) {
    return this.change((d) => {
      const all = (d.deletions ??= {}), k = deletionRef(userId);
      if (Object.hasOwn(all, k)) return { created: false, record: { ...all[k] } };
      all[k] = { status: "pending", requestedAt: now, purgeAfter: now + graceMs, userId, orgId, done: [], identity: { user: "pending", org: "pending", attempts: 0 } };
      return { created: true, record: { ...all[k] } };
    });
  }
  /** Only while the grace period has not ended and nothing has been removed yet. */
  cancelDeletion(userId, now = Date.now()) {
    return this.change((d) => {
      const all = (d.deletions ??= {}), k = deletionRef(userId), r = Object.hasOwn(all, k) ? all[k] : null;
      if (!r) return { ok: false, reason: "none" };
      if (r.status !== "pending" || now >= r.purgeAfter) return { ok: false, reason: "too_late" };
      delete all[k];
      return { ok: true };
    });
  }
  /** The purge job's own bookkeeping, one durable write per step. */
  updateDeletion(userId, fn) { return this.change((d) => { const r = d.deletions?.[deletionRef(userId)]; if (!r) return null; fn(r); return { ...r }; }); }
  isRevoked(userId, clientId) { const r = this.read().revoked, k = `${userId}|${clientId}`; return Object.hasOwn(r, k) && r[k] !== false; }
  // Every disconnect or reconnect gets a new mark, so a consent grant made before it can never be used after it.
  setRevoked(userId, clientId, value) { this.change((d) => { d.revoked[`${userId}|${clientId}`] = value; (d.connectionEpochs ??= {})[`${userId}|${clientId}`] = randomUUID(); }); }
  /** One signed-in phone ending its own sign-in: this exact access token (its `jti`) stops working at once. Entries expire with the token. */
  revokeToken(jti, expiresAt) { this.change((d) => { const t = (d.revokedTokens ??= {}), now = Date.now() / 1000; for (const [k, e] of Object.entries(t)) if (e <= now) delete t[k]; t[jti] = expiresAt; }); }
  isTokenRevoked(jti) { return Object.hasOwn(this.read().revokedTokens ?? {}, jti); }
  /** Has this person already made their own decision about connecting Claude to their workspace? (The first OAuth sign-in is that decision; any choice made later in the app is theirs too.) */
  connectDecided(userId) { return Object.hasOwn(this.read().connectDecided ?? {}, `${userId}|c`); }
  markConnectDecided(userId) { this.change((d) => { (d.connectDecided ??= {})[`${userId}|c`] = true; }); }
  /** Once, the first time this runs on existing data: everyone already known has made their own choices, so nothing is ever granted to them on their behalf. */
  grandfatherConnections(extraUserIds = []) {
    return this.change((d) => {
      if (d.connectMigrated === true) return false;
      d.connectMigrated = true;
      const dec = (d.connectDecided ??= {});
      for (const k of [...Object.keys(d.seeded ?? {}), ...Object.keys(d.revoked ?? {}), ...Object.keys(d.connectionEpochs ?? {}), ...Object.keys(d.roles ?? {})]) dec[`${k.split("|")[0]}|c`] = true;
      for (const u of extraUserIds) if (typeof u === "string") dec[`${u}|c`] = true;
      return true;
    });
  }
  connectionEpoch(userId, clientId) { return this.read().connectionEpochs?.[`${userId}|${clientId}`] ?? ""; }

  /** Each user gets one fake dashboard per organization the first time they appear. */
  isSeeded(userId, orgId) { return Boolean(this.read().seeded[`${userId}|${orgId}`]); }
  seed(userId, orgId) {
    if (this.isSeeded(userId, orgId)) return;
    this.change((d) => {
      if (d.seeded[`${userId}|${orgId}`]) return;
      const id = `d_${randomUUID().slice(0, 12)}`;
      d.dashboards[id] = { ownerId: userId, orgId, definition: sampleDashboard(id, "Sample sales (fake data)", "Fake numbers for testing: 42 orders, 7 refunds.") };
      d.seeded[`${userId}|${orgId}`] = true;
    });
  }
  list() { return Object.entries(this.read().dashboards).map(([id, v]) => ({ id, ...v })); }
  get(id) { const d = this.read().dashboards; return Object.hasOwn(d, id) ? { id, ...d[id] } : null; }

  create(actor, definition) {
    if (!trusted(actor)) return forbidden();
    const id = `d_${randomUUID().slice(0, 12)}`;
    const checked = checkDashboard({ ...definition, id, revision: 1 });
    if (!checked.ok) return checked;
    const problem = bindingProblem(actor.orgId, checked.value, this.#src(actor));
    if (problem) return { ok: false, ...problem };
    this.change((d) => { d.dashboards[id] = { ownerId: actor.userId, orgId: actor.orgId, definition: checked.value }; });
    return { ok: true, value: checked.value };
  }
  // Proposals are an added key, like workspaces: an existing store file needs no migration. They survive a restart because they live in the
  // same atomically written file as the dashboards. A proposal never becomes a dashboard except through approveProposal.
  proposals() { return Object.entries(this.read().proposals ?? {}).map(([id, v]) => ({ id, ...v })); }
  proposal(id) { const x = this.read().proposals ?? {}; return Object.hasOwn(x, id) ? { id, ...x[id] } : null; }
  /** The actor's OWN proposals that are still waiting for a person to approve them: what each is (a dashboard, possibly with data files, or one data file), its name and when it lapses. Never the document, never a CSV cell. */
  pendingFor(actor, now = Date.now()) {
    const d = this.read(), out = [];
    for (const x of ownedBy(actor, d.proposals ?? {})) if (proposalStatus(x, now) === "pending") out.push({ proposalId: x.id, kind: Array.isArray(x.files) ? "dashboard_with_data" : "dashboard", name: String(x.definition?.title ?? "").slice(0, 120), expiresAt: new Date(x.expiresAt).toISOString() });
    for (const x of ownedBy(actor, d.sourceProposals ?? {})) if (proposalStatus(x, now) === "pending") out.push({ proposalId: x.id, kind: "data_file", name: String(x.name ?? "").slice(0, 60), expiresAt: new Date(x.expiresAt).toISOString() });
    return out.sort((l, r) => l.expiresAt < r.expiresAt ? -1 : 1);
  }
  /** Records a PENDING proposal for the actor's own organization and user. Only the document's shape is checked here: whether its data
   * references resolve is decided when the person reviews it (so a recipient cannot probe for data source names by proposing). */
  /** Applies the retention rule (sweepProposalMap) to every proposal of everyone. Safe to run at any time; run at start-up and on a timer, not only when someone proposes. */
  sweepProposals(now = Date.now()) {
    return this.change((d) => { sweepProposalMap((d.proposals ??= {}), now, PROPOSALS.keepDecidedMs); sweepProposalMap((d.sourceProposals ??= {}), now, SOURCE_PROPOSALS.keepDecidedMs); return { ok: true }; });
  }
  propose(actor, clientId, definition, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    if (definition === null || typeof definition !== "object" || Array.isArray(definition)) return { ok: false, reason: "invalid_dashboard", path: "$", message: "Send a dashboard document." };
    if (JSON.stringify(definition).length > PROPOSALS.maxBytes) return { ok: false, reason: "too_large", path: "$", message: "The proposal is too large." };
    const checked = checkDashboard({ ...definition, id: PLACEHOLDER, revision: 1 });
    if (!checked.ok) return describeRefusal(checked, definition);
    return this.change((d) => {
      const all = d.proposals ??= {};
      sweepProposalMap(all, now, PROPOSALS.keepDecidedMs);
      const open = ownedBy(actor, all).filter((x) => proposalStatus(x, now) === "pending");
      if (open.length >= PROPOSALS.maxPending) return limit("proposals waiting for approval", PROPOSALS.maxPending);
      const id = `p_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
      all[id] = { ownerId: actor.userId, orgId: actor.orgId, clientId: String(clientId ?? "unknown").slice(0, 100), status: "pending", createdAt: now, expiresAt: now + PROPOSALS.ttlMs,
        sha256: definitionHash(checked.value), definition: checked.value };
      return { ok: true, value: { proposalId: id, status: "pending_approval", expiresAt: new Date(now + PROPOSALS.ttlMs).toISOString(),
        message: "Waiting for the user to review and approve it in the Nexus app. It is not a dashboard yet." } };
    });
  }
  /** A person's approval, for the person as they are NOW (the caller re-authorized them inside the lock). Creates the dashboard and marks
   * the proposal approved in ONE write. The fingerprint must be the one the person was shown. */
  approveProposal(actor, id, sha256, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    const staged = [];
    try { return this.#approve(actor, id, sha256, now, staged); } catch (e) { for (const p of staged) { try { unlinkSync(p); } catch { /* never written, or already gone */ } } throw e; }
  }
  #approve(actor, id, sha256, now, staged) {
    return this.change((d) => {
      const all = d.proposals ??= {};
      const cur = Object.hasOwn(all, id) ? all[id] : null;
      if (!cur || !isOwner(actor, cur)) return notFound();
      const status = proposalStatus(cur, now);
      if (status === "expired") return { ok: false, reason: "expired", path: "$", message: "This proposal expired. Ask for it again." };
      if (status !== "pending") return { ok: false, reason: "conflict", path: "$", message: "This proposal was already decided." };
      if (Array.isArray(cur.files)) return this.#approveBundle(d, actor, id, cur, sha256, now, staged);
      if (typeof sha256 !== "string" || definitionHash(cur.definition) !== cur.sha256 || sha256 !== cur.sha256) return { ok: false, reason: "hash_mismatch", path: "$.sha256", message: "The proposal changed since you opened it. Reload and review it again." };
      const dashboardId = `d_${randomUUID().slice(0, 12)}`;
      const checked = checkDashboard({ ...cur.definition, id: dashboardId, revision: 1 });
      if (!checked.ok) return { ...checked, reason: "invalid_dashboard" };
      const problem = bindingProblem(actor.orgId, checked.value, this.#src(actor));
      if (problem) return { ok: false, reason: "invalid_binding", path: problem.path, message: problem.message };
      (d.dashboards)[dashboardId] = { ownerId: actor.userId, orgId: actor.orgId, definition: checked.value };
      Object.assign(cur, { status: "approved", decidedAt: now, decidedBy: actor.userId, dashboardId });
      return { ok: true, value: { proposalId: id, status: "approved", dashboardId, definition: checked.value } };
    });
  }
  /** The data of a bundle that is still PENDING, as a source view for the query engine: the labels (file-...) resolve to the offered files, anything else to the person's own sources. */
  bundleSources(actor, doc) {
    const own = this.sources.forActor(actor), tables = new Map();
    for (const f of doc.files ?? []) {
      if (typeof f.csv !== "string") continue;
      const ing = ingestCsv(Buffer.from(f.csv, "utf8"));
      if (ing.ok) tables.set(f.ref, { fields: ing.value.fields, rows: ing.value.rows });
    }
    return { table: (orgId, sid, dataset) => (tables.has(sid) && orgId === actor.orgId && dataset === "data" ? tables.get(sid) : own.table(orgId, sid, dataset)) };
  }
  /** For the review: which of a pending bundle's files already exist as the person's own sources with exactly identical contents (they are reused on approval, never replaced). */
  bundleReuse(actor, doc) {
    const items = [];
    for (const f of doc.files ?? []) { const ing = typeof f.csv === "string" ? ingestCsv(Buffer.from(f.csv, "utf8")) : { ok: false }; if (!ing.ok) return (doc.files ?? []).map(() => false); items.push({ name: f.name, ingested: ing.value }); }
    const r = this.sources.canStage(actor, items);
    return r.ok ? r.reused : items.map(() => false);
  }
  /** A proposal with its files, validated now with the same reader as an upload and read again (never trusted) at approval. Nothing becomes a source here. */
  proposeBundle(actor, clientId, definition, files, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    const bad = (reason, path, message) => ({ ok: false, reason, path, message });
    if (definition === null || typeof definition !== "object" || Array.isArray(definition)) return bad("invalid_dashboard", "$", "Send a dashboard document.");
    if (JSON.stringify(definition).length > PROPOSALS.maxBytes) return bad("too_large", "$", "The proposal is too large.");
    if (!Array.isArray(files) || files.length < 1 || files.length > BUNDLE.maxFiles) return bad("invalid_files", "$.files", `Send 1 to ${BUNDLE.maxFiles} files, or none.`);
    const checked = checkDashboard({ ...definition, id: PLACEHOLDER, revision: 1 });
    if (!checked.ok) return describeRefusal(checked, definition);
    const refs = new Set(), items = [], kept = [];
    let total = 0;
    for (const [i, f] of files.entries()) {
      const p = `$.files[${i}]`;
      if (f === null || typeof f !== "object" || Array.isArray(f) || Object.keys(f).some((k) => !["ref", "name", "csv"].includes(k))) return bad("invalid_files", p, "Each file is { ref, name, csv }.");
      if (typeof f.ref !== "string" || !BUNDLE.ref.test(f.ref) || refs.has(f.ref)) return bad("invalid_files", `${p}.ref`, "Give each file its own label that starts with file- (lower case letters, digits, - or _).");
      refs.add(f.ref);
      if (typeof f.csv !== "string" || f.csv === "") return bad("invalid_csv", `${p}.csv`, "Send the CSV text.");
      if (f.csv.length > BUNDLE.maxFileChars) return bad("too_large", `${p}.csv`, `A file is larger than ${BUNDLE.maxFileChars} characters. It was not cut: send fewer rows in a separate request.`);
      total += Buffer.byteLength(f.csv, "utf8");
      if (total > BUNDLE.maxTotalBytes) return bad("too_large", "$.files", `The files together are larger than ${Math.floor(BUNDLE.maxTotalBytes / 1024)} KB. Nothing was cut.`);
      const ing = ingestCsv(Buffer.from(f.csv, "utf8"));
      if (!ing.ok) return bad(ing.reason === "too_large" ? "too_large" : "invalid_csv", `${p}.csv`, ing.message);
      items.push({ name: f.name, ingested: ing.value });
      kept.push({ ref: f.ref, name: String(f.name).trim(), sha256: ing.value.sha256, rowCount: ing.value.rows.length, fields: ing.value.fields, bytes: ing.value.bytes, csv: f.csv });
    }
    const used = new Set(Object.values(checked.value.data ?? {}).map((b) => b?.source));
    for (const [name, b] of Object.entries(checked.value.data ?? {})) if (typeof b?.source === "string" && b.source.startsWith("file-") && !refs.has(b.source)) return bad("invalid_dashboard", `$.data.${name}.source`, "This dashboard names a file that was not sent.");
    for (const f of kept) if (!used.has(f.ref)) return bad("invalid_files", "$.files", `The file "${f.name}" is not used by the dashboard. Send only the files it is built on.`);
    const room = this.sources.canStage(actor, items);
    if (!room.ok) return room;
    const doc = { files: kept };
    const reusedRefs = kept.filter((_, i) => room.reused?.[i]).map((f) => f.ref);
    const problem = bindingProblem(actor.orgId, checked.value, this.bundleSources(actor, doc));
    if (problem) return bad("invalid_binding", problem.path, problem.message ?? "The dashboard does not fit the data in the files.");
    return this.change((d) => {
      const all = d.proposals ??= {};
      sweepProposalMap(all, now, PROPOSALS.keepDecidedMs);
      const open = ownedBy(actor, all).filter((x) => proposalStatus(x, now) === "pending");
      if (open.length >= PROPOSALS.maxPending) return limit("proposals waiting for approval", PROPOSALS.maxPending);
      if (open.filter((x) => Array.isArray(x.files)).length >= BUNDLE.maxPending) return limit("proposals with data files waiting for approval", BUNDLE.maxPending);
      const pid = `p_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
      all[pid] = { ownerId: actor.userId, orgId: actor.orgId, clientId: String(clientId ?? "unknown").slice(0, 100), status: "pending", createdAt: now, expiresAt: now + PROPOSALS.ttlMs,
        sha256: bundleHash(checked.value, kept), definition: checked.value, files: kept };
      return { ok: true, value: { proposalId: pid, status: "pending_approval", expiresAt: new Date(now + PROPOSALS.ttlMs).toISOString(),
        message: "Waiting for the user to review and approve it in the Nexus app: the dashboard and its data files are approved together. Nothing is saved yet."
          + (reusedRefs.length ? ` Already in the user's sources with identical contents (reused, not copied): ${reusedRefs.join(", ")}.` : "") } };
    });
  }
  /** All or nothing, inside the one store change of the caller: validate everything, write the table files, then change the store. */
  #approveBundle(d, actor, id, cur, sha256, now, staged) {
    const fail = (reason, path, message) => ({ ok: false, reason, path, message });
    if (typeof sha256 !== "string" || bundleHash(cur.definition, cur.files) !== cur.sha256 || sha256 !== cur.sha256) return fail("hash_mismatch", "$.sha256", "The proposal changed since you opened it. Review it again.");
    const items = [];
    for (const f of cur.files) {
      const ing = typeof f.csv === "string" ? ingestCsv(Buffer.from(f.csv, "utf8")) : { ok: false };
      if (!ing.ok || ing.value.sha256 !== f.sha256) return fail("invalid_csv", "$.files", "A data file is no longer valid.");
      items.push({ name: f.name, ingested: ing.value });
    }
    const dashboardId = `d_${randomUUID().slice(0, 12)}`;
    // Staging mutates only this copy of the metadata until everything has been checked.
    const trial = { userSources: JSON.parse(JSON.stringify(d.userSources ?? {})) };
    const plan = this.sources.stageMany(trial, actor, items, now);
    if (!plan.ok) return plan;
    const map = Object.fromEntries(cur.files.map((f, i) => [f.ref, plan.ids[i]]));
    const checked = checkDashboard({ ...swapSources(cur.definition, map), id: dashboardId, revision: 1 });
    if (!checked.ok) return { ...checked, reason: "invalid_dashboard" };
    const tables = new Map(plan.ids.map((sid, i) => [sid, { fields: items[i].ingested.fields, rows: items[i].ingested.rows }]));
    const own = this.sources.forActor(actor);
    const view = { table: (orgId, sid, dataset) => (tables.has(sid) && orgId === actor.orgId && dataset === "data" ? tables.get(sid) : own.table(orgId, sid, dataset)) };
    const problem = bindingProblem(actor.orgId, checked.value, view);
    if (problem) return fail("invalid_binding", problem.path, problem.message);
    mkdirSync(plan.dir, { recursive: true });
    for (const w of plan.writes) { staged.push(w.path); replaceFile(w.path, w.body); }
    Object.assign(d.userSources ??= {}, trial.userSources);
    d.dashboards[dashboardId] = { ownerId: actor.userId, orgId: actor.orgId, definition: checked.value };
    Object.assign(cur, { status: "approved", decidedAt: now, decidedBy: actor.userId, dashboardId, sourceIds: plan.ids });
    for (const f of cur.files) delete f.csv;
    return { ok: true, value: { proposalId: id, status: "approved", dashboardId, sourceIds: plan.ids, definition: checked.value } };
  }
  rejectProposal(actor, id, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    return this.change((d) => {
      const all = d.proposals ??= {};
      const cur = Object.hasOwn(all, id) ? all[id] : null;
      if (!cur || !isOwner(actor, cur)) return notFound();
      if (proposalStatus(cur, now) !== "pending") return { ok: false, reason: "conflict", path: "$", message: "This proposal was already decided or has expired." };
      Object.assign(cur, { status: "rejected", decidedAt: now, decidedBy: actor.userId });
      for (const f of cur.files ?? []) delete f.csv;
      return { ok: true, value: { proposalId: id, status: "rejected" } };
    });
  }

  // Data files an outside assistant offers. Same rules as dashboard proposals: PENDING until the signed-in person approves, owner-scoped, expiring. The file is
  // validated now with the same reader as an upload, and read again (never trusted) when it is approved.
  sourceProposals() { return Object.entries(this.read().sourceProposals ?? {}).map(([id, v]) => ({ id, ...v })); }
  sourceProposal(id) { const x = this.read().sourceProposals ?? {}; return Object.hasOwn(x, id) ? { id, ...x[id] } : null; }
  proposeSource(actor, clientId, rawName, csv, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (name === "" || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) return { ok: false, reason: "invalid_name", path: "$.name", message: "Give the source a name of 1 to 60 characters." };
    if (typeof csv !== "string" || csv === "") return { ok: false, reason: "invalid_csv", path: "$.csv", message: "Send the CSV text." };
    const ing = ingestCsv(Buffer.from(csv, "utf8"));
    if (!ing.ok) return { ok: false, reason: ing.reason === "too_large" ? "too_large" : "invalid_csv", path: "$.csv", message: ing.message };
    return this.change((d) => {
      const all = d.sourceProposals ??= {};
      sweepProposalMap(all, now, SOURCE_PROPOSALS.keepDecidedMs);
      const open = ownedBy(actor, all).filter((x) => proposalStatus(x, now) === "pending");
      if (open.length >= SOURCE_PROPOSALS.maxPending) return limit("data files waiting for approval", SOURCE_PROPOSALS.maxPending);
      const id = `sp_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
      all[id] = { ownerId: actor.userId, orgId: actor.orgId, clientId: String(clientId ?? "unknown").slice(0, 100), status: "pending", createdAt: now, expiresAt: now + SOURCE_PROPOSALS.ttlMs,
        name, sha256: ing.value.sha256, rowCount: ing.value.rows.length, fields: ing.value.fields, csv };
      return { ok: true, value: { proposalId: id, status: "pending_approval", expiresAt: new Date(now + SOURCE_PROPOSALS.ttlMs).toISOString(),
        message: "Waiting for the user to review and approve this file in the Nexus app. It is not a data source yet." } };
    });
  }
  /** The person's approval, as they are NOW. Creates the source through the same path as an upload (every limit applies) and marks the proposal approved. */
  approveSourceProposal(actor, id, sha256, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    return this.locked(() => {
      const cur = (this.read().sourceProposals ?? {})[id];
      if (!cur || !isOwner(actor, cur)) return notFound();
      const status = proposalStatus(cur, now);
      if (status === "expired") return { ok: false, reason: "expired", path: "$", message: "This file expired. Ask for it again." };
      if (status !== "pending") return { ok: false, reason: "conflict", path: "$", message: "This file was already decided." };
      if (typeof sha256 !== "string" || sha256 !== cur.sha256) return { ok: false, reason: "hash_mismatch", path: "$.sha256", message: "The file changed since you opened it. Review it again." };
      if (typeof cur.csv !== "string") return { ok: false, reason: "expired", path: "$", message: "This file expired. Ask for it again." }; // its text was already removed: never approve from nothing
      const ing = ingestCsv(Buffer.from(cur.csv, "utf8"));
      if (!ing.ok || ing.value.sha256 !== cur.sha256) return { ok: false, reason: "invalid_csv", path: "$.csv", message: "This file is no longer valid." };
      const made = this.sources.create(actor, cur.name, ing.value, now);
      if (!made.ok) return made;
      this.change((d) => { const p = d.sourceProposals[id]; Object.assign(p, { status: "approved", decidedAt: now, decidedBy: actor.userId, sourceId: made.value.id }); delete p.csv; });
      return { ok: true, value: { proposalId: id, status: "approved", sourceId: made.value.id } };
    });
  }
  rejectSourceProposal(actor, id, now = Date.now()) {
    if (!trusted(actor)) return forbidden();
    return this.change((d) => {
      const cur = (d.sourceProposals ??= {})[id];
      if (!cur || !isOwner(actor, cur)) return notFound();
      if (proposalStatus(cur, now) !== "pending") return { ok: false, reason: "conflict", path: "$", message: "This file was already decided or has expired." };
      Object.assign(cur, { status: "rejected", decidedAt: now, decidedBy: actor.userId }); delete cur.csv;
      return { ok: true, value: { proposalId: id, status: "rejected" } };
    });
  }

  update(actor, id, revision, definition) { return this.locked(() => this.#update(actor, id, revision, definition)); }
  #update(actor, id, revision, definition) {
    if (!trusted(actor)) return forbidden();
    const current = this.get(id);
    if (!current || !isOwner(actor, current)) return notFound();
    if (current.definition.revision !== revision) return { ok: false, reason: "conflict", path: "$.revision" };
    const checked = checkDashboard({ ...definition, id, revision: revision + 1 });
    if (!checked.ok) return checked;
    const problem = bindingProblem(current.orgId, checked.value, this.#src(actor));
    if (problem) return { ok: false, ...problem };
    this.change((d) => { d.dashboards[id].definition = checked.value; });
    return { ok: true, value: checked.value };
  }

  // Workspaces are an added key: an existing store file needs no migration.
  workspaces() { return Object.entries(this.read().workspaces ?? {}).map(([id, v]) => ({ id, ...v })); }
  workspace(id) { const w = this.read().workspaces ?? {}; return Object.hasOwn(w, id) ? { id, ...w[id] } : null; }

  /** `mine` answers whether a dashboard belongs to the actor; a workspace may only hold those. */
  saveWorkspace(actor, id, revision, title, panels, mine) { return this.locked(() => this.#saveWorkspace(actor, id, revision, title, panels, mine)); }
  #saveWorkspace(actor, id, revision, title, panels, mine) {
    if (!trusted(actor)) return forbidden();
    const existing = this.workspace(id);
    if (existing && !isOwner(actor, existing)) return notFound();
    const definition = { nws: 1, id, revision, title, panels };
    const checked = checkWorkspace(definition);
    if (!checked.ok) return checked;
    if (!panels.every((p) => mine(p.dashboardId))) return { ok: false, reason: "not_found", path: "$.panels" };
    this.change((d) => { (d.workspaces ??= {})[id] = { ownerId: actor.userId, orgId: actor.orgId, definition: checked.value }; });
    return { ok: true, value: checked.value };
  }
  // Destinations and groups are added keys, like workspaces: an existing store file needs no migration.
  // Every mutator below checks organization and owner itself, so the HTTP layer is not the only gate.
  destinations() { return Object.entries(this.read().destinations ?? {}).map(([id, v]) => ({ id, ...v })); }
  destination(id) { const x = this.read().destinations ?? {}; return Object.hasOwn(x, id) ? { id, ...x[id] } : null; }
  groups() { return Object.entries(this.read().groups ?? {}).map(([id, v]) => ({ id, ...v })); }
  group(id) { const x = this.read().groups ?? {}; return Object.hasOwn(x, id) ? { id, ...x[id] } : null; }

  createDestination(actor, input, options = {}) {
    if (!trusted(actor)) return forbidden();
    const checked = checkDestinationInput(input, options);
    if (!checked.ok) return checked;
    return this.change((d) => {
      const mine = ownedBy(actor, d.destinations ??= {});
      if (mine.length >= LIMITS.destinations) return limit("destinations", LIMITS.destinations);
      const problem = groupProblem(actor, d.groups ??= {}, checked.value.groupIds) ?? findCollision(mine.map((x) => x.definition), checked.value);
      if (problem) return problem;
      const id = `dst_${newId()}`;
      const definition = { id, revision: 1, ...checked.value };
      d.destinations[id] = { ownerId: actor.userId, orgId: actor.orgId, definition };
      return { ok: true, value: definition };
    });
  }
  updateDestination(actor, id, revision, input, options = {}) {
    if (!trusted(actor)) return forbidden();
    const checked = checkDestinationInput(input, options);
    if (!checked.ok) return checked;
    return this.change((d) => {
      const all = d.destinations ??= {};
      const current = Object.hasOwn(all, id) ? all[id] : null;
      if (!current || !isOwner(actor, current)) return notFound();
      if (current.definition.revision !== revision) return { ok: false, reason: "conflict", path: "$.revision", message: "This destination changed since you opened it. Reload and try again." };
      const others = ownedBy(actor, all).filter((x) => x.id !== id);
      const problem = groupProblem(actor, d.groups ??= {}, checked.value.groupIds) ?? findCollision(others.map((x) => x.definition), checked.value);
      if (problem) return problem;
      current.definition = { id, revision: revision + 1, ...checked.value };
      return { ok: true, value: current.definition };
    });
  }
  deleteDestination(actor, id) {
    if (!trusted(actor)) return forbidden();
    return this.change((d) => {
      const all = d.destinations ??= {};
      if (!Object.hasOwn(all, id) || !isOwner(actor, all[id])) return notFound();
      delete all[id];
      return { ok: true, value: { id } };
    });
  }

  createGroup(actor, input) {
    if (!trusted(actor)) return forbidden();
    const checked = checkGroupInput(input);
    if (!checked.ok) return checked;
    return this.change((d) => {
      const mine = ownedBy(actor, d.groups ??= {});
      if (mine.length >= LIMITS.groups) return limit("groups", LIMITS.groups);
      const clash = mine.find((x) => nameKey(x.definition.name) === nameKey(checked.value.name));
      if (clash) return groupClash(checked.value.name);
      const id = `grp_${newId()}`;
      const definition = { id, revision: 1, name: checked.value.name };
      d.groups[id] = { ownerId: actor.userId, orgId: actor.orgId, definition };
      return { ok: true, value: definition };
    });
  }
  updateGroup(actor, id, revision, input) {
    if (!trusted(actor)) return forbidden();
    const checked = checkGroupInput(input);
    if (!checked.ok) return checked;
    return this.change((d) => {
      const all = d.groups ??= {};
      const current = Object.hasOwn(all, id) ? all[id] : null;
      if (!current || !isOwner(actor, current)) return notFound();
      if (current.definition.revision !== revision) return { ok: false, reason: "conflict", path: "$.revision", message: "This group changed since you opened it. Reload and try again." };
      if (ownedBy(actor, all).some((x) => x.id !== id && nameKey(x.definition.name) === nameKey(checked.value.name))) return groupClash(checked.value.name);
      current.definition = { id, revision: revision + 1, name: checked.value.name };
      return { ok: true, value: current.definition };
    });
  }
  /** Deleting a group only removes the label; the destinations in it stay. */
  deleteGroup(actor, id) {
    if (!trusted(actor)) return forbidden();
    return this.change((d) => {
      const all = d.groups ??= {};
      if (!Object.hasOwn(all, id) || !isOwner(actor, all[id])) return notFound();
      delete all[id];
      const table = d.destinations ??= {};
      // ownedBy hands out copies, so the change is written to the table itself.
      for (const { id: destId } of ownedBy(actor, table)) {
        const def = table[destId].definition;
        if (def.groupIds.includes(id)) table[destId].definition = { ...def, revision: def.revision + 1, groupIds: def.groupIds.filter((g) => g !== id) };
      }
      return { ok: true, value: { id } };
    });
  }

  createWorkspace(actor, title, panels, mine) { return this.saveWorkspace(actor, `w_${randomUUID().slice(0, 12)}`, 1, title, panels, mine); }
  updateWorkspace(actor, id, revision, title, panels, mine) { return this.locked(() => this.#updateWorkspace(actor, id, revision, title, panels, mine)); }
  #updateWorkspace(actor, id, revision, title, panels, mine) {
    if (!trusted(actor)) return forbidden();
    const current = this.workspace(id);
    if (!current || !isOwner(actor, current)) return notFound();
    if (current.definition.revision !== revision) return { ok: false, reason: "conflict", path: "$.revision" };
    return this.saveWorkspace(actor, id, revision + 1, title, panels, mine);
  }
}
