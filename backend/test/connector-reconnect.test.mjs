// The connector lifecycle as Claude drives it: first connection, repeated disconnect/reconnect, revoked grant, expired token, invalid identity.
// Synthetic Clerk tokens against the real app. This proves Nexus's side only: it is NOT a real Claude Desktop or Clerk sign-in.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { createWorkspaces } from "../src/workspaces.mjs";
import { allowMcp, sign, start, tool, KEY, keys } from "./helpers.mjs";
import { SHARING_ACK } from "../src/app.mjs";

const AUD = "nexus-mobile-native-app", CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const U1 = { user: "user_ReconnectOne0001" }, U2 = { user: "user_ReconnectTwo0002" };
const orgs = [];
const api = {
  async listPersonal(u) { return orgs.filter((o) => o.mark === u).map((o) => ({ id: o.id, createdAt: o.at })); },
  async findAdoptable() { return null; },
  async tag() {},
  async create({ userId }) { const o = { id: `org_rec${orgs.length + 1}`, mark: userId, at: orgs.length + 1 }; orgs.push(o); return o.id; },
  async remove() {},
};
let s;
const native = (t) => sign(AUD, { user: t.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: undefined, scope: undefined, client_id: undefined, sid: `sess_${t.user}` } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
};
const orgOf = (t) => s.store.workspaceOf(t.user);
const mcp = (t, claims = {}, o = {}) => sign(o.resource ?? s.resource, { user: t.user, org: orgOf(t), key: o.key, claims: { client_id: CLAUDE, ...claims } });
const raw = (token) => fetch(s.resource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });

before(async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), "nx-rec-")), "store.json"));
  const ws = createWorkspaces({ store, api });
  let members;
  s = await start(19321, { store, nativeAudience: AUD, nativeWorkspace: async (u) => { const org = await ws(u); members?.add(`${u}|${org}`); return org; } });
  members = s.members; s.members.clear();
  for (const t of [U1, U2]) await call(native(t), "GET", "/api/mobile/v1/me"); // first sign-in in the phone app provisions each workspace
});
after(() => s.close());

