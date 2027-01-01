// The Newsletter Growth & Campaign Performance bundle: the corrected definition is accepted with its three CSV files, runs against them, and the
// definition shapes that were refused (and refused with only "invalid_dashboard") now say which rule and which field. Synthetic rows with the
// real files' column names; the user's data is never read here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { A, tenants } from "./tenants.mjs";
import { enableOrg } from "./helpers.mjs";
import { checkDashboard, describeRefusal } from "../src/dashboards.mjs";
import { runDashboard } from "../src/data.mjs";

const definition = JSON.parse(readFileSync(new URL("../integration/newsletter-dashboard.definition.json", import.meta.url), "utf8"));
const csv = (head, rows) => `${head}\n${rows.map((r) => r.join(",")).join("\n")}\n`;
const DAILY = csv("date,brand,source,new_subscribers", [["2026-12-01", "Brand A", "Source 1", 10], ["2026-12-01", "Brand B", "Source 2", 5], ["2026-12-02", "Brand A", "Source 2", 7]]);
const WEEKLY = csv("week_start,brand,subscribed,total_base,unsubscribed_total", [["2026-11-30", "Brand A", 100, 1000, 20], ["2026-11-30", "Brand B", 50, 500, 10], ["2026-12-07", "Brand A", 120, 1100, 25]]);
const MAIL = csv("date,brand,mailing_id,campaign,recipients,openers,clickers,unsubscribes,complaints", [["2026-12-01", "Brand A", "M1", "Campaign A", 1000, 300, 30, 2, 0], ["2026-12-02", "Brand B", "M2", "Campaign B", 500, 100, 5, 1, 1]]);
const files = () => [{ ref: "file-daily", name: "daily_new_subscribers_by_source", csv: DAILY }, { ref: "file-weekly", name: "weekly_subscriber_totals", csv: WEEKLY }, { ref: "file-mailings", name: "mailings", csv: MAIL }];
const actor = () => ({ userId: A.user, orgId: A.org, viaSession: true });
let s;
before(async () => { s = await tenants(19251, {}); enableOrg(s.consent, A.org); });
after(() => s.close());

test("the corrected definition is a valid dashboard, within the size limits, and uses all three files", () => {
  const c = checkDashboard({ ...definition, id: "d_x", revision: 1 });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.ok(JSON.stringify(definition).length < 64 * 1024);
  assert.deepEqual([...new Set(Object.values(definition.data).map((b) => b.source))].sort(), ["file-daily", "file-mailings", "file-weekly"]);
  assert.deepEqual(definition.controls.map((c) => c.type).sort(), ["dateRange", "select"], "date filter and brand filter");
});

test("it is accepted as a bundle with the three files and its numbers come from them, filtered by brand and period", () => {
  const r = s.store.proposeBundle(actor(), "client_nl", definition, files());
  assert.equal(r.ok, true, JSON.stringify(r));
  const doc = s.store.proposal(r.value.proposalId);
  const src = s.store.bundleSources(actor(), doc);
  const all = runDashboard(A.org, doc.definition, {}, Date.parse("2026-12-10"), src);
  for (const [name, b] of Object.entries(all.data)) assert.equal(b.error, undefined, `${name}: ${JSON.stringify(b)}`);
  assert.equal(all.data.kpiGrowth.rows[0].new_total, 22);
  assert.equal(all.data.kpiMail.rows[0].sent_total, 1500);
  assert.equal(all.data.kpiBase.rows.at(-1).base_total, 1100, "latest week's base");
  assert.deepEqual(all.data.byBrand.rows.map((x) => [x.brand, x.new_total]), [["Brand A", 17], ["Brand B", 5]]);
  assert.equal(all.data.byCampaign.rows.length, 2);
  const a = runDashboard(A.org, doc.definition, { brand: "Brand A" }, Date.parse("2026-12-10"), src);
  assert.equal(a.data.kpiGrowth.rows[0].new_total, 17, "brand filter");
  assert.equal(a.data.recentMail.rows.length, 1);
  const week = runDashboard(A.org, doc.definition, { period: "7d" }, Date.parse("2026-12-05"), src);
  assert.equal(week.data.kpiGrowth.rows[0].new_total, 22, "date filter keeps the last 7 days");
  const none = runDashboard(A.org, doc.definition, { period: "24h" }, Date.parse("2026-12-10"), src);
  assert.ok(!(none.data.kpiGrowth.rows[0]?.new_total > 0), "an older period excludes the rows");
});

const refusal = (mutate) => {
  const d = structuredClone(definition); mutate(d);
  const c = checkDashboard({ ...d, id: "d_x", revision: 1 });
  assert.equal(c.ok, false, "must be refused");
  return describeRefusal(c, d);
};

