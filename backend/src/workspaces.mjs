// A person's own Nexus workspace, created for them the first time they sign in. Nobody creates or picks a Clerk organization by hand.
//
// Identity comes only from a verified token (the caller passes a userId it has already verified). The workspace is a Clerk organization plus two Nexus
// records (store.workspaces[userId] and the editor role in that organization), made idempotently:
//   * the organization carries private metadata naming its one owner (organization slugs are disabled on this Clerk instance), so a retry after a crash FINDS it instead of making a second;
//   * an organization Clerk itself made for the person at sign-up (created by them, sole member, unmarked) is ADOPTED and marked, rather than a second one made;
//   * the person is its creator/admin member (Clerk's own membership, server-side), and every request still re-checks live membership in admit();
//   * a per-user in-process queue plus one store transaction stop concurrent first requests from provisioning twice.
// Removing someone's membership later ends their access: this never re-adds a person who already has a recorded workspace.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** The only Clerk calls this needs, over the real SDK client. This instance has organization slugs disabled, so a workspace is found by its private owner marker, never by name or slug. */
export function clerkWorkspaceApi(clerk) {
  const MARK = "nexusPersonalFor";
  const own = async (userId) => (await clerk.users.getOrganizationMembershipList({ userId, limit: 100 })).data;
  const detail = (organizationId) => clerk.organizations.getOrganization({ organizationId, includeMembersCount: true });
  return {
    /** Every organization this person belongs to that Nexus already marked as their workspace, oldest first. */
    async listPersonal(userId) {
      const out = [];
      for (const m of await own(userId)) { const o = await detail(m.organization.id); if (o.privateMetadata?.[MARK] === userId) out.push({ id: o.id, createdAt: o.createdAt }); }
      return out.sort((x, y) => x.createdAt - y.createdAt);
    },
    /** An organization Clerk itself made for this person at sign-up: created by them, administered by them, with nobody else in it, and not marked for anyone. */
    async findAdoptable(userId) {
      for (const m of await own(userId)) {
        if (m.role !== "org:admin") continue;
        const o = await detail(m.organization.id);
        if (o.createdBy === userId && o.membersCount === 1 && !o.privateMetadata?.[MARK]) return o.id;
      }
      return null;
    },
    async tag(orgId, userId) { await clerk.organizations.updateOrganizationMetadata(orgId, { privateMetadata: { [MARK]: userId } }); },
    async create({ userId, name }) { return (await clerk.organizations.createOrganization({ name, createdBy: userId, privateMetadata: { [MARK]: userId } })).id; },
    async remove(orgId) { await clerk.organizations.deleteOrganization(orgId); },
  };
}

export function createWorkspaces({ store, api, log = () => {}, backupDir = join(dirname(store.path), "backups") }) {
  const inflight = new Map();
  let backedUp = false;
  const backup = () => {
    if (backedUp) return;
    mkdirSync(backupDir, { recursive: true });
    if (!store.backupJson(join(backupDir, `store-before-provisioning-${new Date().toISOString().replace(/[:.]/g, "-")}.json`))) return;
    backedUp = true;
  };
  async function provision(userId) {
    const known = store.workspaceOf(userId);
    if (known) return known;
    if (store.deletionOf(userId)) throw Object.assign(new Error("account deleted"), { code: "account_deleted" }); // a closed account is never provisioned again
    backup(); // the first write of this process is preceded by a copy of the store: the rollback point
    let orgId = (await api.listPersonal(userId))[0]?.id; // already marked for this person (a retry, or another process got there first)
    let created = false;
    if (!orgId) {
      const adopt = await api.findAdoptable(userId); // the personal organization Clerk made for them: use it rather than make a second
      if (adopt) { await api.tag(adopt, userId); orgId = adopt; }
    }
    if (!orgId) {
      const mine = await api.create({ userId, name: "My workspace" });
      created = true;
      const all = await api.listPersonal(userId); // two processes may have both created: the oldest wins, a newer one of ours is removed
      orgId = all[0]?.id ?? mine;
      if (created && orgId !== mine && all.some((o) => o.id === mine)) { try { await api.remove(mine); } catch { /* an empty organization of ours; harmless if it stays */ } }
    }
    const adopted = store.adoptWorkspace(userId, orgId); // atomic: first writer wins
    log("workspace_ready", { user: userId, created: adopted.created });
    return adopted.orgId;
  }
  /** The organization id this verified user works in. Concurrent calls for one user share one run. */
  return (userId) => {
    if (typeof userId !== "string" || !/^user_[A-Za-z0-9]+$/.test(userId)) return Promise.reject(new Error("workspace: not a Clerk user id"));
    let p = inflight.get(userId);
    if (!p) { p = provision(userId).finally(() => inflight.delete(userId)); inflight.set(userId, p); }
    return p;
  };
}

/**
 * Wraps a token verifier so the organization is always the person's own workspace (created on first use), never a claim in the token.
 * Used for /mcp (Claude) and for the browser session, so every surface agrees on where a person's data lives.
 */
export const withWorkspace = (inner, workspaceFor) => async (authorization) => {
  const v = await inner(authorization);
  if (!v.ok) return v;
  try { return { ...v, principal: { ...v.principal, orgId: await workspaceFor(v.principal.userId) } }; }
  catch { return { ok: false, reason: "workspace unavailable" }; }
};
