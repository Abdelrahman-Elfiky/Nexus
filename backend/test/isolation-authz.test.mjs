// Tenant isolation at the authorization, tool, storage and chat-bridge boundaries (no HTTP).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { allowed, allowedChat, allowedDestination, allowedSession } from "../src/authz.mjs";
import * as toolsModule from "../src/tools.mjs";
import { createToolBridge } from "../src/bridge.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { Store } from "../src/store.mjs";
import { SCOPES } from "../src/config.mjs";
import { A, B, VIEWER, COLLEAGUE, TENANTS, mentions, panel, tenants } from "./tenants.mjs";

let s;
before(async () => { s = await tenants(19101); });
after(() => s.close());
const actor = (t, more = {}) => ({ userId: t.user, orgId: t.org, clientId: "client_test", scopes: [...SCOPES], role: s.store.role(t.user, t.org), ...more });
const snapshot = () => JSON.stringify(s.store.read());
const unchanged = (fn) => { const was = snapshot(); const r = fn(); assert.equal(snapshot(), was, "nothing was written"); return r; };
const toolsOf = (who) => { const m = new Map(); toolsModule.buildServer(who, s.store, new SessionHub(), { collect: m }); return m; };
const run = async (who, name, args = {}) => { const r = await toolsOf(who).get(name).handler(args); return { isError: !!r.isError, text: r.content[0].text }; };

test("authorization: owner allowed; other tenant, same-organization colleague and missing record are all not_found", () => {
  const doc = s.store.get(A.dash[0]);
  assert.equal(allowed(actor(A), "get_dashboard", doc).ok, true);
  for (const other of [B, COLLEAGUE, VIEWER]) assert.deepEqual(allowed(actor(other), "get_dashboard", doc), { ok: false, code: "not_found" });
  assert.deepEqual(allowed(actor(A), "get_dashboard", null), { ok: false, code: "not_found" });
});

test("authorization: unknown action or tool, missing principal and missing ownership are denied", () => {
  assert.equal(allowed(actor(A), "delete_dashboard", s.store.get(A.dash[0])).ok, false);
  assert.equal(allowed(actor(A), "__proto__").ok, false);
  assert.equal(allowedDestination(actor(A), "share", undefined).ok, false);
  assert.equal(allowedChat(actor(A, { viaSession: true }), "export", undefined).ok, false);
  for (const bad of [undefined, null, {}, { userId: A.user }, actor(A, { userId: undefined }), actor(A, { orgId: null }), actor(A, { scopes: undefined })]) {
    assert.equal(allowed(bad, "list_dashboards").ok, false);
    assert.equal(allowedDestination(bad, "list", undefined).ok, false);
    assert.equal(allowedChat(bad, "list", undefined).ok, false);
    assert.equal(allowedSession(bad).ok, false);
  }
  // A record with no owner and a principal with no identity must not "match" on two missing values.
  assert.equal(allowed({ scopes: [...SCOPES], role: "editor" }, "get_dashboard", { definition: {} }).ok, false);
  assert.equal(allowed(actor(A), "get_dashboard", { definition: {} }).ok, false);
});

test("tools: every resource argument of every tool is declared, and an undeclared one cannot be registered", () => {
  const { checkResources } = toolsModule;
  assert.equal(typeof checkResources, "function", "there is a registration-time resource check");
  for (const [name, spec] of toolsOf(actor(A))) assert.doesNotThrow(() => checkResources(name, Object.keys(spec.schema.shape)));
  for (const arg of ["connectionId", "ownerId", "userId", "orgId", "workspaceIds", "dashboard_id"]) assert.throws(() => checkResources("new_tool", [arg]), /undeclared resource argument/);
});

test("tools: each tenant reads and lists only its own records; the other's ids are refused like ids that do not exist", async () => {
  for (const [me, other] of [[A, B], [B, A]]) {
    const who = actor(me);
    for (const name of ["list_dashboards", "workspace_list"]) {
      const { text } = await run(who, name);
      assert.ok(text.includes(me.marker));
      for (const x of TENANTS.filter((t) => t !== me)) assert.ok(!mentions(text, x), `${name} leaks ${x.marker}`);
    }
    for (const [name, arg, theirs] of [["get_dashboard", "dashboardId", other.dash[1]], ["workspace_get", "workspaceId", other.ws]]) {
      const guessed = await run(who, name, { [arg]: theirs }), missing = await run(who, name, { [arg]: "no-such-record" });
      assert.deepEqual(guessed, missing);
      assert.ok(guessed.isError && !mentions(guessed.text, other));
    }
  }
});

