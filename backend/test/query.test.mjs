// Regression tests for source_query: operators, aggregates, refused input and dashboard operator names.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { table } from "../src/sources.mjs";
import { demoDashboard } from "./demo.mjs";
import { sign, start, directTool } from "./helpers.mjs";

const tool = (...a) => directTool(s, undefined)(...a);

let s, alice;
before(async () => { s = await start(18907); alice = sign(s.resource); });
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

const query = (args) => tool(s.resource, alice, "source_query", args);
const raw = (source) => table("org_a", source, "data").rows;
const ok = async (args) => { const r = await query(args); assert.equal(r.error, undefined, r.error); return r.value; };
const refused = async (args, pattern) => assert.match((await query(args)).error ?? "accepted", pattern, JSON.stringify(args));

// 120 support rows and the tool returns at most 100, so each case is compared through a count.
const OPERATORS = [
  ["eq", "priority", "high", (v) => v === "high"],
  ["neq", "priority", "high", (v) => v !== "high"],
  ["neq", "responseHours", 5, (v) => v !== 5],
  ["lt", "responseHours", 24, (v) => v < 24],
  ["lte", "responseHours", 24, (v) => v <= 24],
  ["gt", "responseHours", 24, (v) => v > 24],
  ["gte", "responseHours", 24, (v) => v >= 24],
  ["in", "priority", ["low", "high"], (v) => v === "low" || v === "high"],
  ["contains", "subject", "port", (v) => v.includes("port")],
];
for (const [op, field, value, keep] of OPERATORS)
  test(`operator ${op} on ${field}`, async () => {
    const want = raw("support").filter((r) => keep(r[field])).length;
    assert.ok(want > 0 && want < 120, "the case must tell rows apart");
    const r = await ok({ sourceId: "support", select: [field, "ticket"], filter: [{ field, op, value }], aggregates: [{ field: "ticket", fn: "count", as: "n" }] });
    assert.equal(r.rows[0].n, want);
  });

const MATH = {
  count: (v) => v.length,
  sum: (v) => v.reduce((a, b) => a + b, 0),
  avg: (v) => MATH.sum(v) / v.length,
  min: (v) => Math.min(...v),
  max: (v) => Math.max(...v),
};
const aggregates = Object.keys(MATH).map((fn) => ({ field: "responseHours", fn, as: fn }));
const computed = (rows) => Object.fromEntries(Object.entries(MATH).map(([fn, f]) => [fn, f(rows.map((r) => r.responseHours))]));

test("ungrouped count, sum, avg, min, max", async () => {
  const r = await ok({ sourceId: "support", select: ["responseHours"], aggregates });
  assert.deepEqual(r.rows, [computed(raw("support"))]);
});
test("grouped count, sum, avg, min, max", async () => {
  const r = await ok({ sourceId: "support", select: ["priority", "responseHours"], groupBy: ["priority"], aggregates });
  assert.equal(r.rows.length, 3);
  for (const { priority, ...values } of r.rows) assert.deepEqual(values, computed(raw("support").filter((x) => x.priority === priority)));
});

test("a field missing from select is named as the reason", async () => {
  const n = [{ field: "ticket", fn: "count", as: "n" }];
  for (const args of [
    { select: ["ticket"], groupBy: ["priority"], aggregates: n },
    { select: ["priority"], groupBy: ["priority"], aggregates: n },
    { select: ["ticket"], filter: [{ field: "priority", op: "eq", value: "high" }] },
  ]) await refused({ sourceId: "support", ...args }, /every field used must be listed in select/);
});

test("invalid input is refused", async () => {
  const base = { sourceId: "support", select: ["priority", "responseHours", "opened", "subject"] };
  const where = (field, op, value) => ({ ...base, filter: [{ field, op, value }] });
  const sum = (as) => ({ field: "responseHours", fn: "sum", as });
  await refused({ ...base, groupBy: ["priority"], aggregates: [sum("priority")] }, /already used/);
  await refused({ ...base, aggregates: [sum("t"), sum("t")] }, /already used/);
  await refused(where("priority", "in", "high"), /in needs a list/);
  await refused(where("priority", "in", []), /./);
  await refused(where("priority", "eq", ["high"]), /eq needs a single value/);
  await refused(where("priority", "neq", ["high"]), /neq needs a single value/);
  await refused(where("responseHours", "eq", "5"), /does not match the integer field/);
  await refused(where("responseHours", "in", [5, "6"]), /does not match the integer field/);
  await refused(where("priority", "eq", 5), /does not match the string field/);
  await refused(where("opened", "eq", "yesterday"), /does not match the datetime field/);
  await refused(where("responseHours", "contains", "1"), /contains needs a string field/);
  for (const op of ["ne", "bogus"]) await refused(where("priority", op, "high"), /./);
  await refused({ ...base, select: ["priority", "priority"] }, /unique/);
  await refused({ ...base, select: Array.from({ length: 51 }, (_, i) => `f${i}`) }, /./);
  await refused({ ...base, select: ["password"] }, /does not have/);
  await refused({ ...base, sort: [{ field: "subject", dir: "up" }] }, /./);
  await refused({ ...base, sort: Array(4).fill({ field: "subject", dir: "asc" }) }, /./);
  await refused({ ...base, sort: [{ field: "ticket", dir: "asc" }] }, /sort names a column/);
  await refused({ ...base, aggregates: [{ field: "*", fn: "count", as: "n" }] }, /./);
});

test("dashboards accept neq and refuse ne", async () => {
  const save = (op) => {
    const definition = demoDashboard();
    definition.data.recent.filter = [{ field: "region", op, value: "North" }];
    // The Nexus validator is what is under test, so it is called directly (the MCP tools are covered in mcp.test.mjs).
    const r = s.store.create({ userId: "user_alice", orgId: "org_a" }, definition);
    return { error: r.ok ? undefined : JSON.stringify(r) };
  };
  assert.equal((await save("neq")).error, undefined);
  assert.match((await save("ne")).error ?? "accepted", /schema/);
});
