// What the three everyday MCP tools actually mean. Pinned because they LOOK contradictory to a customer:
//   nexus_status      = is a legacy BROWSER TAB (the "Claude link" in the Nexus web page) connected? It never looks at the OAuth grant.
//   destination_list  = the caller's OWN registered browser destinations; other people's are filtered out.
//   user_source_list  = the caller's own data sources, authorised by the OAuth token + consent grant alone.
// So a phone-only customer with a valid connection sees connected:false / no_active_session / [] / their sources, and that is correct.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { allowMcp, rpc, sign, start, tool } from "./helpers.mjs";

const ME = { userId: "user_StatusMeaning0001", orgId: "org_status_me" }, OTHER = { userId: "user_StatusOther00002", orgId: "org_status_other" };
let s;
before(async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), "nx-status-")), "store.json"));
  store.createDestination(OTHER, { name: "Someone else's site", url: "https://other.example.test/" });
  s = await start(19341, { store });
  s.members.add(`${ME.userId}|${ME.orgId}`);
  allowMcp(s.consent, ME.userId, ME.orgId, "client_test", "T3");
});
after(() => s.close());
const token = () => sign(s.resource, { user: ME.userId, org: ME.orgId });

test("a valid OAuth connection with no browser tab: nexus_status says no_active_session (a BROWSER-tab fact), yet user_source_list works", async () => {
  const st = await tool(s.resource, token(), "nexus_status");
  assert.equal(st.error, undefined);
  assert.equal(st.value.connected, false);
  assert.equal(st.value.code, "no_active_session");
  assert.equal((await tool(s.resource, token(), "user_source_list")).error, undefined, "the same token and grant are accepted");
});

test("destination_list shows only the caller's own destinations: another customer's exist in the store but are never listed", async () => {
  assert.equal(s.store.destinations().length, 1, "one destination exists, owned by someone else");
  const r = await tool(s.resource, token(), "destination_list");
  assert.equal(r.error, undefined);
  assert.deepEqual(r.value, []);
});

test("KNOWN GAP: the MCP surface offers no tool that names the authenticated workspace (whoami is not exposed), so status alone cannot prove which workspace Claude is in", async () => {
  const list = await rpc(s.resource, token(), "tools/list");
  const names = (list.body.result?.tools ?? []).map((t) => t.name);
  assert.ok(names.includes("nexus_status") && names.includes("user_source_list"));
  assert.equal(names.includes("whoami"), false);
});
