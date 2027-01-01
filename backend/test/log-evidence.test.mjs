import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeLog } from "../src/log-evidence.mjs";

const L = (at, ev, f) => `2026-12-30T${at}Z ${ev} ${JSON.stringify(f)}`;
const tool = (at, user, org, name = "nexus_status") => L(at, "tool", { user, org, client: "c_1", tool: name });

test("it reports labels only: never a raw user id, organization id or token from the log", () => {
  const out = JSON.stringify(analyzeLog([tool("09:00:00.000", "user_SecretOne", "org_SecretOne"), L("09:00:01.000", "refused", { path: "/mcp", reason: "no bearer token" })].join("\n")));
  assert.doesNotMatch(out, /user_SecretOne|org_SecretOne/);
  assert.match(out, /"customer":"u_[0-9a-f]{6}"/);
});

test("two customers are two labels with two workspaces; one customer's repeated calls stay one", () => {
  const log = [tool("09:00:00.000", "user_a", "org_a"), tool("09:00:02.000", "user_a", "org_a", "user_source_list"), tool("09:01:00.000", "user_b", "org_b")].join("\n");
  const r = analyzeLog(log);
  assert.equal(r.distinctCustomers, 2); assert.equal(r.distinctWorkspaces, 2);
  assert.equal(r.customers.find((c) => c.calls === 2).tools.user_source_list, 1);
});

test("a discovery probe followed by an authenticated call from a known customer is a sighting, and the note says it is not proof of Disconnect then Sign in", () => {
  const log = [tool("09:00:00.000", "user_a", "org_a"), L("09:05:00.000", "refused", { path: "/mcp", reason: "no bearer token" }), tool("09:05:30.000", "user_a", "org_a")].join("\n");
  const r = analyzeLog(log);
  assert.equal(r.reconnectSightings.length, 1);
  assert.match(r.note, /cannot prove/);
  assert.equal(analyzeLog(tool("09:00:00.000", "user_a", "org_a")).reconnectSightings.length, 0, "a first call alone is not a reconnect");
});

test("refusals are counted by reason, and unreadable lines are ignored", () => {
  const r = analyzeLog(["garbage", L("09:00:00.000", "denied", { path: "/mcp", reason: "membership could not be confirmed" }), L("09:00:01.000", "refused", { path: "/mcp", reason: "wrong audience" })].join("\n"));
  assert.deepEqual(r.refusals, { "denied:membership could not be confirmed": 1, "refused:wrong audience": 1 });
});