test("each refused shape is explained with the rule and the field, and is still refused", () => {
  let x = refusal((d) => { d.data.kpiGrowth.select = ["date", "new_subscribers"]; });
  assert.equal(x.reason, "invalid_dashboard"); assert.equal(x.path, "$.data.kpiGrowth"); assert.match(x.message, /"brand".*not in its select list/);
  x = refusal((d) => { d.data.bySource.select = ["source", "brand", "date"]; });
  assert.match(x.message, /"new_subscribers".*select/, "an aggregate field must also be selected");
  x = refusal((d) => { d.widgets.find((w) => w.id === "sources").y = ["new_subscribers"]; });
  assert.equal(x.path, "$.widgets.sources"); assert.match(x.message, /"new_subscribers".*does not output.*"source", "new_total"/);
  x = refusal((d) => { d.data.bySource.sort = [{ field: "new_subscribers", dir: "desc" }]; });
  assert.equal(x.path, "$.data.bySource.sort"); assert.match(x.message, /OUTPUT names/);
  x = refusal((d) => { d.data.bySource.aggregates[0].as = "source"; });
  assert.match(x.message, /repeated output names "source"/);
  x = refusal((d) => { d.layout.wide[0].pop(); });
  assert.equal(x.path, "$.layout.wide"); assert.match(x.message, /Missing: "brand-pick"/);
  x = refusal((d) => { d.data.kpiGrowth.filter[0].control = "period"; });
  assert.equal(x.path, "$.data.kpiGrowth.filter"); assert.match(x.message, /select or toggle/);
  x = refusal((d) => { d.data.kpiGrowth.range.control = "brand"; });
  assert.equal(x.path, "$.data.kpiGrowth.range"); assert.match(x.message, /dateRange control/);
  x = refusal((d) => { d.widgets.find((w) => w.id === "k-new").type = "kpi"; });
  assert.match(x.message, /unknown type "kpi"\. Supported types:.*"metric"/);
  x = refusal((d) => { d.widgets.find((w) => w.id === "daily").yy = 1; });
  assert.match(x.message, /Widget "daily" \(chart\) breaks the schema at \$\.widgets\[\d+\]/);
  x = refusal((d) => { d.data.aVeryLongBindingNameThatExceedsThirtyTwoCharacters = d.data.kpiGrowth; });
  assert.equal(x.reason, "invalid_dashboard"); assert.match(x.message, /schema/);
  x = refusal((d) => { d.widgets.find((w) => w.id === "k-new").data = "missing"; });
  assert.match(x.message, /"missing", which is not defined/);
});

test("the store refuses with the explanation, never the bare code, and creates nothing", () => {
  const d = structuredClone(definition); d.data.kpiGrowth.select = ["date", "new_subscribers"];
  const before = JSON.stringify(s.store.read().proposals ?? {});
  const r = s.store.proposeBundle(actor(), "client_nl", d, files());
  assert.equal(r.ok, false); assert.equal(r.reason, "invalid_dashboard"); assert.equal(r.path, "$.data.kpiGrowth"); assert.ok(r.message.length > 20);
  const p = s.store.propose(actor(), "client_nl", d);
  assert.equal(p.reason, "invalid_dashboard"); assert.match(p.message, /select list/);
  assert.equal(JSON.stringify(s.store.read().proposals ?? {}), before);
});

// The user's original files, when present on this machine (read only; a copy in a temporary store, never the real store).
import { existsSync } from "node:fs";
import { ingestCsv } from "../src/csv-ingest.mjs";
import { BUNDLE } from "../src/store.mjs";
// Set NEXUS_NEWSLETTER_CSV_DIR to a folder holding the three original CSV files to run this check; without it the test is skipped. No customer data is in the repository.
const DIR = process.env.NEXUS_NEWSLETTER_CSV_DIR ?? "";
const ORIGINALS = [["file-daily", "daily_new_subscribers_by_source"], ["file-weekly", "weekly_subscriber_totals"], ["file-mailings", "mailings"]];
test("the three ORIGINAL files fit the bundle limits, keep their exact names, and an identical existing source of the same name is reused", { skip: !ORIGINALS.every(([, n]) => existsSync(`${DIR}/${n}.csv`)) }, () => {
  const texts = ORIGINALS.map(([ref, name]) => ({ ref, name, csv: readFileSync(`${DIR}/${name}.csv`, "utf8") }));
  const shape = texts.map((f) => { const r = ingestCsv(Buffer.from(f.csv, "utf8")); assert.equal(r.ok, true, f.name); return [f.name, r.value.rows.length, r.value.fields.length]; });
  assert.deepEqual(shape, [["daily_new_subscribers_by_source", 1137, 4], ["weekly_subscriber_totals", 20, 5], ["mailings", 594, 9]]);
  assert.ok(texts.every((f) => f.csv.length <= BUNDLE.maxFileChars), "each file within the per-file limit, nothing cut");
  assert.ok(texts.reduce((n, f) => n + Buffer.byteLength(f.csv), 0) <= BUNDLE.maxTotalBytes, "within the total limit");
  // Fresh account: all three become sources on approval, under their exact names.
  const fresh = { userId: "user_orig_fresh", orgId: "org_orig_fresh", viaSession: true };
  const p1 = s.store.proposeBundle(fresh, "client_nl", definition, texts);
  assert.equal(p1.ok, true, JSON.stringify(p1));
  const a1 = s.store.approveProposal(fresh, p1.value.proposalId, s.store.proposal(p1.value.proposalId).sha256);
  assert.equal(a1.ok, true, JSON.stringify(a1));
  assert.deepEqual(s.store.sources.list(fresh).map((x) => x.name).sort(), ["daily_new_subscribers_by_source", "mailings", "weekly_subscriber_totals"]);
  // The same bundle again (the real account's situation): every name exists with identical tables, so all three are reused and nothing new becomes a source.
  const p2 = s.store.proposeBundle(fresh, "client_nl", definition, texts);
  assert.equal(p2.ok, true, JSON.stringify(p2)); assert.match(p2.value.message, /reused, not copied\): file-daily, file-weekly, file-mailings/);
  const a2 = s.store.approveProposal(fresh, p2.value.proposalId, s.store.proposal(p2.value.proposalId).sha256);
  assert.equal(a2.ok, true, JSON.stringify(a2)); assert.deepEqual(a2.value.sourceIds, a1.value.sourceIds);
  assert.equal(s.store.sources.list(fresh).length, 3);
});
