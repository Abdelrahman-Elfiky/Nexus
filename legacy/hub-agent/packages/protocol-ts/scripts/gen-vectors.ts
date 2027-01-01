import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildVectors, encodeVectors, VECTORS_PATH } from "./vectors.js";

writeFileSync(VECTORS_PATH, encodeVectors(buildVectors()));
console.log(`wrote ${fileURLToPath(VECTORS_PATH)}`);
