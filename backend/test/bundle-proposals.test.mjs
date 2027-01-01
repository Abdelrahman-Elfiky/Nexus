// Bundle proposals: ONE dashboard proposal that carries the CSV files it is built on. The assistant may only PROPOSE (needs T1 and, for the files, T3);
// the signed-in person approves once on the phone; approval creates every source and the dashboard together or nothing at all.
// Offline: synthetic tokens, a temporary store, synthetic CSV text.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { A, B, tenants } from "./tenants.mjs";
import { allowMcp, enableOrg, sign, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { BUNDLE, bundleHash } from "../src/store.mjs";
import { ingestCsv } from "../src/csv-ingest.mjs";

const MOBILE = "oauth_client_nexus_mobile", CLAUDE = "client_bundle_test";
const SALES = "region,units\nNorth,10\nSouth,4\nEAST_PRIVATE,7\n";
const PRICES = "sku,price\nA1,2.5\nB2,4\n";
let s, aud;
const phone = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: MOBILE } });
const claude = (t) => s.oauth(t, { claims: { client_id: CLAUDE } });
const call = async (token, method, path, body, features = true) => {
  const res = await fetch(new URL(path, s.resource), { method, headers: { connection: "close", ...(features === false ? {} : { "x-nexus-features": "bundle-review" }), authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};
const P = "/api/mobile/v1/proposals";
const dash = (salesRef = "file-sales", priceRef = "file-prices", title = "Bundle test") => ({
  nds: 2, id: "bundle-test", revision: 1, title,
  data: {
    totals: { source: salesRef, dataset: "data", select: ["region", "units"], aggregates: [{ field: "units", fn: "sum", as: "units_total" }] },
    byRegion: { source: salesRef, dataset: "data", select: ["region", "units"], groupBy: ["region"], aggregates: [{ field: "units", fn: "sum", as: "units_total" }] },
    prices: { source: priceRef, dataset: "data", select: ["sku", "price"], aggregates: [{ field: "price", fn: "avg", as: "avg_price" }] },
  },
  widgets: [
    { id: "m1", type: "metric", title: "Units", data: "totals", value: { field: "units_total", aggregate: "sum" }, format: "integer" },
    { id: "c1", type: "chart", title: "Units by region", chart: "bar", data: "byRegion", x: "region", y: ["units_total"] },
    { id: "m2", type: "metric", title: "Average price", data: "prices", value: { field: "avg_price", aggregate: "sum" }, format: "number" },
  ],
  layout: { wide: [["m1", "m2"], ["c1"]], compact: [["m1"], ["m2"], ["c1"]] },
});
let n = 0; // each approval creates sources, and an existing name is (correctly) refused, so each proposal uses fresh names
const files = (fresh = false) => { if (fresh) n++; return [{ ref: "file-sales", name: n ? `Sales laptop ${n}` : "Sales laptop", csv: SALES }, { ref: "file-prices", name: n ? `Prices laptop ${n}` : "Prices laptop", csv: PRICES }]; };
const propose = (t, definition, f) => tool(s.resource, claude(t), "propose_dashboard", { definition, ...(f === undefined ? {} : { files: f }) });
const actorA = () => ({ userId: A.user, orgId: A.org, viaSession: true });
const grant = (tier) => { const who = { userId: A.user, orgId: A.org, clientId: CLAUDE, membershipId: `orgmem_${A.user}_${A.org}` }; assert.equal(s.consent.grant(who, { kind: "mcp", clientId: CLAUDE, tier, revision: s.consent.describe(who, "mcp", CLAUDE).revision }).ok, true, tier); };
const tableFiles = () => readdirSync(join(s.dir ?? s.store.path.replace(/[\\/][^\\/]*$/, ""), "sources")).filter((n) => n.endsWith(".json"));
before(async () => { s = await tenants(19241, { mobileClientIds: [MOBILE] }); aud = mobileAudience(s.resource); enableOrg(s.consent, A.org); enableOrg(s.consent, B.org); });
after(() => s.close());

test("consent: a plain proposal needs T1; a bundle also needs T3 (sending data files); nothing is granted automatically", async () => {
  allowMcp(s.consent, A.user, A.org, CLAUDE, "T1");
  const plain = await propose(A, dash("u_0000000000000000", "u_1111111111111111"));
  assert.equal(plain.error, undefined, "T1 is enough for a proposal without files (existing behavior)");
  const denied = await propose(A, dash(), files());
  assert.equal(denied.error?.includes("consent_required"), true, "T1 does not cover sending data");
  assert.equal(s.store.read().proposals ? Object.values(s.store.read().proposals).filter((p) => p.files).length : 0, 0, "nothing stored without T3");
  allowMcp(s.consent, A.user, A.org, CLAUDE, "T2");
  assert.equal((await propose(A, dash(), files())).error?.includes("consent_required"), true, "T2 does not cover it either");
  grant("T3");
});

test("a bundle is one pending proposal: no source exists, and the phone sees the dashboard with every file, counts and previews", async () => {
  const before = Object.keys(s.store.read().userSources ?? {}).length;
  const r = await propose(A, dash(), files());
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.value.status, "pending_approval"); assert.match(r.value.proposalId, /^p_[a-z0-9]{24}$/);
  assert.equal(JSON.stringify(r.value).includes("EAST_PRIVATE"), false);
  assert.equal(Object.keys(s.store.read().userSources ?? {}).length, before, "pending data is not a source");
  assert.equal((await tool(s.resource, claude(A), "user_source_list")).value.some((x) => x.name === "Sales laptop"), false);
  const list = (await call(phone(A), "GET", P)).json;
  const row = list.find((x) => x.id === r.value.proposalId);
  assert.equal(row.files, 2); assert.equal(row.status, "pending");
  assert.equal(JSON.stringify(list).includes("EAST_PRIVATE"), false, "the list carries no rows");
  const one = (await call(phone(A), "GET", `${P}/${row.id}`)).json;
  assert.equal(one.problem, undefined, "the dashboard fits the files it came with");
  assert.deepEqual(one.files.map((f) => [f.ref, f.name, f.rowCount, f.columnCount]), [["file-sales", "Sales laptop", 3, 2], ["file-prices", "Prices laptop", 2, 2]]);
  assert.equal(one.files[0].preview.length, 3); assert.ok(JSON.stringify(one).includes("EAST_PRIVATE"), "the owner reviews the real rows");
  assert.equal(JSON.stringify(one).includes("\"csv\""), false, "the raw text is never sent as such");
  // The pending dashboard can already be rendered with its own data on the phone, and it is real.
  const data = (await call(phone(A), "GET", `${P}/${row.id}/data`)).json;
  assert.equal(JSON.stringify(data).includes("21"), true, "10 + 4 + 7 = 21 units");
  // Other people and the assistant see and do nothing.
  assert.deepEqual((await call(phone(B), "GET", P)).json.filter((x) => x.id === row.id), []);
  assert.equal((await call(phone(B), "GET", `${P}/${row.id}`)).status, 404);
  assert.equal((await call(phone(B), "POST", `${P}/${row.id}/approve`, { sha256: row.sha256 })).status, 404);
  for (const [m, path, b] of [["GET", P], ["GET", `${P}/${row.id}`], ["POST", `${P}/${row.id}/approve`, { sha256: row.sha256 }], ["POST", `${P}/${row.id}/reject`, {}]]) {
    const x = await call(claude(A), m, path, b); assert.ok([401, 403, 404].includes(x.status), `${m} ${path}: an assistant token is refused (${x.status})`);
  }
  assert.equal((await tool(s.resource, claude(A), "approve_proposal", { id: row.id })).error !== undefined, true, "no tool can approve");
});

test("validation: bad labels, unused or unknown files, bad CSV, duplicate or existing names and limits are refused explicitly, and nothing is cut", async () => {
  const before = JSON.stringify(s.store.read().proposals);
  const refused = async (definition, f, what) => { const r = await propose(A, definition, f); assert.ok(r.error, `${what} must be refused`); return r.error; };
  assert.match(await refused(dash("file-nope"), files(), "unknown file"), /not sent|invalid_dashboard/);
  assert.match(await refused(dash("file-sales", "file-sales"), files(), "unused file"), /invalid_files|not used/);
  await refused(dash(), [{ ref: "Sales", name: "x", csv: SALES }, files()[1]], "bad label");
  await refused(dash(), [files()[0], { ...files()[1], ref: "file-sales" }], "duplicate label");
  await refused(dash(), [{ ...files()[0], csv: "region,units\nNorth,10\nSouth\n" }, files()[1]], "ragged CSV");
  await refused(dash(), [{ ...files()[0], csv: "region,units\n" }, files()[1]], "no rows");
  await refused(dash(), [{ ...files()[0], name: files()[1].name }, files()[1]], "same name twice");
  await refused(dash(), [{ ...files()[0], csv: "a".repeat(90001) }, files()[1]], "one file over the cap");
  await refused(dash(), [{ ...files()[0], extra: 1 }, files()[1]], "unknown key");
  await refused(dash(), [...files(), ...files(), ...files()], "too many files");
  await refused(dash(), [], "empty list");
  const bindingBad = dash(); bindingBad.data.totals.select = ["region", "nope"]; bindingBad.data.totals.aggregates = [{ field: "nope", fn: "sum", as: "t" }];
  await refused(bindingBad, files(), "a column the file does not have");
  // Existing sources are never reused or replaced: a name that already exists is refused.
  const made = s.store.sources.create(actorA(), "Taken name", ingestCsv(Buffer.from("region,units\nOther,1\n")).value);
  assert.equal(made.ok, true);
  assert.match(await refused(dash(), [{ ...files()[0], name: "taken NAME" }, files()[1]], "existing name"), /duplicate_name|already have/);
  assert.equal(JSON.stringify(s.store.read().proposals), before, "no refused proposal left anything behind");
  // The total size limit is checked by the store itself (each file is already capped, so it takes several): explicit, never truncated.
  const big = "region,units\n" + "North,10\n".repeat(8800); // about 80 KB each
  const four = ["a", "b", "c", "d"].map((k) => ({ ref: `file-${k}`, name: `Big ${k}`, csv: big }));
  const def = dash("file-a", "file-b"); def.data.extraC = { source: "file-c", dataset: "data", select: ["region"], limit: 1 }; def.data.extraD = { source: "file-d", dataset: "data", select: ["region"], limit: 1 };
  def.widgets.push({ id: "l1", type: "list", data: "extraC", primary: "region" }, { id: "l2", type: "list", data: "extraD", primary: "region" }); def.layout.wide.push(["l1", "l2"]); def.layout.compact.push(["l1"], ["l2"]);
  const r = s.store.proposeBundle(actorA(), CLAUDE, def, four);
  assert.equal(r.ok, false); assert.equal(r.reason, "too_large"); assert.match(r.message, /Nothing was cut/);
  assert.ok(BUNDLE.maxTotalBytes < 4 * big.length);
});

test("fingerprint: approval needs the exact fingerprint of dashboard + files; any change to either is caught", async () => {
  const r = await propose(A, dash(undefined, undefined, "Fingerprint test"), files());
  const id = r.value.proposalId;
  const row = (await call(phone(A), "GET", P)).json.find((x) => x.id === id);
  assert.equal(row.sha256, bundleHash(s.store.proposal(id).definition, s.store.proposal(id).files));
  assert.equal((await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: "0".repeat(64) })).status, 409);
  assert.equal((await call(phone(A), "POST", `${P}/${id}/approve`, {})).status, 400);
  assert.equal((await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: row.sha256, files: [] })).status, 400, "the phone sends nothing but the fingerprint");
  // Tampering with the stored file text behind the app's back: the stored hash no longer matches what is there.
  // Behind the app's back, on whichever engine holds the store: the JSON file is edited directly, SQLite through a second connection.
  const tamper = async (fn) => { if (s.store.db) { const { Store } = await import("../src/store.mjs"); const other = new Store(s.store.path, { backend: "sqlite" }); other.change((d) => fn(d)); other.close(); return; } const raw = JSON.parse((await import("node:fs")).readFileSync(s.store.path, "utf8")); fn(raw); writeFileSync(s.store.path, JSON.stringify(raw)); };
  await tamper((d) => { d.proposals[id].files[0].csv = SALES.replace("North,10", "North,99"); });
  const bad = await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: row.sha256 });
  assert.equal(bad.status, 422, "a changed file is refused"); assert.equal(bad.json.error, "invalid_csv");
  assert.equal(Object.values(s.store.read().userSources ?? {}).some((m) => m.name === "Sales laptop"), false, "and nothing was created");
  // Tampering with the dashboard instead:
  await tamper((d) => { d.proposals[id].files[0].csv = SALES; d.proposals[id].definition.title = "Changed"; });
  assert.equal((await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: row.sha256 })).status, 409);
  assert.equal((await call(phone(A), "POST", `${P}/${id}/reject`, {})).status, 200);
});

