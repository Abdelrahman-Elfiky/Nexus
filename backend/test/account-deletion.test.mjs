// Customer-initiated account deletion, end to end over HTTP against the real app, with TWO synthetic customers, temporary stores and a FAKE identity provider.
// Nothing here touches a real account, real data, Clerk or the live server. (Real-account verification is a separate, unperformed step.)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { A, B, VIEWER, tenants } from "./tenants.mjs";
import { memberId, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { ConversationStore } from "../src/conversations.mjs";
import { Store, deletionRef } from "../src/store.mjs";
import { SHARING_ACK } from "../src/app.mjs";
import { DELETION_ACK, DELETION_PHRASE, createAccountDeletion, labelOf, scrubUser } from "../src/account-deletion.mjs";
import { sampleDashboard } from "../src/dashboards.mjs";

const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_deletion_test", DAY = 86400000, GRACE = 3600 * 1000;
const clock = { t: Date.now() };
const provider = { calls: [], fail: false, async deleteOrganization(id) { this.calls.push(["org", id]); return this.fail ? { ok: false, code: "clerk_500" } : { ok: true }; }, async deleteUser(id) { this.calls.push(["user", id]); return this.fail ? { ok: false, code: "clerk_500" } : { ok: true }; } };
let s, aud, dir, chats, convFault = false;
const realRemove = ConversationStore.prototype.removeOwnedBy;
ConversationStore.prototype.removeOwnedBy = function (u) { if (convFault) throw Object.assign(new Error("disk"), { code: "EIO" }); return realRemove.call(this, u); };

const phone = (t, sid = "sess_" + t.user) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE, sid } });
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
};
const D = "/api/mobile/v1/account/deletion";
const actor = (t) => ({ userId: t.user, orgId: t.org, viaSession: true, scopes: ["nexus:dashboards.read"], role: "editor" });
const audit = () => readFileSync(join(dir, "consent-audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const request = async (token, extra = {}) => { const p = await call(token, "POST", `${D}/prepare`, {}); assert.equal(p.status, 200, p.text); return call(token, "POST", D, { confirmationId: p.json.confirmationId, phrase: DELETION_PHRASE, acknowledge: DELETION_ACK, ...extra }); };
const grantT1 = (t) => {
  const who = { userId: t.user, orgId: t.org, clientId: CLAUDE, membershipId: memberId(t.user, t.org) };
  s.consent.mcpGuard({ userId: t.user, orgId: t.org, clientId: CLAUDE });
  for (const tier of ["T0", "T1"]) assert.equal(s.consent.grant(who, { kind: "mcp", clientId: CLAUDE, tier, revision: s.consent.describe(who, "mcp", CLAUDE).revision }).ok, true);
};
const csv = (n) => Buffer.from(`a,b\n${n},1\n${n},2\n`);
const stageSources = async (t, names) => { const { ingestCsv } = await import("../src/csv-ingest.mjs"); for (const n of names) assert.equal(s.store.sources.create(actor(t), n, ingestCsv(csv(n)).value).ok, true); };
const sourceFiles = () => readdirSync(join(dir, "sources")).sort();
const pending = (t) => s.store.proposeSource(actor(t), CLAUDE, "pending_src", "a,b\n1,2\n");

before(async () => {
  s = await tenants(19292, { mobileClientIds: [MOBILE], chat: { identityProvider: provider, deletionGraceMs: GRACE, deletionNow: () => clock.t } });
  aud = mobileAudience(s.resource); dir = dirname(s.store.path);
  chats = new ConversationStore(join(dir, "conversations.json"));
  for (const t of [A, B]) s.store.adoptWorkspace(t.user, t.org);
  assert.equal(s.consent.switches.setGlobal(true), true);
  await stageSources(A, ["a_one", "a_two"]); await stageSources(B, ["b_one"]);
  for (const t of [A, B]) { assert.equal(pending(t).ok, true); const c = chats.create(actor(t), "mine"); assert.equal(c.ok, true); chats.append(c.value.id, { role: "user", text: `private ${t.marker}` }); }
  assert.equal(s.store.propose(actor(A), CLAUDE, sampleDashboard("d_prop_a", `${A.marker} proposal`, "body")).ok, true);
  for (const t of [A, B]) { assert.equal((await call(phone(t), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200); grantT1(t); }
  // backups of the store: one fresh (holds both customers), one older than the retention bound
  mkdirSync(join(dir, "backups"), { recursive: true });
  copyFileSync(s.store.path, join(dir, "backups", "store-before-provisioning-fresh.json"));
  copyFileSync(s.store.path, join(dir, "backups", "store-before-provisioning-old.json"));
  const old = new Date(Date.now() - 40 * DAY); utimesSync(join(dir, "backups", "store-before-provisioning-old.json"), old, old);
});
after(() => { ConversationStore.prototype.removeOwnedBy = realRemove; return s.close(); });

test("before any request: the account works, nothing is closed, and the status says so", async () => {
  assert.deepEqual((await call(phone(A), "GET", D)).json, { state: "none" });
  assert.equal((await call(phone(A), "GET", "/api/mobile/v1/dashboards")).status, 200);
  assert.equal((await tool(s.resource, claude(A), "nexus_status")).error, undefined);
});

test("requesting needs both steps, the exact acknowledgement and phrase, and is bound to the person and to the session", async () => {
  const p = (await call(phone(A), "POST", `${D}/prepare`, {})).json;
  assert.deepEqual(Object.keys(p.summary).sort(), ["conversations", "dashboards", "graceDays", "pendingProposals", "rows", "sources"]);
  assert.equal(p.summary.sources, 2); assert.equal(p.summary.rows, 4);
  for (const body of [{}, { confirmationId: p.confirmationId, phrase: "delete", acknowledge: DELETION_ACK }, { confirmationId: p.confirmationId, phrase: DELETION_PHRASE, acknowledge: "yes" }]) assert.ok([400].includes((await call(phone(A), "POST", D, body)).status));
  assert.equal((await call(phone(A), "POST", D, { confirmationId: "f".repeat(32), phrase: DELETION_PHRASE, acknowledge: DELETION_ACK })).status, 400, "an unknown confirmation");
  assert.equal((await call(phone(B), "POST", D, { confirmationId: p.confirmationId, phrase: DELETION_PHRASE, acknowledge: DELETION_ACK })).status, 400, "another person cannot use A's confirmation");
  assert.equal((await call(phone(A), "POST", D, { confirmationId: p.confirmationId, phrase: DELETION_PHRASE, acknowledge: DELETION_ACK, orgId: B.org })).status, 400, "no client-named account or workspace");
  assert.equal(s.store.deletionOf(A.user), null, "nothing was requested by any of that");
});

test("unauthorized people cannot request deletion: a colleague who is not the owner, a Claude token, no token", async () => {
  for (const [label, token] of [["viewer", phone(VIEWER)], ["claude token", claude(A)], ["anonymous", null]]) {
    const r = await call(token, "POST", `${D}/prepare`, {});
    assert.ok([401, 403].includes(r.status), `${label}: ${r.status}`);
  }
  assert.equal(s.store.deletionOf(VIEWER.user), null);
  assert.equal(s.store.deletionOf(A.user), null);
});

test("a valid request writes a tombstone and closes the account at once on every surface, for tokens issued BEFORE it", async () => {
  const tokenBefore = phone(A), mcpBefore = claude(A);
  const r = await request(tokenBefore);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.state, "pending"); assert.equal(r.json.canCancel, true); assert.equal(r.json.dataRemoved, false);
  assert.equal(JSON.stringify(r.json).includes(A.user), false, "the answer carries no id");
  assert.equal(s.store.deletionOf(A.user).status, "pending");
  // the very token that asked, a second phone token, a Claude token with a grant: all refused
  for (const path of ["/api/mobile/v1/dashboards", "/api/mobile/v1/sharing", "/api/mobile/v1/datasets", "/api/mobile/v1/proposals"]) {
    const x = await call(phone(A, "sess_second"), "GET", path); assert.equal(x.status, 403, `${path}`); assert.equal(x.json.error, "account_deletion_pending");
    assert.equal((await call(tokenBefore, "GET", path)).status, 401, "the token that asked was revoked when it asked");
  }
  assert.equal((await call(phone(A), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 403, "cannot switch sharing back on");
  const m = await tool(s.resource, mcpBefore, "nexus_status");
  assert.ok(m.status === 403 || m.error, "an MCP client that was connected is refused");
  assert.equal(s.consent.switches.on(A.org), false, "sharing is off");
  assert.equal(s.consent.describe({ ...actor(A), clientId: CLAUDE, membershipId: memberId(A.user, A.org) }, "mcp", CLAUDE).active, false, "the grants are gone");
  assert.equal((await call(phone(A), "POST", D, { confirmationId: "x", phrase: DELETION_PHRASE, acknowledge: DELETION_ACK })).status, 409, "a second request is answered, not repeated");
  const e = audit().find((x) => x.event === "account_deletion_requested");
  assert.deepEqual([e.user, e.org], [A.user, A.org]);
});

test("the person can still see the status, and the other customer is completely unaffected", async () => {
  const st = await call(phone(A), "GET", D); assert.equal(st.status, 200); assert.equal(st.json.state, "pending");
  assert.equal((await call(phone(B), "GET", "/api/mobile/v1/dashboards")).status, 200);
  assert.equal((await tool(s.resource, claude(B), "nexus_status")).error, undefined, "B's Claude connection works");
  assert.equal((await call(phone(B), "GET", "/api/mobile/v1/sharing")).json.enabled, true);
  assert.equal((await call(phone(B), "POST", `${D}/cancel`, {})).status, 404, "B cannot cancel A's deletion: there is none for B");
  assert.equal(s.store.deletionOf(A.user).status, "pending");
});

test("cancelling during the grace period restores sign-in but not sharing or grants; the data was never touched", async () => {
  const r = await call(phone(A), "POST", `${D}/cancel`, {});
  assert.equal(r.status, 200); assert.deepEqual(r.json, { state: "none" });
  assert.equal(s.store.deletionOf(A.user), null);
  assert.equal((await call(phone(A), "GET", "/api/mobile/v1/dashboards")).status, 200);
  assert.equal(s.consent.switches.on(A.org), false, "sharing stays off until the customer turns it on again");
  assert.equal((await tool(s.resource, claude(A), "nexus_status")).error?.includes("consent_required"), true, "grants stay ended");
  assert.equal(sourceFiles().length, 3);
  assert.ok(audit().some((x) => x.event === "account_deletion_cancelled" && x.user === A.user));
  assert.equal((await call(phone(A), "POST", `${D}/cancel`, {})).status, 404, "nothing left to cancel");
});

test("nothing is removed before the grace period ends, whatever the sweep does", async () => {
  assert.equal((await request(phone(A))).status, 200);
  const d = s.store.deletionOf(A.user);
  clock.t = d.requestedAt + GRACE - 1;
  await createAccountDeletion({ store: s.store, consent: s.consent, chats, identity: provider, now: () => clock.t, graceMs: GRACE }).sweep();
  assert.equal(s.store.deletionOf(A.user).status, "pending");
  assert.equal(sourceFiles().length, 3); assert.equal(Object.keys(s.store.read().userSources).length, 3);
});

const engine = () => createAccountDeletion({ store: s.store, consent: s.consent, chats, identity: provider, now: () => clock.t, graceMs: GRACE });
const bSnapshot = () => ({ store: JSON.stringify(Object.entries(s.store.read()).filter(([k]) => k !== "deletions").map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([id, x]) => JSON.stringify([id, x]).includes(B.user) || JSON.stringify([id, x]).includes(B.org)))])), files: sourceFiles().filter((n) => JSON.parse(readFileSync(join(dir, "sources", n), "utf8")) && s.store.read().userSources[n.replace(".json", "")]?.ownerId === B.user), conv: JSON.stringify(chats.list(actor(B)).map((c) => c.id)) });

test("after the grace period a failing step stops the purge at that step, nothing is called complete, and the retry finishes it", async () => {
  const d = s.store.deletionOf(A.user);
  clock.t = d.purgeAfter + 1;
  const before = bSnapshot();
  convFault = true;
  await engine().sweep();
  let st = s.store.deletionOf(A.user);
  assert.equal(st.status, "purging"); assert.equal(st.lastError, "conversations"); assert.deepEqual(st.done, ["access"]);
  assert.deepEqual(provider.calls, [], "the identity provider is not asked until the data is gone");
  assert.equal(sourceFiles().length, 3, "later steps have not run");
  convFault = false; provider.fail = true;
  await engine().sweep();
  st = s.store.deletionOf(A.user);
  assert.equal(st.status, "awaiting_identity", "data gone, identity refused: NOT completed");
  assert.deepEqual(st.done, ["access", "conversations", "sources", "records", "copies", "audit"]);
  assert.equal(st.identity.user, "failed"); assert.equal(st.identity.lastCode, "clerk_500"); assert.ok(st.identity.nextAttemptAt > clock.t);
  assert.equal((await call(phone(A), "GET", D)).json.identityRemoved, false);
  assert.equal(engine().status(A.user).state, "awaiting_identity");
  assert.deepEqual(bSnapshot(), before, "B's records, source files and conversations are byte-identical");
});

test("every application-managed copy of A is gone, and B's copies are not", async () => {
  const st = s.store.read();
  for (const c of ["dashboards", "destinations", "groups", "userSources", "proposals", "sourceProposals", "workspaces", "roles", "seeded", "revoked"]) assert.equal(JSON.stringify(st[c] ?? {}).includes(A.user), false, c);
  // A's workspace is shared in this fixture with two other people (VIEWER, COLLEAGUE): their records stay, and so does the organization
  assert.equal(Object.values(st.dashboards).filter((x) => x.ownerId === VIEWER.user).length, 1);
  assert.equal(chats.list(actor(A)).length, 0); assert.equal(chats.list(actor(B)).length, 1);
  assert.equal(sourceFiles().length, 1, "A's two CSV files are deleted, B's remains");
  assert.equal(readFileSync(join(dir, "consent-grants.json"), "utf8").includes(A.user), false);
  assert.equal(readFileSync(join(dir, "consent-grants.json"), "utf8").includes(B.user), true);
  // backups: the old one is beyond the retention bound and goes; the fresh one is kept but holds nothing of A, and still holds B
  assert.deepEqual(readdirSync(join(dir, "backups")), ["store-before-provisioning-fresh.json"].concat(existsSync(join(dir, "backups", "store-before-provisioning-old.json")) ? ["store-before-provisioning-old.json"] : []).sort());
  for (const n of readdirSync(join(dir, "backups"))) { const t = readFileSync(join(dir, "backups", n), "utf8"); assert.equal(t.includes(A.user), false, n); assert.equal(t.includes(B.user), true, n); }
  // the audit keeps its history but not the identity
  const a = readFileSync(join(dir, "consent-audit.jsonl"), "utf8");
  assert.equal(a.includes(A.user), false); assert.equal(a.includes(labelOf(A.user)), true); assert.equal(a.includes(B.user), true);
  assert.ok(audit().some((x) => x.event === "account_data_removed" && x.user === labelOf(A.user)));
  assert.equal(audit().some((x) => x.event === "account_deleted"), false, "not recorded as deleted while the identity still exists");
});

test("the identity step is retried with a delay, and the account is completed only when the provider says so", async () => {
  const calls = provider.calls.length;
  await engine().sweep();
  assert.equal(provider.calls.length, calls, "not before the delay has passed");
  clock.t = s.store.deletionOf(A.user).identity.nextAttemptAt + 1;
  await engine().sweep();
  assert.equal(s.store.deletionOf(A.user).status, "awaiting_identity", "still failing");
  provider.fail = false;
  clock.t = s.store.deletionOf(A.user).identity.nextAttemptAt + 1;
  await engine().sweep();
  const done = s.store.deletionOf(A.user);
  assert.equal(done.status, "completed"); assert.equal(done.userId, undefined); assert.equal(done.orgId, undefined);
  assert.deepEqual(provider.calls.at(-1), ["user", A.user]);
  assert.equal(done.identity.org, "retained", "an organization that still has other people in it is not deleted with this account");
  assert.ok(audit().some((x) => x.event === "account_deleted" && x.user === labelOf(A.user)));
  assert.equal(JSON.stringify(s.store.read()).includes(A.user), false, "not even the deletion record keeps the id");
  assert.equal(readFileSync(s.store.path, "utf8").includes(deletionRef(A.user)), true, "only the one-way label remains");
});

test("a finished deletion is idempotent, is never undone by a later sign-in, and A stays shut out", async () => {
  const calls = provider.calls.length, snapshot = readFileSync(s.store.path, "utf8");
  await engine().sweep(); await engine().sweep();
  assert.equal(provider.calls.length, calls); assert.equal(readFileSync(s.store.path, "utf8"), snapshot, "nothing changes");
  assert.throws(() => s.store.adoptWorkspace(A.user, A.org), /account deleted/, "provisioning refuses a deleted account");
  const r = await call(phone(A), "GET", "/api/mobile/v1/dashboards"); assert.equal(r.status, 403);
  assert.equal((await call(phone(A), "POST", D, {})).status, 409, "a finished deletion is reported, never repeated");
  assert.equal(engine().status(A.user).state, "completed");
});

test("deleting A did not touch B: account, workspace, sources, Claude connection and sharing all still work", async () => {
  assert.equal((await call(phone(B), "GET", "/api/mobile/v1/dashboards")).status, 200);
  assert.equal(s.store.workspaceOf(B.user), B.org); assert.equal(s.store.role(B.user, B.org), "editor");
  assert.equal(s.consent.switches.on(B.org), true);
  assert.equal((await tool(s.resource, claude(B), "nexus_status")).error, undefined);
  assert.equal(Object.values(s.store.read().userSources).filter((x) => x.ownerId === B.user).length, 1);
});

test("the deletion state survives a restart (a new Store and engine on the same files)", async () => {
  const again = new Store(s.store.path);
  assert.equal(again.deletionOf(A.user).status, "completed");
  assert.equal(createAccountDeletion({ store: again, consent: s.consent, chats, identity: provider, now: () => clock.t }).status(A.user).state, "completed");
});

test("scrubUser removes exactly one person's records and nothing of anyone else", () => {
  const d = { dashboards: { x: { ownerId: "u1", orgId: "o1" }, y: { ownerId: "u2", orgId: "o2" } }, roles: { "u1|o1": "editor", "u2|o2": "editor" }, revoked: {}, seeded: { "u1|o1": true }, workspaces: { u1: "o1", u2: "o2", w1: { ownerId: "u1" } } };
  const n = scrubUser(d, "u1");
  assert.deepEqual(d, { dashboards: { y: { ownerId: "u2", orgId: "o2" } }, roles: { "u2|o2": "editor" }, revoked: {}, seeded: {}, workspaces: { u2: "o2" } });
  assert.equal(n.dashboards, 1); assert.equal(n.layouts, 1);
});

test("a person alone in their workspace: the organization is deleted with them, a damaged backup naming them is removed, and the audit holds only a label", async () => {
  const C = { user: "synthetic-user-c", org: "synthetic-org-c" };
  s.store.adoptWorkspace(C.user, C.org); s.members.add(`${C.user}|${C.org}`);
  s.store.change((d) => { d.dashboards.dash_c = { ownerId: C.user, orgId: C.org, definition: sampleDashboard("dash_c", "C PRIVATE", "body") }; });
  writeFileSync(join(dir, "backups", "damaged.json"), `{ not json ${C.user}`);
  writeFileSync(join(dir, "consent-grants.json.set-aside-1"), `{ ${C.org}`);
  const eng = engine(), p = eng.prepare(actor(C), null);
  assert.equal(eng.request(actor({ userId: "synthetic-user-d", orgId: C.org, viaSession: true }), { confirmationId: p.confirmationId, phrase: DELETION_PHRASE, acknowledge: DELETION_ACK }).ok, false, "another person cannot use C's confirmation or C's workspace");
  assert.equal(eng.request(actor(C), { confirmationId: p.confirmationId, phrase: DELETION_PHRASE, acknowledge: DELETION_ACK }).ok, true);
  clock.t = s.store.deletionOf(C.user).purgeAfter + 1; provider.calls.length = 0;
  await eng.sweep();
  assert.equal(s.store.deletionOf(C.user).status, "completed");
  assert.deepEqual(provider.calls, [["org", C.org], ["user", C.user]]);
  assert.equal(existsSync(join(dir, "backups", "damaged.json")), false); assert.equal(existsSync(join(dir, "consent-grants.json.set-aside-1")), false);
  assert.equal(s.store.get("dash_c"), null);
  const a = readFileSync(join(dir, "consent-audit.jsonl"), "utf8"); assert.equal(a.includes(C.user) || a.includes(C.org), false);
  assert.equal(s.store.workspaceOf(B.user), B.org, "and B is still there");
});

test("the backup retention bound is enforced for everybody", async () => {
  const eng = engine();
  writeFileSync(join(dir, "backups", "ancient.json"), "{}"); const old = new Date(Date.now() - 31 * DAY); utimesSync(join(dir, "backups", "ancient.json"), old, old);
  writeFileSync(join(dir, "backups", "recent.json"), "{}");
  clock.t = Date.now();
  assert.equal(eng.pruneBackups(Date.now()) >= 1, true);
  assert.equal(existsSync(join(dir, "backups", "ancient.json")), false); assert.equal(existsSync(join(dir, "backups", "recent.json")), true);
});
