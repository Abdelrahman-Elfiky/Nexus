// The tool registry (src/tool-registry.mjs) is the ONE declaration of every tool. These tests prove: nothing can be registered
// without a declaration; an inconsistent registry fails closed; every table derived from it equals what the code had before the
// migration (test/fixtures/tool-golden.json, captured from the previous implementation); external and internal exposure cannot
// diverge; result filtering is driven by the declarations; and the internal bridge works with no MCP transport.
// Synthetic data, temporary folders, nothing external.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { NEEDS } from "../src/authz.mjs";
import { CHAT_TOOLS, createToolBridge } from "../src/bridge.mjs";
import { SCOPE_READ, SCOPE_WRITE } from "../src/config.mjs";
import { minimizeResult } from "../src/content.mjs";
import { createConsent, verifyClassification } from "../src/consent.mjs";
import { TOOLS } from "../src/egress-policy.mjs";
import { SessionHub } from "../src/sessions.mjs";
import { Store } from "../src/store.mjs";
import { buildServer } from "../src/tools.mjs";
import { TOOL_REGISTRY, chatToolsFrom, egressFrom, needsFrom, toolsOn, validateRegistry } from "../src/tool-registry.mjs";
import { TEST_IDENTITY } from "./helpers.mjs";

const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/tool-golden.json", import.meta.url), "utf8"));
const ALICE = { userId: "user_alice", orgId: "org_a" };
function rig(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-registry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new Store(join(dir, "store.json")), hub: new SessionHub() };
}
const build = (t, options = {}) => { const { store, hub } = rig(t); const collect = new Map(); buildServer({ ...ALICE, scopes: [], role: "viewer" }, store, hub, { collect, ...options }); return collect; };
const clone = (e) => JSON.parse(JSON.stringify(e));
const without = (name) => TOOL_REGISTRY.filter((e) => e.name !== name);

// ---- 1-3: declarations, implementations, duplicates ----

test("every registered tool has a declaration and every declaration has an implementation", (t) => {
  assert.deepEqual([...build(t).keys()].sort(), TOOL_REGISTRY.map((e) => e.name).sort());
});

test("a tool without a declaration cannot be registered: building the server fails", (t) => {
  assert.throws(() => build(t, { registry: without("nexus_status") }), /nexus_status.*no registry declaration/);
});

test("a declaration without an implementation fails the build", (t) => {
  const ghost = { ...clone(TOOL_REGISTRY[0]), name: "ghost_tool" };
  assert.throws(() => build(t, { registry: [...TOOL_REGISTRY, ghost] }), /ghost_tool.*no implementation/);
});

test("a tool's resource arguments must equal its declaration", (t) => {
  const e = clone(TOOL_REGISTRY.find((x) => x.name === "get_dashboard")); e.resources = [];
  assert.throws(() => build(t, { registry: [...without("get_dashboard"), e] }), /get_dashboard.*resource arguments/);
});

test("the registry cannot declare a tool twice, and cannot be empty", () => {
  assert.throws(() => validateRegistry([...TOOL_REGISTRY, TOOL_REGISTRY[0]]), /declared twice/);
  assert.throws(() => validateRegistry([]), /no tools declared/);
  assert.throws(() => validateRegistry(undefined), /no tools declared/);
});

// ---- startup validation fails closed ----

const mutated = (name, change) => { const list = TOOL_REGISTRY.map(clone); change(list.find((e) => e.name === name)); return list; };
for (const [what, name, change, message] of [
  ["a missing description", "whoami", (e) => { e.description = ""; }, /description/],
  ["a missing access type", "whoami", (e) => { delete e.access; }, /access/],
  ["an unsupported access type", "whoami", (e) => { e.access = "admin"; }, /access/],
  ["an invalid resource argument", "get_dashboard", (e) => { e.resources = ["ownerId"]; }, /resource arguments/],
  ["an unsupported exposure surface", "whoami", (e) => { e.surfaces = ["public"]; }, /exposure surface/],
  ["a missing classification", "whoami", (e) => { delete e.egress; }, /egress/],
  ["an unknown tier", "whoami", (e) => { e.egress.tier = "T9"; }, /egress/],
  ["a write tool on any surface", "create_dashboard", (e) => { e.surfaces = ["chat"]; }, /write tool/],
  ["an external tool that is not read-only", "destination_open", (e) => { e.surfaces = ["mcp"]; }, /external tool/],
  ["an external tool without a result allowlist", "nexus_status", (e) => { e.result = null; }, /external tool/],
  ["an offered tool without a result allowlist", "destination_open", (e) => { e.result = null; }, /result allowlist/],
  ["a result field of an unknown type", "nexus_status", (e) => { e.result.fields.code = "anything"; }, /result allowlist/],
  ["an empty result allowlist", "nexus_status", (e) => { e.result.fields = {}; }, /result allowlist/],
  ["a list result requiring a field it does not declare", "destination_list", (e) => { e.result.required = ["secret"]; }, /list result/],
]) test(`startup fails closed on ${what}`, () => assert.throws(() => validateRegistry(mutated(name, change)), message));