test("ONE approval creates every source and the dashboard together; the files' text is dropped; the dashboard shows real data", async () => {
  const sourcesBefore = Object.keys(s.store.read().userSources ?? {}), dashesBefore = Object.keys(s.store.read().dashboards);
  const r = await propose(A, dash(undefined, undefined, "Approved bundle"), files(true));
  const id = r.value.proposalId;
  const row = (await call(phone(A), "GET", P)).json.find((x) => x.id === id);
  const ok = await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: row.sha256 });
  assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.status, "approved"); assert.equal(ok.json.sourceIds.length, 2);
  const state = s.store.read();
  assert.equal(Object.keys(state.userSources).length, sourcesBefore.length + 2);
  assert.equal(Object.keys(state.dashboards).length, dashesBefore.length + 1);
  const dash1 = state.dashboards[ok.json.dashboardId];
  assert.equal(dash1.ownerId, A.user); assert.equal(dash1.orgId, A.org);
  assert.deepEqual(Object.values(dash1.definition.data).map((b) => b.source).sort(), [ok.json.sourceIds[0], ok.json.sourceIds[0], ok.json.sourceIds[1]].sort(), "labels were replaced by the new source ids");
  const names = ok.json.sourceIds.map((sid) => state.userSources[sid].name).sort();
  assert.deepEqual(names, [`Prices laptop ${n}`, `Sales laptop ${n}`]);
  assert.equal(JSON.stringify(state.proposals[id]).includes("EAST_PRIVATE"), false, "the pending copy of the rows is gone");
  assert.equal((await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: row.sha256 })).status, 409, "decided once");
  const data = (await call(phone(A), "GET", `/api/mobile/v1/dashboards/${ok.json.dashboardId}/data`)).json;
  assert.equal(JSON.stringify(data).includes("21"), true, "real data from the new sources");
  assert.equal((await call(phone(B), "GET", `/api/mobile/v1/dashboards/${ok.json.dashboardId}/data`)).status, 404, "another person cannot see it");
  const listed = (await tool(s.resource, claude(A), "user_source_list")).value;
  assert.equal(listed.some((x) => x.name === `Sales laptop ${n}`), true, "now the assistant can see its name and columns");
  assert.equal(JSON.stringify(listed).includes("EAST_PRIVATE"), false);
});