test("tools: every write against another tenant's record is refused and changes nothing", async () => {
  const definition = s.store.get(B.dash[0]).definition;
  const was = snapshot();
  assert.ok((await run(actor(A), "update_dashboard", { dashboardId: B.dash[0], revision: 1, definition })).isError);
  assert.ok((await run(actor(A), "workspace_update", { workspaceId: B.ws, revision: 1, title: "x", panels: [panel(A.dash[0])] })).isError);
  assert.ok((await run(actor(A), "workspace_update", { workspaceId: A.ws, revision: 1, title: "x", panels: [panel(B.dash[0])] })).isError, "another tenant's dashboard cannot be placed in my workspace");
  assert.ok((await run(actor(A), "workspace_create", { title: "x", panels: [panel(B.dash[0])] })).isError);
  assert.equal(snapshot(), was);
});

test("tools: a viewer reads its own records and writes nothing", async () => {
  const who = actor(VIEWER);
  assert.equal(who.role, "viewer");
  assert.ok(!(await run(who, "get_dashboard", { dashboardId: VIEWER.dash[0] })).isError);
  const was = snapshot();
  for (const [name, args] of [["create_dashboard", { definition: {} }], ["update_dashboard", { dashboardId: VIEWER.dash[0], revision: 1, definition: {} }],
    ["workspace_create", { title: "x", panels: [] }], ["workspace_update", { workspaceId: VIEWER.ws, revision: 1, title: "x", panels: [] }], ["destination_open", { destinationId: "x" }]]) {
    assert.match((await run(who, name, args)).text, /forbidden/, name);
  }
  assert.equal(snapshot(), was);
});

test("tools: source schema and query data follow the organization in the principal, never an argument", async () => {
  const id = JSON.parse((await run(actor(A), "source_list")).text)[0].id;
  const fields = JSON.parse((await run(actor(A), "source_describe", { sourceId: id })).text).fields.map((f) => f.name);
  const query = { sourceId: id, select: fields, limit: 5 };
  const mine = await run(actor(A), "source_query", query), theirs = await run(actor(B), "source_query", query);
  assert.ok(!mine.isError && !theirs.isError);
  assert.notEqual(mine.text, theirs.text);
  const { schema } = toolsOf(actor(A)).get("source_query");
  for (const extra of [{ orgId: B.org }, { organizationId: B.org }, { userId: B.user }]) assert.equal(schema.safeParse({ ...query, ...extra }).success, false);
});

test("storage: dashboard and workspace writes require the owner, whatever the caller checked", () => {
  const definition = s.store.get(B.dash[0]).definition;
  const mine = () => true;
  for (const who of [actor(A), actor(COLLEAGUE)]) {
    assert.equal(unchanged(() => s.store.update(who, B.dash[0], 1, definition)).reason, "not_found");
    assert.equal(unchanged(() => s.store.updateWorkspace(who, B.ws, 1, "taken", [], mine)).reason, "not_found");
    assert.equal(unchanged(() => s.store.saveWorkspace(who, B.ws, 2, "taken", [], mine)).reason, "not_found");
  }
  assert.equal(unchanged(() => s.store.update(actor(A), "no-such-record", 1, definition)).reason, "not_found");
  assert.equal(unchanged(() => s.store.updateWorkspace(actor(A), "no-such-record", 1, "x", [], mine)).reason, "not_found");
});

test("storage: every mutator refuses a missing or incomplete principal", () => {
  const def = s.store.get(A.dash[0]).definition;
  for (const who of [undefined, null, {}, { userId: A.user }, { orgId: A.org }]) {
    for (const call of [() => s.store.create(who, def), () => s.store.update(who, A.dash[0], 1, def), () => s.store.createWorkspace(who, "t", [], () => true),
      () => s.store.createDestination(who, { name: "n", url: "https://x.example.com" }), () => s.store.deleteDestination(who, "x"),
      () => s.store.createGroup(who, { name: "g" }), () => s.store.deleteGroup(who, "x")]) assert.equal(unchanged(call).ok, false);
  }
});

