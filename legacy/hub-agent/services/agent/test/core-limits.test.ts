/**
 * KNOWN LIMITATIONS, pinned as tests so the documentation cannot drift from the behaviour.
 * These tests PASS while the weakness EXISTS. See docs/security-p2.md.
 */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadContracts } from "../src/contracts.js";
import { SourceService } from "../src/core/sources.js";
import { CoreStore } from "../src/core/store.js";
import { MemorySecretStore } from "../src/secrets.js";
import { ProjectGuard } from "../src/security/paths.js";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "nexus-limits-"));
  const rows = [...Array.from({ length: 6 }, (_, i) => ({ who: `p${i}`, pay: 100 })), { who: "target", pay: 7777 }];
  writeFileSync(join(dir, "pay.json"), JSON.stringify(rows));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const service = (db: string | null) => {
  const store = new CoreStore(db, Buffer.alloc(32, 1));
  return { store, s: new SourceService({ store, secrets: new MemorySecretStore(), guard: new ProjectGuard([{ id: "p", label: "P", path: dir }]), contracts: loadContracts() }) };
};
const config = { project: "p", path: "pay.json", format: "json" };

describe("known limitation: aggregate access is not anonymity", () => {
  it("two permitted sums reveal one person's value", async () => {
    const { s } = service(null);
    s.add({ id: "pay", type: "file", config });
    await s.test("pay");
    s.enable("pay");
    const sum = async (filter: { field: string; op: string; value: string }[]) => (await s.queryForAi("pay", () => "aggregates", {
      dataset: "data", select: ["who", "pay"], filter, aggregates: [{ field: "pay", fn: "sum", as: "s" }],
    })).rows[0]!.s as number;
    expect((await sum([])) - (await sum([{ field: "who", op: "neq", value: "target" }]))).toBe(7777);
  });
});

describe("known limitation: an older copy of the database is accepted", () => {
  it("brings back a removed source and undoes a later field restriction", async () => {
    const db = join(dir, "core.db");
    const before = service(db);
    before.s.add({ id: "pay", type: "file", config });
    before.store.close();
    copyFileSync(db, `${db}.old`);

    const later = service(db);
    later.s.setPolicy("pay", { hidden: ["pay"], masked: ["who"] });
    await later.s.remove("pay");
    expect(later.s.list()).toEqual([]);
    later.store.close();

    copyFileSync(`${db}.old`, db);
    const restored = service(db);
    expect(restored.s.list()).toEqual([expect.objectContaining({ id: "pay", policy: { masked: [], shown: [], hidden: [] } })]);
    restored.store.close();
  });
});