test("rollback: if anything fails, neither a source, a table file nor a dashboard exists, and the proposal stays pending", async () => {
  const r = await propose(A, dash(undefined, undefined, "Rollback test"), files(true));
  const id = r.value.proposalId;
  const row = (await call(phone(A), "GET", P)).json.find((x) => x.id === id);
  const snap = () => ({ sources: Object.keys(s.store.read().userSources ?? {}).sort(), dashboards: Object.keys(s.store.read().dashboards).sort(), tables: tableFiles().sort() });
  const before = snap();
  // (1) A name taken in the meantime (a rule checked at approval, not only at proposal time).
  assert.equal(s.store.sources.create(actorA(), `Prices laptop ${n}`, ingestCsv(Buffer.from("sku,price\nZ9,1\n")).value).ok, true);
  const mid = snap();
  const dup = await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: row.sha256 });
  assert.equal(dup.status, 409); assert.equal(dup.json.error, "duplicate_name");
  assert.deepEqual(snap(), mid, "nothing from the bundle was created");
  assert.equal(s.store.proposal(id).status, "pending"); assert.equal(typeof s.store.proposal(id).files[0].csv, "string", "still reviewable");
  // (2) A write that fails half way: the table files cannot be written, so the whole approval fails and leaves nothing.
  const r3 = await propose(A, dash(undefined, undefined, "Rollback write test"), files(true));
  const id3 = r3.value.proposalId, sha3 = s.store.proposal(id3).sha256;
  const snap3 = snap();
  const sources = s.store.sources, dir = sources.dir, blocked = join(dir, "..", "blocked");
  writeFileSync(blocked, "not a folder");
  sources.dir = blocked;
  try { assert.throws(() => s.store.approveProposal(actorA(), id3, sha3)); } finally { sources.dir = dir; }
  assert.deepEqual(snap(), snap3, "no partial sources, tables or dashboard after a failed write");
  assert.equal(s.store.proposal(id3).status, "pending");
  assert.equal(typeof s.store.proposal(id3).files[0].csv, "string", "still reviewable");
  assert.equal((await call(phone(A), "POST", `${P}/${id3}/reject`, {})).status, 200);
  void before;
  assert.equal((await call(phone(A), "POST", `${P}/${id}/reject`, {})).status, 200);
  assert.equal(s.store.proposal(id).files.every((f) => f.csv === undefined), true, "rejecting drops the text");
});

