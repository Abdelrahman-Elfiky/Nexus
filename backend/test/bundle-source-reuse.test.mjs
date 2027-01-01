// Source-name collisions in a bundle. A name that already exists is NEVER overwritten or renamed. It is reused only when the stored table, read back
// from disk, is exactly the table in the attached file; any difference at all is refused. Reuse never crosses people or organizations.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { A, B, tenants } from "./tenants.mjs";
import { enableOrg, sign } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { ingestCsv } from "../src/csv-ingest.mjs";
import { SOURCE_LIMITS } from "../src/user-sources.mjs";

const MOBILE = "oauth_client_nexus_mobile";
const SALES = "region,units\nNorth,10\nSouth,4\n", PRICES = "sku,price\nA1,2.5\nB2,4\n";
let s, aud;
const actor = (t = A) => ({ userId: t.user, orgId: t.org, viaSession: true });
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const call = async (token, method, path, body) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", "x-nexus-features": "bundle-review", authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json };
};
const dash = (a, b) => ({ nds: 2, id: "x", revision: 1, title: "Reuse test",
  data: { t: { source: a, dataset: "data", select: ["region", "units"], aggregates: [{ field: "units", fn: "sum", as: "u" }] }, p: { source: b, dataset: "data", select: ["sku", "price"], aggregates: [{ field: "price", fn: "avg", as: "ap" }] } },
  widgets: [{ id: "m1", type: "metric", title: "Units", data: "t", value: { field: "u", aggregate: "sum" } }, { id: "m2", type: "metric", title: "Price", data: "p", value: { field: "ap", aggregate: "sum" } }],
  layout: { wide: [["m1", "m2"]], compact: [["m1"], ["m2"]] } });
const files = (sales, prices, nameS = "Reuse sales", nameP = "Reuse prices") => [{ ref: "file-a", name: nameS, csv: sales }, { ref: "file-b", name: nameP, csv: prices }];
const tableOf = (id) => readFileSync(join(s.store.sources.dir, `${id}.json`), "utf8");
const make = (t, name, csv) => { const r = s.store.sources.create(actor(t), name, ingestCsv(Buffer.from(csv)).value); assert.equal(r.ok, true, JSON.stringify(r)); return r.value.id; };
before(async () => { s = await tenants(19261, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); enableOrg(s.consent, A.org); enableOrg(s.consent, B.org); });
after(() => s.close());

test("an existing source with the exact same name and exactly the same table is reused: not copied, not changed, and the dashboard binds to it", async () => {
  const id = make(A, "Reuse sales", SALES);
  const raw = tableOf(id), meta = JSON.stringify(s.store.read().userSources[id]);
  const r = s.store.proposeBundle(actor(), "client_r", dash("file-a", "file-b"), files(SALES, PRICES));
  assert.equal(r.ok, true, JSON.stringify(r)); assert.match(r.value.message, /reused, not copied\): file-a/);
  const pid = r.value.proposalId, sha = s.store.proposal(pid).sha256;
  const view = (await call(phone(A), "GET", `/api/mobile/v1/proposals/${pid}`)).json;
  assert.deepEqual(view.files.map((f) => [f.ref, f.name, f.existing]), [["file-a", "Reuse sales", true], ["file-b", "Reuse prices", false]]);
  const before = Object.keys(s.store.read().userSources).length;
  const ok = await call(phone(A), "POST", `/api/mobile/v1/proposals/${pid}/approve`, { sha256: sha });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.sourceIds[0], id, "bound to the existing source");
  assert.equal(Object.keys(s.store.read().userSources).length, before + 1, "only the new file became a source");
  assert.equal(tableOf(id), raw, "the existing table file is byte-for-byte unchanged");
  assert.equal(JSON.stringify(s.store.read().userSources[id]), meta, "its metadata is unchanged");
  assert.equal(ok.json.definition.data.t.source, id); assert.notEqual(ok.json.definition.data.p.source, id);
  assert.equal(s.store.sources.list(actor()).filter((x) => x.name.toLowerCase() === "reuse sales").length, 1, "no duplicate name");
});

test("a line-ending difference alone does not matter (same table), but a single changed cell, row, column or type is refused with nothing created", async () => {
  make(A, "Crlf sales", SALES);
  assert.equal(s.store.proposeBundle(actor(), "client_r", dash("file-a", "file-b"), files(SALES.replaceAll("\n", "\r\n"), PRICES, "Crlf sales", "Crlf prices")).ok, true, "same table, different bytes");
  const snap = () => JSON.stringify([s.store.read().userSources, s.store.read().proposals, readdirSync(s.store.sources.dir)]);
  const before = snap();
  make(A, "Diff sales", SALES);
  const after1 = snap();
  const refuse = (csv, why) => { const r = s.store.proposeBundle(actor(), "client_r", dash("file-a", "file-b"), files(csv, PRICES, "Diff sales", "Diff prices")); assert.equal(r.ok, false, why); assert.equal(r.reason, "duplicate_name", why); assert.match(r.message, /different contents/); assert.equal(snap(), after1, `${why}: nothing stored`); };
  refuse("region,units\nNorth,10\nSouth,5\n", "one cell");
  refuse("region,units\nNorth,10\nSouth,4\nEast,1\n", "an extra row");
  refuse("region,units\nNorth,10\n", "a missing row");
  refuse("region,units\nSouth,4\nNorth,10\n", "different order");
  refuse("region,units,extra\nNorth,10,1\nSouth,4,1\n", "an extra column");
  refuse("region,units\nNorth,10\nSouth,four\n", "a different column type");
  assert.ok(before !== after1);
});

test("reuse never crosses people or organizations: another tenant's identical source is neither used nor changed, and the name stays free for the owner", () => {
  const bId = make(B, "Tenant sales", SALES); const bRaw = tableOf(bId);
  const r = s.store.proposeBundle(actor(), "client_r", dash("file-a", "file-b"), files(SALES, PRICES, "Tenant sales", "Tenant prices"));
  assert.equal(r.ok, true); assert.doesNotMatch(r.value.message, /reused/);
  const a = s.store.approveProposal(actor(), r.value.proposalId, s.store.proposal(r.value.proposalId).sha256);
  assert.equal(a.ok, true, JSON.stringify(a)); assert.ok(!a.value.sourceIds.includes(bId));
  assert.equal(tableOf(bId), bRaw);
  assert.equal(s.store.sources.list(actor(B)).length, 1, "the other tenant has exactly its own source");
});

test("only new files count against the limits, so a bundle of reused files fits even at the source limit", () => {
  const owner = { userId: "user_limit", orgId: "org_limit", viaSession: true };
  const ids = [];
  for (let i = 0; i < SOURCE_LIMITS.perOwner; i++) ids.push(s.store.sources.create(owner, `Cap ${i}`, ingestCsv(Buffer.from(SALES)).value).value.id);
  const item = (i) => ({ name: `Cap ${i}`, ingested: ingestCsv(Buffer.from(SALES)).value });
  const room = s.store.sources.canStage(owner, [item(0), item(1), item(2)]);
  assert.equal(room.ok, true); assert.deepEqual(room.reused, [true, true, true]);
  const full = s.store.sources.canStage(owner, [item(0), { name: "A brand new one", ingested: ingestCsv(Buffer.from(SALES)).value }]);
  assert.equal(full.ok, false); assert.equal(full.reason, "limit");
});