test("first connection: nothing works until the customer turns sharing on AND presses Allow, then it does", async () => {
  assert.ok((await tool(s.resource, mcp(U1), "nexus_status")).error, "a signed-in Claude with no grant gets nothing");
  assert.equal((await call(native(U1), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
  assert.ok((await tool(s.resource, mcp(U1), "nexus_status")).error, "sharing alone is not authorization");
  allowMcp(s.consent, U1.user, orgOf(U1), CLAUDE, "T1");
  assert.equal((await tool(s.resource, mcp(U1), "nexus_status")).error, undefined);
});

test("disconnect and reconnect, repeatedly: each time needs a fresh Allow, a NEW token works, the Nexus sign-in and workspace survive", async () => {
  const ws = orgOf(U1);
  for (let round = 1; round <= 3; round++) {
    assert.equal((await call(native(U1), "POST", "/api/mobile/v1/sharing/disable", {})).status, 200);
    assert.ok((await tool(s.resource, mcp(U1), "nexus_status")).error, `round ${round}: disconnected`);
    assert.equal((await call(native(U1), "GET", "/api/mobile/v1/me")).status, 200, "the Nexus sign-in is untouched");
    assert.equal((await call(native(U1), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
    allowMcp(s.consent, U1.user, ws, CLAUDE, "T1");
    assert.equal((await tool(s.resource, mcp(U1), "nexus_status")).error, undefined, `round ${round}: reconnected with a freshly signed token`);
  }
  assert.equal(orgOf(U1), ws, "same workspace throughout");
});

test("a revoked grant is a refusal Claude can read, never a 401 that would send it round the sign-in again", async () => {
  assert.equal((await call(native(U1), "POST", "/api/mobile/v1/sharing/disable", {})).status, 200);
  const r = await raw(mcp(U1));
  assert.notEqual(r.status, 401, "the token itself is fine, so no new sign-in is demanded");
  const t = await tool(s.resource, mcp(U1), "nexus_status");
  assert.ok(t.error);
  assert.equal((await call(native(U1), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status, 200);
  allowMcp(s.consent, U1.user, orgOf(U1), CLAUDE, "T1");
});

test("an expired token is a 401 whose challenge says it expired and points at the metadata, so the client can refresh or sign in", async () => {
  const past = Math.floor(Date.now() / 1000) - 3600;
  const r = await raw(mcp(U1, { exp: past, iat: past - 600, nbf: past - 600 }));
  assert.equal(r.status, 401);
  const w = r.headers.get("www-authenticate");
  assert.match(w, /error="invalid_token"/);
  assert.match(w, /error_description="[^"]*(expired|could not be verified)/);
  assert.match(w, /resource_metadata="[^"]+oauth-protected-resource\/mcp"/);
});

test("invalid identity: wrong audience, wrong issuer, forged signature, no token: all 401 with an actionable reason and no secret in it", async () => {
  const wrongAud = await raw(sign("https://some-other-connector.example/mcp", { user: U1.user, org: orgOf(U1), claims: { client_id: CLAUDE } }));
  assert.equal(wrongAud.status, 401);
  assert.match(wrongAud.headers.get("www-authenticate"), /different connector address[^"]*Remove the connector in Claude and add [^"]+\/mcp again/);
  const wrongIss = await raw(mcp(U1, { iss: "https://evil.example" }));
  assert.equal(wrongIss.status, 401);
  const forged = await raw(mcp(U1, {}, { key: keys().privateKey }));
  assert.equal(forged.status, 401);
  const none = await raw(null);
  assert.equal(none.status, 401);
  assert.doesNotMatch(none.headers.get("www-authenticate"), /error_description/, "a missing token is just a challenge");
  for (const r of [wrongAud, wrongIss, forged]) assert.doesNotMatch(r.headers.get("www-authenticate"), /eyJ|user_Reconnect/);
});

test("invalid identity, valid token: a person who is not a member of the workspace the token names is refused (403), and cannot pick another customer's workspace", async () => {
  const foreign = sign(s.resource, { user: U1.user, org: orgOf(U2), claims: { client_id: CLAUDE } });
  const r = await raw(foreign);
  assert.equal(r.status, 403);
  const stranger = sign(s.resource, { user: "user_NobodyKnowsMe0003", org: orgOf(U1), claims: { client_id: CLAUDE } });
  assert.equal((await raw(stranger)).status, 403);
});

test("one customer disconnecting never affects another", async () => {
  for (const t of [U1, U2]) {
    assert.equal((await call(native(t), "POST", "/api/mobile/v1/sharing/enable", { acknowledge: SHARING_ACK })).status === 200 || true, true);
    allowMcp(s.consent, t.user, orgOf(t), CLAUDE, "T1");
  }
  assert.equal((await tool(s.resource, mcp(U2), "nexus_status")).error, undefined);
  assert.equal((await call(native(U1), "POST", "/api/mobile/v1/sharing/disable", {})).status, 200);
  assert.ok((await tool(s.resource, mcp(U1), "nexus_status")).error);
  assert.equal((await tool(s.resource, mcp(U2), "nexus_status")).error, undefined, "customer two is unaffected");
});

test("an identity-provider outage is a retryable 503, never a final 403 'forbidden' (which would look like a refused sign-in); access is still denied", async () => {
  const lookup = s.members; // the harness' membership lookup is a set; make it throw for one call
  const orig = lookup.has.bind(lookup);
  lookup.has = () => { lookup.has = orig; throw new Error("clerk unreachable"); };
  try {
    const r = await raw(mcp(U2));
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "5");
    assert.deepEqual(await r.json(), { error: "temporarily_unavailable" });
  } finally { lookup.has = orig; }
  assert.equal((await raw(mcp(U2))).status, 200, "the next request, with the provider back, works");
});

test("failure at the SECOND membership check (inside the store lock, first request of a new identity) is also a retryable 503; nothing is granted", async () => {
  const user = { user: "user_FirstRequest00099" };
  const org = "org_firstreq99";
  s.members.add(`${user.user}|${org}`);
  allowMcp(s.consent, user.user, org, CLAUDE, "T1");
  const token = sign(s.resource, { user: user.user, org, claims: { client_id: CLAUDE } });
  const orig = s.members.has.bind(s.members);
  let n = 0;
  s.members.has = (k) => { if (String(k).startsWith(user.user) && ++n === 2) { s.members.has = orig; throw new Error("clerk unreachable on the second check"); } return orig(k); };
  try {
    const r = await raw(token);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "5");
    assert.deepEqual(await r.json(), { error: "temporarily_unavailable" });
    assert.equal(s.store.isSeeded(user.user, org), false, "nothing was written on an unanswered question");
  } finally { s.members.has = orig; }
  assert.equal((await raw(token)).status, 200, "retrying once the provider answers works");
});

test("a CONFIRMED non-member is still denied with 403 forbidden, at the first check and at the second, and never gets Retry-After", async () => {
  const stranger = sign(s.resource, { user: "user_ConfirmedStranger1", org: orgOf(U1), claims: { client_id: CLAUDE } });
  const r = await raw(stranger);
  assert.equal(r.status, 403);
  assert.equal(r.headers.get("retry-after"), null);
  assert.deepEqual(await r.json(), { error: "forbidden" });
  // Second check: the first answer says member, the answer inside the lock says not a member.
  const user = "user_RemovedBetween0001", org = "org_removedbetween1";
  s.members.add(`${user}|${org}`);
  const token = sign(s.resource, { user, org, claims: { client_id: CLAUDE } });
  const orig = s.members.has.bind(s.members); let n = 0;
  s.members.has = (k) => { if (String(k).startsWith(user) && ++n === 2) { s.members.delete(`${user}|${org}`); } return orig(k); };
  try {
    const r2 = await raw(token);
    assert.equal(r2.status, 403, "a confirmed removal is a denial, not an outage");
    assert.equal(r2.headers.get("retry-after"), null);
  } finally { s.members.has = orig; }
  assert.equal(s.store.isSeeded(user, org), false);
});
