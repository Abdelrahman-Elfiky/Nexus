// Fake data only. A JSON file written atomically; re-read on each call so admin.mjs takes effect at once.
// Every change holds the cross-process lock (file-lock.mjs) from its read to its write.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { bindingProblem } from "./data.mjs";
import { LOCK_TIMEOUT_MS, replaceFile, withLock, withLockAsync, writing } from "./file-lock.mjs";
import { checkDashboard, checkWorkspace, sampleDashboard } from "./dashboards.mjs";

import { LIMITS, checkDestinationInput, checkGroupInput, findCollision, nameKey } from "./destinations.mjs";

const empty = () => ({ dashboards: {}, roles: {}, revoked: {}, seeded: {} });
const table = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** A file that is not a store is never treated as an empty one, and so never written over. */
const checkShape = (d) => {
  if (!table(d) || !Object.keys(empty()).every((k) => table(d[k]))) throw Object.assign(new Error("the store file is damaged"), { code: "store_damaged" });
  return d;
};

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

export class Store {
  constructor(path, { lockTimeoutMs = LOCK_TIMEOUT_MS } = {}) { this.path = path; this.lockTimeoutMs = lockTimeoutMs; mkdirSync(dirname(path), { recursive: true }); }
  read() { return existsSync(this.path) ? checkShape(JSON.parse(readFileSync(this.path, "utf8"))) : empty(); }
  /** Runs `fn` with the lock held: what it reads cannot change before what it writes. */
  locked(fn) { return withLock(this.path, fn, { timeoutMs: this.lockTimeoutMs }); }
  change(fn) { return this.locked(() => writing(this.path, () => { const d = this.read(); const out = fn(d); replaceFile(this.path, JSON.stringify(checkShape(d), null, 2)); return out; })); }
  /** `check` (may await) says who is writing, or null to refuse; `commit` then makes the change. Both under one lock. See commit.mjs. */
  authorized(check, commit) {
    return withLockAsync(this.path, async (run) => { const who = await check(); return who ? run(() => commit(who)) : forbidden(); }, { timeoutMs: this.lockTimeoutMs });
  }

  // Write access is only ever what was recorded: no record (or an unreadable one) means viewer.
  role(userId, orgId) { return this.read().roles[`${userId}|${orgId}`] === "editor" ? "editor" : "viewer"; }
  setRole(userId, orgId, role) { this.change((d) => { d.roles[`${userId}|${orgId}`] = role; }); }
  isRevoked(userId, clientId) { const r = this.read().revoked, k = `${userId}|${clientId}`; return Object.hasOwn(r, k) && r[k] !== false; }
  // Every disconnect or reconnect gets a new mark, so a consent grant made before it can never be used after it.
  setRevoked(userId, clientId, value) { this.change((d) => { d.revoked[`${userId}|${clientId}`] = value; (d.connectionEpochs ??= {})[`${userId}|${clientId}`] = randomUUID(); }); }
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
    const problem = bindingProblem(actor.orgId, checked.value);
    if (problem) return { ok: false, ...problem };
    this.change((d) => { d.dashboards[id] = { ownerId: actor.userId, orgId: actor.orgId, definition: checked.value }; });
    return { ok: true, value: checked.value };
  }
  update(actor, id, revision, definition) { return this.locked(() => this.#update(actor, id, revision, definition)); }
  #update(actor, id, revision, definition) {
    if (!trusted(actor)) return forbidden();
    const current = this.get(id);
    if (!current || !isOwner(actor, current)) return notFound();
    if (current.definition.revision !== revision) return { ok: false, reason: "conflict", path: "$.revision" };
    const checked = checkDashboard({ ...definition, id, revision: revision + 1 });
    if (!checked.ok) return checked;
    const problem = bindingProblem(current.orgId, checked.value);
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
