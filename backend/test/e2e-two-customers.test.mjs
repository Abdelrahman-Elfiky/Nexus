// The whole onboarding journey for TWO BRAND-NEW customers, with nobody preparing anything for them: no pre-made workspace, role, sharing, grant or source.
// Real HTTP, the real native phone sign-in verifier, the real provisioning code (against a stand-in for Clerk's organization API), real MCP tools, real approval route.
// SYNTHETIC: this proves Nexus's side. It is NOT a real Claude account, a real Clerk user, or Claude Desktop (see CLAUDE-SELF-SERVICE.md).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { createWorkspaces } from "../src/workspaces.mjs";
import { allowMcp, sign, start, tool } from "./helpers.mjs";
import { SHARING_ACK } from "../src/app.mjs";

const AUD = "nexus-mobile-native-app", CLAUDE_1 = "claude_e2e_1", CLAUDE_2 = "claude_e2e_2";
const N1 = { user: "user_EndToEndOne0001" }, N2 = { user: "user_EndToEndTwo0002" };
const orgs = [];
const api = {
  async listPersonal(u) { return orgs.filter((o) => o.mark === u).map((o) => ({ id: o.id, createdAt: o.at })); },
  async findAdoptable() { return null; },
  async tag() {},
  async create({ userId }) { const o = { id: `org_e2e${orgs.length + 1}`, mark: userId, at: orgs.length + 1 }; orgs.push(o); return o.id; },
  async remove() {},
};
let s;
const native = (t) => sign(AUD, { user: t.user, org: undefined, header: { typ: "JWT", cat: "cl_B7d4PD222AAA" }, claims: { org_id: undefined, scope: undefined, client_id: undefined, sid: `sess_${t.user}` } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", "x-nexus-features": "bundle-review", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, text, json };
};
const dash = (id) => ({ nds: 2, id, revision: 1, title: id, data: { t: { source: "file-1", dataset: "data", select: ["a", "b"], aggregates: [{ field: "b", fn: "sum", as: "total" }] } }, widgets: [{ id: "m1", type: "metric", title: "T", data: "t", value: { field: "total", aggregate: "sum" }, format: "integer" }], layout: { wide: [["m1"]], compact: [["m1"]] } });
const CSV1 = "a,b\nx,1\ny,2\n";
const P = "/api/mobile/v1/proposals";

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "nx-e2e2-"));
  const store = new Store(join(dir, "store.json"));
  const ws = createWorkspaces({ store, api });
  let members; // the stand-in for Clerk's membership answer: a person belongs to the workspace Nexus provisioned for them
  s = await start(19331, { store, nativeAudience: AUD, nativeWorkspace: async (u) => { const org = await ws(u); members?.add(`${u}|${org}`); return org; } });
  members = s.members; s.members.clear();
  assert.equal(s.consent.switches.setGlobal(true), true); // the operator's kill switch is on, as in the live system; nothing else is prepared
});
after(() => s.close());
const orgOf = (t) => s.store.workspaceOf(t.user);
const mcp = (t, client) => sign(s.resource, { user: t.user, org: orgOf(t), claims: { client_id: client } });


const CSV2 = "a,b\nq,40\nr,2\n";
const rows = (r) => JSON.stringify(r.json ?? r.text);

test("end to end for two customers: Claude proposes with their own CSV, nothing exists until THEIR phone approves, then each sees only their own dashboard and data", async () => {
  const plan = [[N1, CLAUDE_1, "e2e-one", CSV1, [3]], [N2, CLAUDE_2, "e2e-two", CSV2, [42]]]; // the dashboard sums column b: 1+2 and 40+2
  for (const [t] of plan) await call(native(t), "GET", "/api/mobile/v1/me");
  for (const [t, c, id, csv] of plan) {
    // Nothing is prepared in the phone app: authorizing Claude through OAuth is what connects it (the first verified call below).
    const r = await tool(s.resource, mcp(t, c), "propose_dashboard", { definition: dash(id), files: [{ ref: "file-1", name: `Data ${id}`, csv }] });
    assert.equal(r.error, undefined, r.error);
    const row = (await call(native(t), "GET", P)).json.find((x) => x.id === r.value.proposalId);
    assert.ok(row, "the proposal is in this customer's phone app");
    assert.equal((await call(native(t), "GET", "/api/mobile/v1/dashboards")).json.some((d) => d.title === id), false, "before approval there is no dashboard");
    assert.ok([401, 403, 404].includes((await call(mcp(t, c), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status), "Claude's token cannot approve");
    assert.equal((await call(native(t), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status, 200);
  }
  const idOf = {};
  for (const [t, , title, , own] of plan) {
    const list = (await call(native(t), "GET", "/api/mobile/v1/dashboards")).json;
    const mine = list.filter((d) => d.title === title);
    assert.equal(mine.length, 1, "this customer's approved dashboard is there once");
    assert.equal(list.some((d) => d.title === plan.find((p) => p[0] !== t)[2]), false, "and the other customer's is not");
    idOf[title] = mine[0].id;
    const data = await call(native(t), "GET", `/api/mobile/v1/dashboards/${mine[0].id}/data`);
    assert.equal(data.status, 200, data.text);
    for (const v of own) assert.ok(rows(data).includes(`"total":${v}`) || rows(data).includes(`${v}`), `own total present: ${v} in ${rows(data).slice(0, 300)}`);
    const foreign = plan.find((p) => p[0] !== t)[4][0];
    assert.equal(rows(data).includes(`"total":${foreign}`), false, "never the other customer's numbers");
  }
  const other = idOf["e2e-two"];
  assert.equal((await call(native(N1), "GET", `/api/mobile/v1/dashboards/${other}`)).status, 404);
  assert.equal((await call(native(N1), "GET", `/api/mobile/v1/dashboards/${other}/data`)).status, 404);
  // Claude, connected as customer one, cannot read customer two's dashboard through MCP either.
  const via = await tool(s.resource, mcp(N1, CLAUDE_1), "get_dashboard", { id: other });
  assert.ok(via.error || via.value === undefined || !JSON.stringify(via.value).includes("Data e2e-two"));
});