test("the classification table must equal the registry: any difference fails closed", () => {
  verifyClassification();
  assert.throws(() => verifyClassification({ ...TOOLS, nexus_status: { ...TOOLS.nexus_status, tier: "T5" } }), /nexus_status\.tier/);
  const extra = { ...TOOLS }; delete extra.whoami;
  assert.throws(() => verifyClassification(extra), /differ/);
});

// ---- 4: derived values equal the previous implementation exactly ----

// The golden file is the pre-registry implementation. Milestone R1 changed exactly two things, stated here and nowhere else: the static schema
// is now offered externally (T1), and one new tool exists, propose_dashboard (records a pending proposal only, T1). Everything else is unchanged.
const R1_NEEDS = { dashboard_overview: SCOPE_READ, propose_dashboard: SCOPE_READ, user_source_list: SCOPE_READ, propose_source: SCOPE_READ };
const R1_TOOLS = { schema_get: { ...GOLDEN.TOOLS.schema_get, mvpOffered: true }, propose_dashboard: { tier: "T1", kind: "dashboard-proposal", mvpOffered: true, confirm: false },
  // T2 (policy 2): names and columns of the person's own uploads, MCP only. Never values.
  user_source_list: { tier: "T2", kind: "source-metadata", mvpOffered: true, confirm: false },
  // T2 (MCP Apps): titles, widget types and pending-proposal names of the person's own dashboards. Never values or chart data.
  dashboard_overview: { tier: "T2", kind: "metadata", mvpOffered: true, confirm: false },
  // T3 (policy 3): the assistant may SEND a data file as a pending proposal; the person approves it in the app.
  propose_source: { tier: "T3", kind: "source-proposal", mvpOffered: true, confirm: false } };
test("derived permissions, tool lists, classification, descriptions and schemas equal the previous implementation, apart from the two stated R1 changes", (t) => {
  assert.deepEqual({ ...NEEDS }, { ...GOLDEN.NEEDS, ...R1_NEEDS });
  assert.deepEqual([...CHAT_TOOLS], GOLDEN.CHAT_TOOLS);
  assert.deepEqual(JSON.parse(JSON.stringify(TOOLS)), { ...GOLDEN.TOOLS, ...R1_TOOLS });
  assert.deepEqual(JSON.parse(JSON.stringify(egressFrom())), { ...GOLDEN.TOOLS, ...R1_TOOLS });
  assert.deepEqual({ ...needsFrom() }, { ...GOLDEN.NEEDS, ...R1_NEEDS });
  assert.deepEqual([...chatToolsFrom()], GOLDEN.CHAT_TOOLS);
  const tools = build(t);
  for (const [name, g] of Object.entries(GOLDEN.tools)) {
    if (name === "nexus_status") {
      // Stated change R2: the description now says what the tool reports (this authenticated connection) and that the browser-link fields are legacy.
      assert.match(tools.get(name).description, /authenticated/); assert.match(tools.get(name).description, /legacy browser link/);
      assert.match(tools.get(name).description, /documentVisible/, "the browser-tab details it already explained are kept");
    } else if (name === "schema_get") assert.ok(tools.get(name).description.startsWith(g.description.replace(/\.$/, "")), "the schema description only gained a sentence");
    else assert.equal(tools.get(name).description, g.description, `${name} description`);
    assert.deepEqual(JSON.parse(JSON.stringify(z.toJSONSchema(tools.get(name).schema))), g.schema, `${name} input schema`);
  }
  assert.deepEqual([...tools.keys()].filter((n) => !Object.hasOwn(GOLDEN.tools, n)), ["dashboard_overview", "propose_dashboard", "propose_source", "user_source_list"]);
});

test("result filtering gives exactly what it gave before, for every captured input", () => {
  for (const [tool, samples] of Object.entries(GOLDEN.samples)) samples.forEach((s, i) => assert.deepEqual(JSON.parse(JSON.stringify(minimizeResult(tool, s))), GOLDEN.minimized[tool][i], `${tool} #${i}`));
});

// ---- 5, 10, 11: exposure cannot diverge; no write exposure; egress stays off ----