test("storage: A cannot change or delete B's destinations and groups", () => {
  const dest = s.store.createDestination(actor(B), { name: "B_PRIVATE_DATA site", url: "https://b.example.com" }).value;
  const group = s.store.createGroup(actor(B), { name: "B_PRIVATE_DATA group" }).value;
  for (const call of [() => s.store.updateDestination(actor(A), dest.id, 1, { name: "x", url: "https://x.example.com" }), () => s.store.deleteDestination(actor(A), dest.id),
    () => s.store.updateGroup(actor(A), group.id, 1, { name: "x" }), () => s.store.deleteGroup(actor(A), group.id)]) assert.equal(unchanged(call).reason, "not_found");
  assert.equal(unchanged(() => s.store.createDestination(actor(A), { name: "x", url: "https://x.example.com", groupIds: [group.id] })).reason, "unknown_group");
});

test("storage: a revocation flag that is not literally false counts as revoked", () => {
  for (const value of [true, "true", 1, "yes", null]) {
    s.store.change((d) => { d.revoked["synthetic-flag|c"] = value; });
    assert.equal(s.store.isRevoked("synthetic-flag", "c"), true, JSON.stringify(value));
  }
  s.store.change((d) => { d.revoked["synthetic-flag|c"] = false; });
  assert.equal(s.store.isRevoked("synthetic-flag", "c"), false);
});

test("bridge: a navigation cancelled during the membership recheck is never sent to the tab", async () => {
  const hub = new SessionHub(), sent = [];
  const tabId = "tab-synthetic-a-000000000000";
  hub.connect({ userId: A.user, orgId: A.org, tabId }, { send: (o) => sent.push(o), end() {} }, { closeAt: Date.now() + 60000 });
  const commands = () => sent.filter((m) => m.type === "command");
  const ctl = new AbortController();
  const bridge = createToolBridge({ actor: actor(A), store: s.store, hub, tabId, recheck: async () => { ctl.abort(); return actor(A); }, callTimeoutMs: 1000 });
  const r = await bridge.call("workspace_home", {}, { signal: ctl.signal });
  assert.equal(r.error, "cancelled");
  assert.deepEqual(commands(), []);
  const aborted = new AbortController(); aborted.abort();
  const direct = hub.issue(actor(A), { type: "home" }, { signal: aborted.signal });
  assert.deepEqual(commands(), []);
  assert.equal((await direct).code, "cancelled");
  hub.disconnect({ userId: A.user, orgId: A.org, tabId });
});

test("bridge: a user who lost membership runs no further tool, and another tenant's tab is never used", async () => {
  const hub = new SessionHub(), sent = [];
  const tabB = "tab-synthetic-b-000000000000";
  hub.connect({ userId: B.user, orgId: B.org, tabId: tabB }, { send: (o) => sent.push(o), end() {} }, { closeAt: Date.now() + 60000 });
  const bound = createToolBridge({ actor: actor(A), store: s.store, hub, tabId: tabB, callTimeoutMs: 1000 });
  assert.equal((await bound.call("workspace_home", {})).ok, false);
  const gone = createToolBridge({ actor: actor(A), store: s.store, hub, recheck: async () => null });
  assert.deepEqual(await gone.call("list_dashboards", {}), { ok: false, error: "not_authorized" });
  assert.deepEqual(sent.filter((m) => m.type === "command"), []);
  hub.disconnect({ userId: B.user, orgId: B.org, tabId: tabB });
});

// Open findings. These record what happens TODAY so that a change in behavior is noticed; they are NOT guarantees.
test("storage: no role record, or an unreadable one, grants no write access", () => {
  assert.equal(s.store.role("synthetic-nobody", "synthetic-org-a"), "viewer");
  for (const value of ["Editor", "owner", true, 1, null]) {
    s.store.change((d) => { d.roles["synthetic-odd|synthetic-org-a"] = value; });
    assert.equal(s.store.role("synthetic-odd", "synthetic-org-a"), "viewer", JSON.stringify(value));
  }
});
test("M7: a write cannot start inside another write, where it would be overwritten", () => {
  const operator = new Store(s.store.path);
  s.store.change(() => { assert.throws(() => operator.setRevoked("synthetic-race", "client_test", true), { code: "lock_busy" }); });
  operator.setRevoked("synthetic-race", "client_test", true);
  assert.equal(s.store.isRevoked("synthetic-race", "client_test"), true);
});
