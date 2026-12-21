// Holds the lock of one file until it is killed. For the concurrency tests.
import { writeFileSync } from "node:fs";
import { withLock } from "../src/file-lock.mjs";

const path = process.argv[3];
withLock(path, () => { writeFileSync(`${path}.entered`, ""); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); });
