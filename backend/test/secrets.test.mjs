import { test } from "node:test";
import assert from "node:assert/strict";
import { protect, unprotect } from "../src/dpapi.mjs";

test("DPAPI round trip with a dummy value; the stored form does not contain it", () => {
  const dummy = "sk_test_DUMMY_value_123";
  const blob = protect(dummy);
  assert.ok(!blob.includes("DUMMY") && /^[0-9a-f]+$/i.test(blob));
  assert.equal(unprotect(blob), dummy);
});