test("rejection and expiry discard the files and create nothing; a limit stops a bundle explicitly", async () => {
  const r1 = await propose(A, dash(undefined, undefined, "Reject test"), files(true));
  const sources = Object.keys(s.store.read().userSources ?? {}).length;
  assert.equal((await call(phone(A), "POST", `${P}/${r1.value.proposalId}/reject`, {})).status, 200);
  assert.equal(JSON.stringify(s.store.read().proposals[r1.value.proposalId]).includes("EAST_PRIVATE"), false);
  assert.equal(Object.keys(s.store.read().userSources ?? {}).length, sources);
  const r2 = await propose(A, dash(undefined, undefined, "Expiry test"), files(true));
  const later = Date.now() + 25 * 3600 * 1000;
  const late = s.store.approveProposal(actorA(), r2.value.proposalId, s.store.proposal(r2.value.proposalId).sha256, later);
  assert.equal(late.ok, false); assert.equal(late.reason, "expired");
  assert.equal(Object.keys(s.store.read().userSources ?? {}).length, sources);
  // The text of an expired bundle is removed the next time anyone proposes.
  s.store.propose(actorA(), CLAUDE, dash("u_0000000000000000", "u_1111111111111111", "Sweep"), later);
  assert.equal(JSON.stringify(s.store.read().proposals[r2.value.proposalId]).includes("EAST_PRIVATE"), false);
  // Source limits: a bundle that would exceed the person's 10 sources is refused up front.
  const have = Object.values(s.store.read().userSources).filter((m) => m.ownerId === A.user).length;
  for (let i = have; i < 9; i++) assert.equal(s.store.sources.create(actorA(), `Filler ${i}`, ingestCsv(Buffer.from(PRICES)).value).ok, true);
  const over = await propose(A, dash(undefined, undefined, "Too many sources"), [{ ...files()[0], name: "Over one" }, { ...files()[1], name: "Over two" }]);
  assert.match(over.error ?? "", /at most 10|limit/);
  for (const [sid, m] of Object.entries(s.store.read().userSources)) if (m.name.startsWith("Filler ")) assert.equal(s.store.sources.remove(actorA(), sid).ok, true); // leave room for the next test
});

