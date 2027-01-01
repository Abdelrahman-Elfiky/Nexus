// Retention: CSV text a proposal carries is deleted as soon as the proposal can no longer be approved, even if nobody proposes anything afterwards,
// and a long-expired proposal record is removed. Offline: temporary store, synthetic CSV.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { A, B, tenants } from "./tenants.mjs";
import { PROPOSALS } from "../src/store.mjs";

const MARK_S = "ZZ_SOURCE_PENDING_CELL_5531", MARK_B = "ZZ_BUNDLE_PENDING_CELL_8820";
let s;
const actor = (t) => ({ userId: t.user, orgId: t.org, viaSession: true });
const onDisk = () => readFileSync(s.store.path, "utf8");
const bundleDef = (ref) => ({ nds: 2, id: "x", revision: 1, title: "Retention", data: { t: { source: ref, dataset: "data", select: ["k", "v"], aggregates: [{ field: "v", fn: "sum", as: "n" }] } },
  widgets: [{ id: "m", type: "metric", title: "N", data: "t", value: { field: "n", aggregate: "sum" } }], layout: { wide: [["m"]], compact: [["m"]] } });
before(async () => { s = await tenants(19281, {}); });
after(() => s.close());

test("expired pending proposals lose their CSV text on sweep, and nothing else of anyone's is touched", () => {
  const t0 = Date.now();
  const ps = s.store.proposeSource(actor(A), "c", "Retention src", `k,v\n${MARK_S},1\n`, t0);
  const pb = s.store.proposeBundle(actor(B), "c", bundleDef("file-r"), [{ ref: "file-r", name: "Retention bundle", csv: `k,v\n${MARK_B},2\n` }], t0);
  assert.equal(ps.ok && pb.ok, true, JSON.stringify([ps, pb]));
  const live = s.store.proposeSource(actor(A), "c", "Still live", "k,v\nLIVE_ROW_1,1\n", t0 + PROPOSALS.ttlMs - 1000);
  assert.equal(live.ok, true);
  s.store.sweepProposals(t0 + PROPOSALS.ttlMs - 500);
  assert.ok(onDisk().includes(MARK_S) && onDisk().includes(MARK_B), "nothing is swept before it expires");
  s.store.sweepProposals(t0 + PROPOSALS.ttlMs + 1);
  assert.equal(onDisk().includes(MARK_S), false, "expired source proposal text is gone from the store file");
  assert.equal(onDisk().includes(MARK_B), false, "expired bundle text is gone from the store file");
  assert.ok(onDisk().includes("LIVE_ROW_1"), "a proposal that has not expired keeps its file");
  assert.equal(s.store.approveSourceProposal(actor(A), ps.value.proposalId, s.store.sourceProposal(ps.value.proposalId).sha256, t0 + PROPOSALS.ttlMs + 1).reason, "expired");
  const sp = s.store.sourceProposal(ps.value.proposalId);
  assert.equal(s.store.approveSourceProposal(actor(A), ps.value.proposalId, sp.sha256, t0 + 1000).reason, "expired", "a pending record whose text is gone is never approved from nothing");
});

test("a long-expired record is removed entirely", () => {
  const t0 = Date.now() + 10 * PROPOSALS.ttlMs;
  const p = s.store.proposeSource(actor(A), "c", "Old record", "k,v\nOLD_ROW_9,1\n", t0);
  s.store.sweepProposals(t0 + PROPOSALS.ttlMs + PROPOSALS.keepDecidedMs + 1);
  assert.ok(!s.store.sourceProposal(p.value.proposalId));
});
