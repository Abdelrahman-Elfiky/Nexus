import test from "node:test";
import assert from "node:assert/strict";
import { assessRuntime } from "../src/runtime-health.mjs";
const O = "https://a-b-c-d.trycloudflare.com";
const ok = { backendLocal: true, backendProcess: true, tunnelProcess: true, publicDns: true, publicStatus: 200, backendResource: `${O}/mcp`, tunnelOrigin: O, appOrigin: O, connectorOrigin: `${O}/mcp` };
const codes = (f) => assessRuntime({ ...ok, ...f }).problems.map((p) => p.code);
test("everything agreeing is healthy", () => assert.equal(assessRuntime(ok).ok, true));
test("a stopped backend is told apart from a stopped tunnel", () => {
  assert.deepEqual(codes({ backendLocal: false, backendProcess: false }), ["backend-down"]);
  assert.deepEqual(codes({ tunnelProcess: false }), ["tunnel-down"]);
});
test("tunnel running but unreachable publicly is its own state, with and without DNS", () => {
  assert.deepEqual(codes({ publicDns: false, publicStatus: null }), ["public-dns"]);
  assert.deepEqual(codes({ publicStatus: 530 }), ["public-unreachable"]);
});
test("a changed tunnel hostname is reported as a backend/tunnel mismatch, never silently accepted", () => {
  const r = assessRuntime({ ...ok, tunnelOrigin: "https://new-name-here.trycloudflare.com" });
  assert.deepEqual(r.problems.map((p) => p.code), ["origin-mismatch-backend-tunnel"]);
});
test("app build and connector disagreeing with the backend are named separately", () => {
  assert.deepEqual(codes({ appOrigin: "https://old.trycloudflare.com" }), ["origin-mismatch-app"]);
  assert.deepEqual(codes({ connectorOrigin: "https://old.trycloudflare.com/mcp" }), ["origin-mismatch-connector"]);
});
test("a backend process whose port is closed is not reported as simply stopped", () => assert.match(assessRuntime({ ...ok, backendLocal: false }).problems[0].action, /lock files/));
