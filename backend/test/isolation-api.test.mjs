// Tenant isolation through the real Browser API, over local HTTP.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { A, B, VIEWER, COLLEAGUE, OUTSIDER, TENANTS, mentions, tenants } from "./tenants.mjs";

let s, made;
before(async () => {
  s = await tenants(19102);
  made = {};
  for (const t of [A, B]) {
    const group = (await s.api(t, "POST", "/api/groups", { name: `${t.marker} group` })).json;
    const dest = (await s.api(t, "POST", "/api/destinations", { name: `${t.marker} site`, url: `https://${t.user}.example.com`, groupIds: [group.id] })).json;
    const chat = (await s.api(t, "POST", "/api/conversations", { title: `${t.marker} chat` })).json;
    await s.api(t, "POST", `/api/conversations/${chat.id}/messages`, { text: `${t.marker} message` });
    made[t.user] = { group: group.id, dest: dest.id, chat: chat.id };
  }
});
after(() => s.close());
const state = () => JSON.stringify(s.store.read());
const others = (me) => TENANTS.filter((t) => t !== me);

test("lists and reads return only the caller's records and data", async () => {
  for (const me of [A, B]) {
    const paths = ["/api/dashboards", "/api/workspaces", "/api/destinations", "/api/groups", "/api/conversations", `/api/dashboards/${me.dash[0]}`, `/api/dashboards/${me.dash[0]}/data`,
      `/api/workspaces/${me.ws}`, `/api/destinations/${made[me.user].dest}`, `/api/conversations/${made[me.user].chat}`, "/api/sources", "/api/consent"];
    for (const path of paths) {
      const r = await s.api(me, "GET", path);
      assert.equal(r.status, 200, path);
      for (const x of others(me)) assert.ok(!mentions(r.text, x), `${path} leaks ${x.marker}`);
    }
  }
});

test("another tenant's id is answered exactly like a missing one, on every object route", async () => {
  const fake = { dashboard: "no-such-record", workspace: "no-such-record", dest: "dst_0000000000000000", chat: "c_0000000000000000" };
  for (const [me, other] of [[A, B], [B, A], [COLLEAGUE, A], [VIEWER, A]]) {
    const o = made[other.user];
    const routes = [
      [(x) => `/api/dashboards/${x}`, other.dash[0], fake.dashboard], [(x) => `/api/dashboards/${x}/data`, other.dash[1], fake.dashboard],
      [(x) => `/api/workspaces/${x}`, other.ws, fake.workspace], [(x) => `/api/destinations/${x}`, o.dest, fake.dest],
      [(x) => `/api/conversations/${x}`, o.chat, fake.chat], [(x) => `/api/conversations/${x}/events`, o.chat, fake.chat],
    ];
    for (const [path, theirs, missing] of routes) {
      const a = await s.api(me, "GET", path(theirs)), b = await s.api(me, "GET", path(missing));
      assert.equal(a.status, 404, path(theirs));
      assert.deepEqual([a.status, a.text], [b.status, b.text]);
      assert.ok(!mentions(a.text, other) && !a.text.includes(s.dir));
    }
  }
});

test("writes against another tenant's records are refused and change nothing", async () => {
  const o = made[B.user];
  const chatOf = async () => (await s.api(B, "GET", `/api/conversations/${o.chat}`)).text;
  const was = state(), chat = await chatOf();
  const attempts = [
    ["PUT", `/api/destinations/${o.dest}`, { revision: 1, name: "x", url: "https://x.example.com" }], ["DELETE", `/api/destinations/${o.dest}`],
    ["POST", `/api/destinations/${o.dest}/view`, {}], ["PUT", `/api/groups/${o.group}`, { revision: 1, name: "x" }], ["DELETE", `/api/groups/${o.group}`],
    ["POST", "/api/destinations", { name: "x", url: "https://x.example.com", groupIds: [o.group] }],
    ["DELETE", `/api/conversations/${o.chat}`], ["POST", `/api/conversations/${o.chat}/messages`, { text: "x" }], ["POST", `/api/conversations/${o.chat}/cancel`, {}],
    ["PUT", `/api/conversations/${o.chat}/binding`, { tabId: null }], ["POST", `/api/conversations/${o.chat}/approvals`, { approvalId: "x", decision: "approve" }],
    ["PUT", `/api/dashboards/${B.dash[0]}`, {}], ["DELETE", `/api/dashboards/${B.dash[0]}`], ["PUT", `/api/workspaces/${B.ws}`, {}], ["DELETE", `/api/workspaces/${B.ws}`],
  ];
  for (const [method, path, body] of attempts) {
    const r = await s.api(A, method, path, body);
    assert.ok(r.status >= 400, `${method} ${path} -> ${r.status}`);
    assert.ok(!mentions(r.text, B), path);
  }
  assert.equal(state(), was);
  assert.equal(await chatOf(), chat);
});