test("backward compatibility: a proposal without files behaves exactly as before, and existing pending proposals are untouched", async () => {
  const state = s.store.read();
  const old = Object.entries(state.proposals).find(([, p]) => !p.files && p.status === "pending");
  assert.ok(old, "the plain proposal from the first test is still pending and untouched");
  assert.equal(old[1].files, undefined);
  assert.equal(old[1].sha256.length, 64);
  const row = (await call(phone(A), "GET", P)).json.find((x) => x.id === old[0]);
  assert.equal(row.files, undefined, "no files field for an ordinary proposal");
  assert.equal((await call(phone(A), "GET", `${P}/${old[0]}`)).json.files, undefined);
  assert.equal(existsSync(s.store.path), true);
});

test("an app that does not say it shows the files is never offered a bundle and cannot approve one; rejecting stays possible", async () => {
  const r = await propose(A, dash(undefined, undefined, "Old app test"), files(true));
  const id = r.value.proposalId, sha = s.store.proposal(id).sha256;
  assert.equal((await call(phone(A), "GET", P, undefined, false)).json.some((x) => x.id === id), false, "not in the list");
  assert.equal((await call(phone(A), "GET", P)).json.some((x) => x.id === id), true, "in the list for an app that shows files");
  for (const path of [`${P}/${id}`, `${P}/${id}/data`]) { const x = await call(phone(A), "GET", path, undefined, false); assert.equal(x.status, 426); assert.equal(x.json.error, "upgrade_required"); }
  const blind = await call(phone(A), "POST", `${P}/${id}/approve`, { sha256: sha }, false);
  assert.equal(blind.status, 426);
  assert.equal(s.store.proposal(id).status, "pending"); assert.equal(Object.values(s.store.read().userSources ?? {}).some((m) => m.name === `Sales laptop ${n}`), false, "nothing was created");
  assert.equal((await call(phone(A), "POST", `${P}/${id}/reject`, {}, false)).status, 200);
});
