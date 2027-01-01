import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerifier, isReachabilityError } from "../src/auth.mjs";
import { sign, PK, ISSUER } from "./helpers.mjs";

const RES = "https://stable.example.ts.net/mcp";

test("reachability errors are recognized by code, name or message through a cause chain; token errors are not", () => {
  assert.equal(isReachabilityError(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })), true);
  assert.equal(isReachabilityError(Object.assign(new Error("x"), { name: "TimeoutError" })), true);
  assert.equal(isReachabilityError(new Error("socket hang up")), true);
  assert.equal(isReachabilityError(new Error("Invalid JWT form")), false);
  assert.equal(isReachabilityError(undefined), false);
});

test("when Clerk's key set cannot be fetched, a signed token is NOT called invalid: the verifier says unavailable (retry), while a junk token is still refused", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); };
  try {
    const verify = createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource: RES });
    const r = await verify(`Bearer ${sign(RES)}`);
    assert.equal(r.ok, false);
    assert.equal(r.unavailable, true, `reason was: ${r.reason}`);
    const junk = await verify("Bearer not.a.jwt");
    assert.equal(junk.ok, false);
    assert.notEqual(junk.unavailable, true);
  } finally { globalThis.fetch = realFetch; }
});