test("external and internal exposure follow the declarations: /mcp = the declared mcp surface, the bridge = the declared chat surface", (t) => {
  const guard = createConsent({ store: rig(t).store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY }).mcpGuard({ ...ALICE, clientId: "client_test" });
  const offered = TOOL_REGISTRY.map((e) => e.name).filter((n) => guard.offers(n)).sort();
  assert.deepEqual(offered, [...toolsOn("mcp")].sort());
  assert.deepEqual(offered, ["dashboard_overview", "destination_list", "nexus_status", "propose_dashboard", "propose_source", "schema_get", "user_source_list"]);
  assert.deepEqual([...CHAT_TOOLS].sort(), [...toolsOn("chat")].sort());
  for (const n of toolsOn("mcp")) if (!["dashboard_overview", "propose_dashboard", "propose_source", "user_source_list"].includes(n)) assert.ok(toolsOn("chat").includes(n), `${n}: what is external is also available internally, never the reverse`);
  assert.ok(!toolsOn("chat").includes("user_source_list"), "uploaded-data metadata is for the outside client under its own consent, not the in-app conversation");
  assert.ok(!toolsOn("chat").includes("propose_dashboard"), "the conversation engine cannot propose: it has its own, human-confirmed path");
});

test("no write tool is exposed on any surface; navigation needs the write scope and is internal only", () => {
  for (const e of TOOL_REGISTRY) {
    if (e.access === "write") assert.deepEqual(e.surfaces, [], e.name);
    if (!["read", "propose"].includes(e.access)) assert.ok(!e.surfaces.includes("mcp"), `${e.name} is not external`);
    assert.equal(NEEDS[e.name], ["read", "propose"].includes(e.access) ? SCOPE_READ : SCOPE_WRITE, e.name);
  }
  assert.deepEqual(toolsOn("mcp").map((n) => TOOL_REGISTRY.find((e) => e.name === n).access), ["read", "read", "read", "propose", "propose", "read", "read"]);
  assert.deepEqual(TOOL_REGISTRY.filter((e) => e.access === "propose").map((e) => e.name), ["propose_dashboard", "propose_source"], "exactly two proposing tools, and no tool approves");
  assert.ok(!TOOL_REGISTRY.some((e) => /approve|decide|accept/.test(e.name)), "no tool name approves anything");
});

test("egress and sharing stay off: a fresh consent service has every organization's switch off and no tool is offered", (t) => {
  const consent = createConsent({ store: rig(t).store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY });
  assert.equal(consent.switches.on("org_a"), false);
  assert.equal(consent.mcpGuard({ ...ALICE, clientId: "client_test" }).check("destination_list"), null, "no grant exists");
});

// ---- 7-9: isolation, consent and the internal bridge ----

test("the backend invokes an authorized tool through its internal bridge, with no MCP transport, only for the person's own data", async (t) => {
  const { store, hub } = rig(t);
  store.seed(ALICE.userId, ALICE.orgId); store.seed("user_bob", "org_b");
  assert.equal(store.createDestination(ALICE, { name: "Alice Site", url: "https://synthetic.example.test/" }).ok, true);
  assert.equal(store.createDestination({ userId: "user_bob", orgId: "org_b" }, { name: "Bob Site", url: "https://bob.example.test/" }).ok, true);
  let member = { ...ALICE, scopes: [], role: "viewer" };
  const bridge = createToolBridge({ actor: member, store, hub, recheck: async () => member });
  const mine = await bridge.call("destination_list", {});
  assert.equal(mine.ok, true);
  assert.ok(JSON.stringify(mine).includes("Alice Site") && !JSON.stringify(mine).includes("Bob Site"));
  assert.equal((await bridge.call("create_dashboard", {})).error, "unknown_tool");
  assert.equal((await bridge.call("whoami", {})).error, "unknown_tool");
  assert.equal((await bridge.call("destination_open", { destinationId: "x" })).error, "forbidden", "a viewer may not navigate");
  member = null;
  assert.deepEqual(await bridge.call("destination_list", {}), { ok: false, error: "not_authorized" });
});

test("cross-tenant access stays denied for every declared resource argument", async (t) => {
  const { store, hub } = rig(t);
  store.seed("user_bob", "org_b");
  const bobs = store.createDestination({ userId: "user_bob", orgId: "org_b" }, { name: "Bob Site", url: "https://bob.example.test/" }).value.id;
  const bobDash = store.list().find((d) => d.ownerId === "user_bob").id;
  const actor = { ...ALICE, scopes: [SCOPE_READ, SCOPE_WRITE], role: "editor" };
  const bridge = createToolBridge({ actor, store, hub, recheck: async () => actor });
  const refused = [await bridge.call("get_dashboard", { dashboardId: bobDash }), await bridge.call("destination_open", { destinationId: bobs })];
  for (const r of refused) { assert.equal(r.ok, false); assert.ok(!JSON.stringify(r).includes("Bob")); }
});
