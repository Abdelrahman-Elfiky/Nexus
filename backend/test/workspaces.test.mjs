import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { createWorkspaces } from "../src/workspaces.mjs";

/** A stand-in for the Clerk calls provisioning makes: organizations have ids and an owner marker, no slugs. */
function fakeClerk({ delayMs = 0 } = {}) {
  const orgs = []; // { id, mark, createdBy, members:Set, role, createdAt }
  let n = 0, creates = 0, removes = 0, clock = 0;
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  const mine = (u) => orgs.filter((o) => o.members.has(u));
  return {
    orgs, get creates() { return creates; }, get removes() { return removes; },
    seed(o) { orgs.push({ id: `org_${++n}`, mark: null, createdBy: null, members: new Set(), createdAt: ++clock, ...o, members: new Set(o.members ?? []) }); return orgs.at(-1).id; },
    async listPersonal(u) { await wait(); return mine(u).filter((o) => o.mark === u).sort((x, y) => x.createdAt - y.createdAt).map((o) => ({ id: o.id, createdAt: o.createdAt })); },
    async findAdoptable(u) { await wait(); const o = mine(u).find((x) => x.createdBy === u && x.members.size === 1 && !x.mark); return o?.id ?? null; },
    async tag(id, u) { orgs.find((o) => o.id === id).mark = u; },
    async create({ userId }) { await wait(); creates++; return this.seed({ mark: userId, createdBy: userId, members: [userId] }); },
    async remove(id) { removes++; orgs.splice(orgs.findIndex((o) => o.id === id), 1); },
  };
}
const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "nx-ws-")); return { dir, store: new Store(join(dir, "store.json")) }; };

test("a first sign-in creates one personal workspace and an editor role inside it", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const org = await ws("user_Abc123");
  assert.match(org, /^org_/);
  assert.equal(store.role("user_Abc123", org), "editor");
  assert.equal(store.workspaceOf("user_Abc123"), org);
  assert.equal(api.creates, 1);
});

test("the same person again reuses their workspace and creates nothing", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const a = await ws("user_Abc123"), b = await ws("user_Abc123");
  assert.equal(a, b); assert.equal(api.creates, 1);
});

test("many simultaneous first requests make exactly one workspace", async () => {
  const { store } = fresh(), api = fakeClerk({ delayMs: 15 }), ws = createWorkspaces({ store, api });
  const all = await Promise.all(Array.from({ length: 12 }, () => ws("user_Abc123")));
  assert.equal(new Set(all).size, 1); assert.equal(api.creates, 1);
});

test("two server processes racing: both may create, the oldest organization wins and the newer one is removed", async () => {
  const { store } = fresh(), api = fakeClerk({ delayMs: 10 });
  const a = createWorkspaces({ store, api }), b = createWorkspaces({ store, api }); // separate in-process queues, shared Clerk and store
  const [x, y] = await Promise.all([a("user_Abc123"), b("user_Abc123")]);
  assert.equal(x, y);
  assert.equal(Object.keys(store.read().workspaces).length, 1);
  assert.equal(api.orgs.filter((o) => o.mark === "user_Abc123").length, 1); // no duplicate left behind
});

test("a crash after Clerk created the organization but before Nexus recorded it is healed on retry", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const id = await api.create({ userId: "user_Abc123" }); // Clerk has it, marked; Nexus has no record
  const org = await ws("user_Abc123");
  assert.equal(org, id); assert.equal(api.creates, 1);
});

test("the organization Clerk made for the person at sign-up is adopted and marked, not duplicated", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const clerkMade = api.seed({ createdBy: "user_Abc123", members: ["user_Abc123"] });
  const org = await ws("user_Abc123");
  assert.equal(org, clerkMade); assert.equal(api.creates, 0);
  assert.equal(api.orgs[0].mark, "user_Abc123");
  assert.equal(store.role("user_Abc123", org), "editor");
});

test("an organization with other members, or made by someone else, is never adopted", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const shared = api.seed({ createdBy: "user_Abc123", members: ["user_Abc123", "user_Other"] });
  const theirs = api.seed({ createdBy: "user_Other", members: ["user_Abc123"] });
  const org = await ws("user_Abc123");
  assert.notEqual(org, shared); assert.notEqual(org, theirs); assert.equal(api.creates, 1);
  assert.equal(api.orgs.find((o) => o.id === shared).mark, null);
});

test("different people get different workspaces and never see each other's role", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const a = await ws("user_Aaa"), b = await ws("user_Bbb");
  assert.notEqual(a, b);
  assert.equal(store.role("user_Aaa", b), "viewer");
  assert.equal(store.role("user_Bbb", a), "viewer");
});

test("another person's marked organization is never used for this person", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  api.seed({ mark: "user_Evil", createdBy: "user_Evil", members: ["user_Evil", "user_Victim"] });
  const org = await ws("user_Victim");
  assert.equal(api.orgs.find((o) => o.id === org).mark, "user_Victim"); assert.equal(api.creates, 1);
});

test("an id that is not a Clerk user id is refused before anything is created", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  for (const bad of ["", "alice", "org_1", "user_", "user_a|b", undefined, 5]) await assert.rejects(ws(bad));
  assert.equal(api.creates, 0);
});

test("a person removed from their workspace later is not silently re-added once Nexus has the record", async () => {
  const { store } = fresh(), api = fakeClerk(), ws = createWorkspaces({ store, api });
  const org = await ws("user_Abc123");
  api.orgs.find((o) => o.id === org).members.delete("user_Abc123"); // an administrator removed them
  assert.equal(await ws("user_Abc123"), org); // the Nexus record stands; nothing is re-added or recreated
  assert.equal(api.creates, 1); // admit() still checks live membership and refuses them
});

test("the first provisioning writes a backup of the store beside it, and existing data is preserved", async () => {
  const { dir, store } = fresh();
  store.change((d) => { d.dashboards.keep = { orgId: "org_x", ownerId: "user_x", title: "kept" }; });
  const ws = createWorkspaces({ store, api: fakeClerk() });
  await ws("user_Abc123");
  assert.ok(existsSync(join(dir, "backups")));
  assert.equal(readdirSync(join(dir, "backups")).length, 1);
  assert.equal(store.read().dashboards.keep.title, "kept");
});

import { withWorkspace } from "../src/workspaces.mjs";
test("withWorkspace replaces any organization in the token with the person's own workspace, and refuses when none can be made", async () => {
  const { store } = fresh(), ws = createWorkspaces({ store, api: fakeClerk() });
  const inner = async () => ({ ok: true, principal: { userId: "user_Abc123", orgId: "org_attacker", clientId: "c", scopes: [] } });
  const v = await withWorkspace(inner, ws)("Bearer x");
  assert.equal(v.principal.orgId, store.workspaceOf("user_Abc123")); assert.notEqual(v.principal.orgId, "org_attacker");
  const none = await withWorkspace(async () => ({ ok: true, principal: { userId: "user_Abc123", orgId: null } }), ws)("x");
  assert.equal(none.principal.orgId, v.principal.orgId);
  assert.deepEqual(await withWorkspace(async () => ({ ok: false, reason: "bad" }), ws)("x"), { ok: false, reason: "bad" });
  const broken = createWorkspaces({ store: fresh().store, api: { ...fakeClerk(), listPersonal: async () => { throw new Error("clerk down"); } } });
  assert.equal((await withWorkspace(inner, broken)("x")).ok, false);
});
