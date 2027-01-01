// Authorizing Claude through OAuth IS the customer's decision to connect it: no second "Allow" in the phone app. Dashboards still need phone approval.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { A, B, COLLEAGUE, tenants } from "./tenants.mjs";
import { memberId, tool } from "./helpers.mjs";

const CLAUDE = "client_connect_test";
let s;
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const who = (t) => ({ userId: t.user, orgId: t.org, clientId: CLAUDE, membershipId: memberId(t.user, t.org) });
const audit = () => readFileSync(join(dirname(s.store.path), "consent-audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
before(async () => {
  s = await tenants(19311);
  s.store.adoptWorkspace(A.user, A.org); // A owns their workspace; COLLEAGUE is only a member of it
  assert.equal(s.consent.switches.setGlobal(true), true);
});
after(() => s.close());

test("a new owner's first OAuth call connects their own workspace, with no step in the phone app", async () => {
  assert.equal(s.consent.switches.on(A.org), false);
  const first = await tool(s.resource, claude(A), "nexus_status");
  assert.equal(first.error, undefined);
  assert.equal(s.consent.switches.on(A.org), true);
  assert.equal(s.consent.describe(who(A), "mcp", CLAUDE).tier, "T3");
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).error, undefined);
  assert.ok(audit().some((e) => e.event === "grant" && e.user === A.user && e.org === A.org), "the connection is audited like any grant");
});

test("it happens for a person's own workspace only: a member of someone else's workspace gets nothing", async () => {
  const r = await tool(s.resource, claude(COLLEAGUE), "nexus_status");
  assert.match(r.error ?? "", /consent_required/);
});

test("a person who already had records (their own earlier choices) is never connected on their behalf", async () => {
  s.store.adoptWorkspace(B.user, B.org);
  s.store.markConnectDecided(B.user); // what migration / any in-app decision records
  assert.match((await tool(s.resource, claude(B), "nexus_status")).error ?? "", /consent_required/);
  assert.equal(s.consent.switches.on(B.org), false);
});

test("migration marks everyone already known as having decided, once", () => {
  assert.equal(s.store.grandfatherConnections(["someone_with_a_grant"]), false, "the migration already ran when the app started");
});
