// Data sources a person uploaded. The backend owns the bytes, the parsed table and every decision about them; metadata lives in the
// store (an added optional key, so an existing store file needs no migration) and each parsed table in its own atomically written file
// next to it. A source belongs to ONE person in ONE organization: it is invisible to everyone else, and it is only ever resolved for a
// verified human session (see app.mjs). The MCP tools never reach it: they use the synthetic catalog only.
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { replaceFile } from "./file-lock.mjs";

export const SOURCE_LIMITS = Object.freeze({ perOwner: 10, perOrg: 25, orgBytes: 20 * 1024 * 1024, name: 60 });
export const USER_SOURCE_ID = /^u_[0-9a-f]{16}$/;
const trusted = (a) => [a?.userId, a?.orgId].every((x) => typeof x === "string" && x !== "");
const fail = (reason, message, path = "$") => ({ ok: false, reason, path, message });
const publicMeta = (id, m) => ({ id, name: m.name, fields: m.fields, rowCount: m.rowCount, bytes: m.bytes, sha256: m.sha256, createdAt: new Date(m.createdAt).toISOString() });

/** Where a binding names this source: the dashboards that would break if it were deleted. */
const uses = (definition, id) => Object.values(definition?.data ?? {}).some((b) => b?.source === id);

export class UserSources {
  /** @param {import("./store.mjs").Store} store @param {string} dir */
  constructor(store, dir) { this.store = store; this.dir = dir; }
  #file(id) { return join(this.dir, `${id}.json`); }
  #all() { return this.store.read().userSources ?? {}; }
  #mine(actor) { return Object.entries(this.#all()).filter(([, m]) => m.orgId === actor.orgId && m.ownerId === actor.userId); }

