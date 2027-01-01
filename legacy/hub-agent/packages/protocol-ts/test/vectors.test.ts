import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildVectors, encodeVectors, VECTORS_PATH } from "../scripts/vectors.js";

describe("conformance vectors", () => {
  it("committed protocol/test-vectors/v1.json matches the implementation (run `pnpm vectors` to regenerate)", () => {
    expect(readFileSync(VECTORS_PATH, "utf8")).toBe(encodeVectors(buildVectors()));
  });

  it("are deterministic", () => {
    expect(encodeVectors(buildVectors())).toBe(encodeVectors(buildVectors()));
  });
});