test("identity or ownership supplied by the client is ignored or refused", async () => {
  const spoof = `userId=${B.user}&orgId=${B.org}&ownerId=${B.user}`;
  const headers = { "x-user-id": B.user, "x-organization-id": B.org };
  for (const path of ["/api/dashboards", "/api/workspaces", "/api/destinations"]) {
    const r = await s.api(A, "GET", `${path}?${spoof}`, undefined, headers);
    assert.equal(r.status, 200);
    assert.ok(!mentions(r.text, B) && r.text.includes(A.marker));
  }
  const was = state();
  for (const extra of [{ ownerId: B.user }, { orgId: B.org }, { userId: B.user }]) {
    assert.equal((await s.api(A, "POST", "/api/destinations", { name: "x", url: "https://x.example.com", ...extra })).status, 400);
    assert.equal((await s.api(A, "POST", "/api/groups", { name: "x", ...extra })).status, 400);
    assert.equal((await s.api(A, "POST", "/api/consent/revoke", { kind: "mcp", clientId: "client_test", ...extra })).status, 400);
  }
  assert.equal(state(), was);
  // A token naming the other organization is not a membership there.
  assert.equal((await s.api(s.browser({ user: A.user, org: B.org }), "GET", "/api/dashboards")).status, 403);
});

test("unauthenticated, non-member, disconnected and OAuth principals get nothing", async () => {
  const check = async (who, status) => {
    for (const path of ["/api/dashboards", `/api/dashboards/${A.dash[0]}`, "/api/workspaces", "/api/destinations", "/api/sources"]) {
      const r = await s.api(who, "GET", path);
      assert.equal(r.status, status, path);
      assert.ok(!mentions(r.text, A));
    }
  };
  await check(null, 401);
  await check("not-a-token", 401);
  await check(OUTSIDER, 403);
  await check(s.oauth(A), 403);
  s.store.setRevoked(A.user, "nexus-web", true);
  await check(A, 403);
  assert.equal((await s.api(B, "GET", "/api/dashboards")).status, 200, "B is unaffected");
  s.store.setRevoked(A.user, "nexus-web", false);
});

test("a viewer reads its own records and cannot write; sharing cannot be granted while the switches are off", async () => {
  assert.equal((await s.api(VIEWER, "GET", `/api/dashboards/${VIEWER.dash[0]}`)).status, 200);
  const was = state();
  for (const [method, path, body] of [["POST", "/api/destinations", { name: "v", url: "https://v.example.com" }], ["POST", "/api/groups", { name: "v" }],
    ["DELETE", `/api/destinations/${made[A.user].dest}`]]) assert.equal((await s.api(VIEWER, method, path, body)).status, 403, path);
  assert.equal(state(), was);
  assert.equal(s.consent.switches.on(A.org), false);
  assert.ok((await s.api(A, "POST", "/api/consent", { kind: "chat", tier: "T0", revision: "x" })).status >= 400);
  assert.equal((await s.api(A, "GET", "/api/consent")).json.organizationEnabled, false);
});

test("live tab link: one tenant cannot use, disconnect or answer for another's tab", async () => {
  const tabId = "tab-synthetic-a-111111111111";
  const stop = new AbortController();
  const res = await fetch(new URL(`/api/session/events?tab=${tabId}`, s.resource), { headers: { authorization: `Bearer ${s.browser(A)}` }, signal: stop.signal });
  await res.body.getReader().read();
  for (const me of [B, COLLEAGUE]) {
    assert.equal((await s.api(me, "POST", "/api/session/state", { tabId, visible: true })).status, 409);
    assert.equal((await s.api(me, "POST", "/api/session/disconnect", { tabId })).status, 200, "answers, but touches only the caller's own tabs");
    assert.equal((await s.api(me, "POST", "/api/session/commands/command-0000000000000000/ack", { tabId })).status, 404);
    const chat = (await s.api(me, "POST", "/api/conversations", {})).json;
    assert.equal((await s.api(me, "PUT", `/api/conversations/${chat.id}/binding`, { tabId })).status, 409);
  }
  assert.equal((await s.api(A, "POST", "/api/session/state", { tabId, visible: true })).status, 200, "A's tab is still connected");
  stop.abort();
});