  list(actor) { return trusted(actor) ? this.#mine(actor).map(([id, m]) => publicMeta(id, m)).sort((a, b) => a.createdAt < b.createdAt ? 1 : -1) : []; }
  get(actor, id) {
    if (!trusted(actor) || !USER_SOURCE_ID.test(String(id))) return null;
    const m = this.#all()[id];
    return m && m.orgId === actor.orgId && m.ownerId === actor.userId ? publicMeta(id, m) : null;
  }

  create(actor, rawName, ingested, now = Date.now()) {
    if (!trusted(actor)) return fail("forbidden", "Not allowed.");
    const name = typeof rawName === "string" ? rawName.trim() : "";
    // eslint-disable-next-line no-control-regex
    if (name === "" || name.length > SOURCE_LIMITS.name || /[\u0000-\u001f\u007f]/.test(name)) return fail("invalid_name", `Give the source a name of 1 to ${SOURCE_LIMITS.name} characters.`, "$.name");
    const id = `u_${randomBytes(8).toString("hex")}`;
    return this.store.change((d) => {
      const all = (d.userSources ??= {});
      const inOrg = Object.values(all).filter((m) => m.orgId === actor.orgId);
      const mine = inOrg.filter((m) => m.ownerId === actor.userId);
      if (mine.length >= SOURCE_LIMITS.perOwner) return fail("limit", `You can have at most ${SOURCE_LIMITS.perOwner} data sources.`);
      if (inOrg.length >= SOURCE_LIMITS.perOrg) return fail("limit", `This organization can have at most ${SOURCE_LIMITS.perOrg} data sources.`);
      if (inOrg.reduce((n, m) => n + m.bytes, 0) + ingested.bytes > SOURCE_LIMITS.orgBytes) return fail("limit", "This organization has used all of its data storage.");
      if (mine.some((m) => m.name.toLowerCase() === name.toLowerCase())) return fail("duplicate_name", `You already have a data source named "${name}".`, "$.name");
      mkdirSync(this.dir, { recursive: true });
      replaceFile(this.#file(id), JSON.stringify({ fields: ingested.fields, rows: ingested.rows }));
      all[id] = { orgId: actor.orgId, ownerId: actor.userId, name, fields: ingested.fields, rowCount: ingested.rows.length, bytes: ingested.bytes, sha256: ingested.sha256, createdAt: now };
      return { ok: true, value: publicMeta(id, all[id]) };
    });
  }

  /**
   * A whole batch of files, all or nothing, against the state `d` of ONE store change (the caller holds that change). Every limit and the
   * duplicate-name rule of `create` apply to the batch as a whole, and nothing in `d` changes unless all of it fits. Returns the new ids in
   * order and the table files the caller must write BEFORE the store file is written (and remove again if that write fails).
   * `items`: [{ name, ingested }].
   */
  stageMany(d, actor, items, now = Date.now()) {
    if (!trusted(actor)) return fail("forbidden", "Not allowed.");
    const all = (d.userSources ??= {});
    const inOrg = Object.values(all).filter((m) => m.orgId === actor.orgId);
    const mine = Object.entries(all).filter(([, m]) => m.orgId === actor.orgId && m.ownerId === actor.userId);
    const names = [], reused = [];
    for (const [i, it] of items.entries()) {
      const name = typeof it.name === "string" ? it.name.trim() : "";
      // eslint-disable-next-line no-control-regex
      if (name === "" || name.length > SOURCE_LIMITS.name || /[\u0000-\u001f\u007f]/.test(name)) return fail("invalid_name", `Give each data file a name of 1 to ${SOURCE_LIMITS.name} characters.`, `$.files[${i}].name`);
      if (names.includes(name.toLowerCase())) return fail("duplicate_name", `Two of the files are both named "${name}".`, `$.files[${i}].name`);
      // A name that exists is never overwritten. It is reused ONLY when the stored table is exactly the one in the file (same columns, types and every row, read back from disk).
      const same = mine.find(([, m]) => m.name.toLowerCase() === name.toLowerCase());
      if (same && this.#identical(same[0], it.ingested)) { reused[i] = same[0]; names.push(name.toLowerCase()); continue; }
      if (same) return fail("duplicate_name", `You already have a data source named "${name}" with different contents. Existing sources are never replaced: use a different name.`, `$.files[${i}].name`);
      names.push(name.toLowerCase());
    }
    const fresh = items.filter((_, i) => reused[i] === undefined);
    if (mine.length + fresh.length > SOURCE_LIMITS.perOwner) return fail("limit", `You can have at most ${SOURCE_LIMITS.perOwner} data sources.`);
    if (inOrg.length + fresh.length > SOURCE_LIMITS.perOrg) return fail("limit", `This organization can have at most ${SOURCE_LIMITS.perOrg} data sources.`);
    if (inOrg.reduce((n, m) => n + m.bytes, 0) + fresh.reduce((n, it) => n + it.ingested.bytes, 0) > SOURCE_LIMITS.orgBytes) return fail("limit", "This organization has used all of its data storage.");
    const ids = [], writes = [];
    for (const [i, it] of items.entries()) {
      if (reused[i] !== undefined) { ids.push(reused[i]); continue; }
      let id;
      do { id = `u_${randomBytes(8).toString("hex")}`; } while (Object.hasOwn(all, id) || ids.includes(id));
      ids.push(id);
      writes.push({ path: this.#file(id), body: JSON.stringify({ fields: it.ingested.fields, rows: it.ingested.rows }) });
      all[id] = { orgId: actor.orgId, ownerId: actor.userId, name: it.name.trim(), fields: it.ingested.fields, rowCount: it.ingested.rows.length, bytes: it.ingested.bytes, sha256: it.ingested.sha256, createdAt: now };
    }
    return { ok: true, ids, writes, dir: this.dir, reused: items.map((_, i) => reused[i] !== undefined) };
  }
  /** True only when the stored table of source `id`, read back from disk, has exactly these columns (names and types) and exactly these rows, in order. Never a name, count or hash comparison alone. */
  #identical(id, ingested) {
    const m = this.#all()[id];
    if (!m || !existsSync(this.#file(id))) return false;
    try {
      const t = JSON.parse(readFileSync(this.#file(id), "utf8"));
      return Array.isArray(t.fields) && Array.isArray(t.rows) && t.rows.length === ingested.rows.length
        && JSON.stringify(t.fields) === JSON.stringify(ingested.fields) && JSON.stringify(t.rows) === JSON.stringify(ingested.rows);
    } catch { return false; }
  }
  /** Read-only: would this batch be accepted right now? (Runs `stageMany` on a copy; nothing is stored.) */
  canStage(actor, items) {
    const r = this.stageMany({ userSources: structuredClone(this.#all()) }, actor, items);
    return r.ok ? { ok: true, reused: r.reused } : r;
  }

  remove(actor, id) {
    if (!trusted(actor) || !USER_SOURCE_ID.test(String(id))) return fail("not_found", "Not found.");
    const result = this.store.change((d) => {
      const m = (d.userSources ?? {})[id];
      if (!m || m.orgId !== actor.orgId || m.ownerId !== actor.userId) return fail("not_found", "Not found.");
      const inUse = Object.values(d.dashboards).filter((x) => x.orgId === actor.orgId && uses(x.definition, id)).length;
      if (inUse > 0) return fail("in_use", `${inUse} of your dashboards use this data source. Delete them first.`);
      delete d.userSources[id];
      return { ok: true };
    });
    if (result.ok) { try { unlinkSync(this.#file(id)); } catch { /* an orphan file is harmless and unreachable */ } }
    return result;
  }

  /** A preview for the owner: the first rows, never more than `limit`. */
  preview(actor, id, limit = 20) {
    const t = this.forActor(actor).table(actor?.orgId, id, "data");
    return t ? { fields: t.fields, rows: t.rows.slice(0, Math.max(1, Math.min(limit, 50))) } : null;
  }

  /** What the query engine sees: only this person's own tables in this organization, and only the "data" dataset. */
  forActor(actor) {
    return {
      table: (orgId, id, dataset) => {
        if (!trusted(actor) || orgId !== actor.orgId || dataset !== "data" || !USER_SOURCE_ID.test(String(id))) return undefined;
        const m = this.#all()[id];
        if (!m || m.orgId !== actor.orgId || m.ownerId !== actor.userId || !existsSync(this.#file(id))) return undefined;
        try { const t = JSON.parse(readFileSync(this.#file(id), "utf8")); return Array.isArray(t.fields) && Array.isArray(t.rows) ? t : undefined; } catch { return undefined; }
      },
    };
  }
}
