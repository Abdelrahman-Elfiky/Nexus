// Nexus account, Claude connection and outside accounts (Google/Gmail, ...) are separate identities. Nexus knows a person ONLY by the identity provider's subject
// (the token's `sub`). An e-mail address, a name, or the account a person uses inside Claude or Google is never read, never matched and never links accounts.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { createWorkspaces } from "../src/workspaces.mjs";
import { allowMcp, sign, start, tool } from "./helpers.mjs";
import { SHARING_ACK } from "../src/app.mjs";

const AUD = "nexus-mobile-native-app", SAME_EMAIL = "same.person@example.test";
const A = { user: "user_NexusAccountA001" }, B = { user: "user_NexusAccountB002" };
const orgs = [];
const api = {
  async listPersonal(u) { return orgs.filter((o) => o.mark === u).map((o) => ({ id: o.id, createdAt: o.at })); },
  async findAdoptable() { return null; },
  async tag() {},
  async create({ userId }) { const o = { id: `org_sep${orgs.length + 1}`, mark: userId, at: orgs.length + 1 }; orgs.push(o); return o.id; },
  async remove() {},
};
let s;
const native = (t, extra = {}) => sign(AUD, { user: t.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: undefined, scope: undefined, client_id: undefined, sid: `sess_${t.user}`, email: SAME_EMAIL, email_verified: true, ...extra } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
};
const orgOf = (t) => s.store.workspaceOf(t.user);
const mcp = (t, client, extra = {}) => sign(s.resource, { user: t.user, org: orgOf(t), claims: { client_id: client, ...extra } });

before(async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), "nx-sep-")), "store.json"));
  const ws = createWorkspaces({ store, api });
  let members;
  s = await start(19311, { store, nativeAudience: AUD, nativeWorkspace: async (u) => { const org = await ws(u); members?.add(`${u}|${org}`); return org; } });
  members = s.members; s.members.clear();
});
after(() => s.close());

test("two Nexus accounts with the SAME e-mail address are two people with two workspaces: nothing links them", async () => {
  const a = await call(native(A), "GET", "/api/mobile/v1/me"), b = await call(native(B), "GET", "/api/mobile/v1/me");
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.notEqual(a.json.orgId, b.json.orgId);
  assert.equal(orgs.length, 2);
});

test("claims about e-mail, name or the Google account in a token never change who the caller is", async () => {
  const me = await call(native(A, { email: "someone.else@example.test", name: "Somebody Else", google_account: "google-account-C" }), "GET", "/api/mobile/v1/me");
  assert.equal(me.status, 200);
  assert.equal(me.json.orgId, orgOf(A), "still account A's own workspace");
  assert.equal(orgs.length, 2, "no new workspace was created because the e-mail differs");
});

test("the Claude side is its own identity: a grant to one Claude client never admits another Claude client, even for the same Nexus account", async () => {
  assert.equal((await call(native(A), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
  allowMcp(s.consent, A.user, orgOf(A), "claude_account_B", "T1");
  assert.equal((await tool(s.resource, mcp(A, "claude_account_B"), "nexus_status")).error, undefined);
  assert.ok((await tool(s.resource, mcp(A, "claude_other_account"), "nexus_status")).error, "a different Claude connection has no access until the customer allows it");
});

test("a Claude token with another person's e-mail still acts only as its own Nexus account, and B cannot be reached from A's grant", async () => {
  const forged = mcp(A, "claude_account_B", { email: SAME_EMAIL, preferred_username: B.user });
  assert.equal((await tool(s.resource, forged, "nexus_status")).error, undefined);
  const r = await tool(s.resource, mcp(B, "claude_account_B"), "nexus_status");
  // B authorized its own Claude through OAuth, which connects B's own workspace once; A's grant is never what admits B.
  assert.equal(r.error, undefined);
  assert.equal(JSON.stringify(r).includes(A.user), false, "nothing of A is visible to B");
});

test("disconnecting Claude does not sign the customer out of Nexus, and reconnecting needs their own Allow", async () => {
  const live = mcp(A, "claude_account_B");
  assert.equal((await call(native(A), "POST", "/api/mobile/v1/sharing/disable", {})).status, 200);
  assert.ok((await tool(s.resource, live, "nexus_status")).error);
  assert.equal((await call(native(A), "GET", "/api/mobile/v1/me")).status, 200, "the Nexus session is untouched");
  assert.equal((await call(native(A), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
  assert.ok((await tool(s.resource, live, "nexus_status")).error, "reconnecting alone grants nothing");
  allowMcp(s.consent, A.user, orgOf(A), "claude_account_B", "T1");
  assert.equal((await tool(s.resource, live, "nexus_status")).error, undefined);
});
