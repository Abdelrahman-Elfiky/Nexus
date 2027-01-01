/** P2: the Core's sources (contract, lifecycle, access levels), query engine, guards and definition store. */
import { validateDocument } from "@nexus/protocol";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadContracts } from "../src/contracts.js";
import { tableInstance, type SourceType } from "../src/core/connectors.js";
import { Documents } from "../src/core/documents.js";
import { classifyAddress, guardedGet, type Resolver } from "../src/core/net.js";
import { runQuery, type QueryDoc } from "../src/core/query.js";
import { MIN_GROUP, SourceService } from "../src/core/sources.js";
import { CoreStore } from "../src/core/store.js";
import { parseCsvTable, parseJsonTable } from "../src/core/tabular.js";
import { MemorySecretStore } from "../src/secrets.js";
import { ProjectGuard } from "../src/security/paths.js";
import { makeJunction } from "./helpers.js";

const KEY = Buffer.alloc(32, 7);
const TOKEN = "mock-credential-4f9a2b7c";
let root: string;
let project: string;
let outside: string;
let server: Server;
let base: string;
let port: number;
let hits: string[] = [];
let mode = "ok";
let now = Date.parse("2026-12-16T12:00:00Z");

const ORDERS = [
  ...Array.from({ length: 6 }, (_, i) => ({ region: "north", amount: 10 + i, when: "2026-12-10T00:00:00Z", email: `n${i}@example.test`, api_token: `t-${i}` })),
  { region: "south", amount: 500, when: "2026-01-01T00:00:00Z", email: "only@example.test", api_token: "t-x" },
];

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "nexus-core-"));
  project = join(root, "project");
  outside = join(root, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  writeFileSync(join(project, "orders.json"), JSON.stringify({ result: { rows: ORDERS } }));
  writeFileSync(join(project, "orders.csv"), 'id,name,paid,when\n007,"Smith, ""Jo""",true,2026-12-01\n008,Lee,false,2026-12-02\n');
  writeFileSync(join(outside, "secret.json"), '[{"a":1}]');
  writeFileSync(join(outside, "data.json"), '[{"a":1}]');
  writeFileSync(join(project, ".env"), "X=1");
  server = createServer((req, res) => {
    hits.push(`${req.url} ${String(req.headers["x-key"] ?? "")}`);
    if (mode === "redirect") return void res.writeHead(302, { location: "http://169.254.169.254/latest" }).end();
    if (mode === "error") return void res.writeHead(500).end(`boom ${TOKEN}`);
    if (mode === "huge") return void res.end("x".repeat(6 * 1024 * 1024));
    if (mode === "slow") return;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ name: "a", echo: String(req.headers["x-key"] ?? ""), n: 1 }]));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});
afterEach(() => { hits = []; mode = "ok"; });
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

/** A third connector type, added without touching the query engine, the contracts or the MCP code. */
const fake: SourceType = {
  manifest: { type: "test-fake", version: "1", configSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }, secretSlots: [] },
  open: async () => tableInstance(async () => ({ fields: [{ name: "k", type: "string" }], rows: [{ k: "from-fake" }] })),
};

function service(extra: { resolve?: Resolver; path?: string | null } = {}) {
  const secrets = new MemorySecretStore();
  const store = new CoreStore(extra.path ?? null, KEY);
  const audit: string[] = [];
  const s = new SourceService({
    store, secrets, guard: new ProjectGuard([{ id: "p", label: "P", path: project }]), contracts: loadContracts(), nowMs: () => now,
    audit: (a, d) => audit.push(`${a} ${JSON.stringify(d)}`), types: [fake], reserved: (id) => id === "agent",
    ...(extra.resolve ? { resolve: extra.resolve } : {}),
  });
  return { s, secrets, store, audit };
}
const FILE = { project: "p", path: "orders.json", format: "json", records: "result.rows" };
async function active(s: SourceService, id: string, type: string, config: Record<string, unknown>) {
  s.add({ id, type, config });
  await s.test(id);
  return s.enable(id);
}
const q = (select: string[], extra: Partial<QueryDoc> = {}): QueryDoc => ({ dataset: "data", select, ...extra });
const byRegion = q(["region", "amount"], { groupBy: ["region"], aggregates: [{ field: "amount", fn: "sum", as: "total" }] });

describe("connector contract: every source type behaves the same", () => {
  const cases: [string, string, () => Record<string, unknown>][] = [
    ["file (json)", "file", () => FILE],
    ["file (csv)", "file", () => ({ project: "p", path: "orders.csv", format: "csv" })],
    ["http-json", "http-json", () => ({ url: `${base}/data`, allowPrivate: true })],
    ["test fake", "test-fake", () => ({})],
  ];
  for (const [name, type, config] of cases) {
    it(name, async () => {
      const { s } = service();
      expect(s.add({ id: "s1", type, config: config() }).state).toBe("configured");
      await expect(s.query("s1", q(["k"]))).rejects.toMatchObject({ code: "unavailable" }); // not before test + enable
      expect(() => s.enable("s1")).toThrow(/test the source/);
      const { source, datasets } = await s.test("s1");
      expect(source.state).toBe("tested");
      expect(datasets).toHaveLength(1);
      expect(s.enable("s1").state).toBe("active");
      const field = datasets[0]!.fields[0]!.name;
      const out = await s.query("s1", q([field], { limit: 1 }));
      expect(out.fields).toEqual([datasets[0]!.fields[0]]);
      expect(out.rows).toHaveLength(1);
      expect((await s.describeForAi("s1", () => "schema")).datasets[0]!.fields.length).toBeGreaterThan(0);
      expect(s.disable("s1").state).toBe("disabled");
      await expect(s.query("s1", q([field]))).rejects.toMatchObject({ code: "unavailable" });
      await s.remove("s1");
      expect(s.list()).toEqual([]);
    });
  }

  it("refuses unknown types, unknown options, taken ids and bad configurations", () => {
    const { s } = service();
    expect(() => s.add({ id: "x", type: "shell", config: {} })).toThrow(/unknown source type/);
    expect(() => s.add({ id: "agent", type: "file", config: FILE })).toThrow(/in use/);
    expect(() => s.add({ id: "x", type: "file", config: { ...FILE, command: "rm" } })).toThrow(/invalid file configuration/);
    expect(() => s.add({ id: "x", type: "http-json", config: { url: "http://example.test/" } })).toThrow(/private network/);
    expect(() => s.add({ id: "x", type: "http-json", config: { url: "https://u:p@example.test/" } })).toThrow(/credentials/);
    expect(() => s.add({ id: "x", type: "http-json", config: { url: "file:///etc/passwd" } })).toThrow(/http/);
  });
});

describe("file traversal", () => {
  it("cannot leave the project or read secret files, at configuration or later", async () => {
    const { s } = service();
    for (const path of ["../outside/secret.json", join(outside, "secret.json"), "a/../../outside/secret.json", ".env", "orders.json:stream"]) {
      expect(() => s.add({ id: "x", type: "file", config: { project: "p", path, format: "json" } }), path).toThrow();
    }
    // a folder that becomes a link out of the project after the source was configured
    mkdirSync(join(project, "sub"));
    writeFileSync(join(project, "sub", "data.json"), "[]");
    await active(s, "l", "file", { project: "p", path: "sub/data.json", format: "json" });
    rmSync(join(project, "sub"), { recursive: true });
    makeJunction(outside, join(project, "sub"));
    await expect(s.query("l", q(["a"]))).rejects.toMatchObject({ code: "unavailable" });
    rmSync(join(project, "sub"), { recursive: true, force: true });
  });
});

describe("network guard (SSRF)", () => {
  it("classifies addresses", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "100.64.0.1", "::1", "fd12::1"]) expect(classifyAddress(a), a).toBe("private");
    for (const a of ["0.0.0.0", "169.254.169.254", "224.0.0.1", "255.255.255.255", "100.100.100.200", "168.63.129.16", "::", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:7f00:1::1", "fd00:ec2::254", "not-an-ip"]) expect(classifyAddress(a), a).toBe("forbidden");
    for (const a of ["8.8.8.8", "93.184.216.34", "2606:4700::1111"]) expect(classifyAddress(a), a).toBe("public");
  });

  const policy = (url: string, allowPrivate: boolean, resolve?: Resolver) => ({ url, allowPrivate, timeoutMs: 500, maxBytes: 1024, ...(resolve ? { resolve } : {}) });
  const answers = (...a: string[]): Resolver => async () => a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

  it("refuses private, metadata and mixed answers, including every way of writing loopback", async () => {
    for (const host of ["127.0.0.1", "2130706433", "0x7f.1", "[::1]", "[::ffff:127.0.0.1]", "169.254.169.254"]) {
      await expect(guardedGet(policy(`https://${host}:${port}/`, false), `https://${host}:${port}/`), host).rejects.toMatchObject({ code: "forbidden" });
    }
    for (const bad of [answers("127.0.0.1"), answers("8.8.8.8", "10.0.0.1"), answers("169.254.169.254")]) {
      await expect(guardedGet(policy("https://api.example.test/", false, bad), "https://api.example.test/")).rejects.toMatchObject({ code: "forbidden" });
    }
    // even an owner-approved private source never reaches link-local metadata
    await expect(guardedGet(policy("http://meta.example.test/", true, answers("169.254.169.254")), "http://meta.example.test/")).rejects.toMatchObject({ code: "forbidden" });
    await expect(guardedGet(policy("http://pub.example.test/", true, answers("8.8.8.8")), "http://pub.example.test/")).rejects.toThrow(/plain http/);
    expect(hits).toEqual([]);
  });

  it("connects to the address it checked, so re-pointing the name has no effect", async () => {
    let calls = 0;
    const rebinding: Resolver = async () => [{ address: calls++ === 0 ? "127.0.0.1" : "169.254.169.254", family: 4 }];
    const url = `http://rebind.example.test:${port}/x`;
    expect((await guardedGet(policy(url, true, rebinding), url)).status).toBe(200);
    expect(calls).toBe(1);
  });

  it("stays on the configured origin, follows no redirect, bounds size and time", async () => {
    await expect(guardedGet(policy(`${base}/a`, true), `http://127.0.0.1:${port + 1}/a`)).rejects.toMatchObject({ code: "forbidden" });
    mode = "redirect";
    await expect(guardedGet(policy(`${base}/a`, true), `${base}/a`)).rejects.toThrow(/redirect/);
    mode = "huge";
    await expect(guardedGet(policy(`${base}/a`, true), `${base}/a`)).rejects.toMatchObject({ code: "too_large" });
    mode = "slow";
    await expect(guardedGet(policy(`${base}/a`, true), `${base}/a`)).rejects.toThrow(/timed out/);
    expect(hits).toHaveLength(3);
  });
});

describe("credentials, failures and retries", () => {
  const config = () => ({ url: `${base}/data`, allowPrivate: true, headerName: "x-key" });

  it("sends the secret to the source only; it never comes back, not even echoed", async () => {
    const { s, audit, store } = service();
    s.add({ id: "api", type: "http-json", config: config() });
    await expect(s.test("api")).rejects.toThrow(/credential is not set/);
    await expect(s.setSecret("api", "header", "bad\r\nvalue")).rejects.toThrow(/printable/);
    await s.setSecret("api", "header", TOKEN);
    now += 61_000;
    await s.test("api");
    s.enable("api");
    const out = await s.query("api", q(["name", "echo"]));
    expect(hits.at(-1)).toContain(TOKEN);
    expect(JSON.stringify([out, s.list(), audit, store.list("source")])).not.toContain(TOKEN);
  });

  it("forgets the secret when the source is re-pointed or removed", async () => {
    const { s, secrets } = service();
    s.add({ id: "api", type: "http-json", config: config() });
    await s.setSecret("api", "header", TOKEN);
    await s.reconfigure("api", { ...config(), url: "https://elsewhere.example.test/" });
    expect(await secrets.has("source.api.header")).toBe(false);
    await s.setSecret("api", "header", TOKEN);
    await s.remove("api");
    expect(await secrets.has("source.api.header")).toBe(false);
  });

  it("degrades, waits longer each time without contacting the source, and recovers", async () => {
    const { s } = service();
    await active(s, "api", "http-json", { url: `${base}/data`, allowPrivate: true });
    hits = [];
    mode = "error";
    await expect(s.query("api", q(["name"]))).rejects.toThrow("source returned HTTP 500"); // no body in the error
    expect(s.get("api").state).toBe("degraded");
    await expect(s.query("api", q(["name"]))).rejects.toThrow();
    expect(hits).toHaveLength(1);
    mode = "ok";
    now += 61_000;
    await s.query("api", q(["name"]));
    expect(s.get("api")).toMatchObject({ state: "active", failures: 0 });
  });

  it("fetches once for identical requests that arrive together", async () => {
    const { s } = service();
    await active(s, "api", "http-json", { url: `${base}/data`, allowPrivate: true });
    hits = [];
    await Promise.all([s.query("api", q(["name"])), s.query("api", q(["n"]))]);
    expect(hits).toHaveLength(1);
  });
});

describe("query engine", () => {
  const table = parseJsonTable(Buffer.from(JSON.stringify(ORDERS)));
  const run = (query: QueryDoc, minGroup?: number) => runQuery(table, query, { nowMs: now, ...(minGroup !== undefined ? { minGroup } : {}) });

  it("selects, filters, ranges, groups, aggregates, sorts and limits", () => {
    expect(run(q(["amount"], { filter: [{ field: "amount", op: "gt", value: 14 }], sort: [{ field: "amount", dir: "desc" }] })).rows).toEqual([{ amount: 500 }, { amount: 15 }]);
    expect(run(q(["region"], { filter: [{ field: "region", op: "in", value: ["south"] }] })).rows).toEqual([{ region: "south" }]);
    expect(run(q(["email"], { filter: [{ field: "email", op: "contains", value: "only" }] })).rows).toHaveLength(1);
    expect(run(q(["amount", "when"], { range: { field: "when", preset: "30d" } })).rows).toHaveLength(6);
    expect(run({ ...byRegion, sort: [{ field: "total", dir: "desc" }] }).rows).toEqual([{ region: "south", total: 500 }, { region: "north", total: 75 }]);
    expect(run(q(["amount"], { aggregates: [{ field: "amount", fn: "avg", as: "a" }, { field: "amount", fn: "count", as: "n" }, { field: "amount", fn: "max", as: "m" }] })).rows).toEqual([{ a: 575 / 7, n: 7, m: 500 }]);
    expect(run(q(["amount"], { limit: 2 }))).toMatchObject({ truncated: true });
  });

  it("refuses fields it does not have or that are not selected, and wrong types", () => {
    expect(() => run(q(["nope"]))).toThrow(/does not have/);
    expect(() => run(q(["amount"], { filter: [{ field: "region", op: "eq", value: "x" }] }))).toThrow(/listed in select/);
    expect(() => run(q(["region"], { aggregates: [{ field: "region", fn: "sum", as: "s" }] }))).toThrow(/number/);
    expect(() => run(q(["amount"], { sort: [{ field: "region", dir: "asc" }] }))).toThrow(/result does not have/);
  });

  it("aggregate-only access hides small groups, single values, min and max", () => {
    const out = run(byRegion, MIN_GROUP);
    expect(out).toMatchObject({ rows: [{ region: "north", total: 75 }], suppressed: 1 });
    expect(() => run(q(["amount"]), MIN_GROUP)).toThrow(/aggregates only/);
    expect(() => run(q(["amount"], { aggregates: [{ field: "amount", fn: "max", as: "m" }] }), MIN_GROUP)).toThrow(/single values/);
  });

  it("reads CSV without guessing away leading zeros, and ignores prototype keys", () => {
    const csv = parseCsvTable(readFileSync(join(project, "orders.csv")));
    expect(csv.fields.map((f) => f.type)).toEqual(["string", "string", "boolean", "datetime"]);
    expect(csv.rows[0]).toMatchObject({ id: "007", name: 'Smith, "Jo"', paid: true });
    const odd = parseJsonTable(Buffer.from('[{"__proto__": 1, "constructor": 2}]'));
    expect(odd.fields.map((f) => f.name)).toEqual(["f___proto__", "f_constructor"]);
  });
});

describe("what each reader gets", () => {
  it("owner: exact values; secret-named fields masked unless shown, and not searchable", async () => {
    const { s } = service();
    await active(s, "o", "file", FILE);
    const hash = "Zx9Kq7Lm2Nb4Vc6Xz8As0Df1Gh3Jk5Pq";
    writeFileSync(join(project, "ids.json"), JSON.stringify([{ id: hash }]));
    await active(s, "ids", "file", { project: "p", path: "ids.json", format: "json" });
    expect((await s.query("ids", q(["id"]))).rows).toEqual([{ id: hash }]); // G7: not mangled
    expect((await s.query("o", q(["api_token"], { limit: 1 }))).rows).toEqual([{ api_token: "[REDACTED]" }]);
    expect((await s.query("o", q(["api_token"], { filter: [{ field: "api_token", op: "eq", value: "t-1" }] }))).rows).toEqual([]);
    s.setPolicy("o", { shown: ["api_token"], masked: ["email"] });
    expect((await s.query("o", q(["api_token", "email"], { limit: 1 }))).rows).toEqual([{ api_token: "t-0", email: "[REDACTED]" }]);
  });

  it("MCP client: names by default, aggregates or rows only by level, hidden means absent", async () => {
    const { s } = service();
    await active(s, "o", "file", FILE);
    s.setPolicy("o", { hidden: ["email"] });
    const d = await s.describeForAi("o", () => "schema");
    expect(JSON.stringify(d)).not.toMatch(/email|north|example\.test/);
    await expect(s.describeForAi("o", () => "hidden")).rejects.toMatchObject({ code: "not_found" });
    await expect(s.queryForAi("o", () => "hidden", q(["amount"]))).rejects.toMatchObject({ code: "not_found" });
    await expect(s.queryForAi("o", () => "schema", q(["amount"]))).rejects.toMatchObject({ code: "forbidden" });
    await expect(s.queryForAi("o", () => "aggregates", q(["amount"]))).rejects.toMatchObject({ code: "forbidden" });
    expect((await s.queryForAi("o", () => "aggregates", byRegion)).rows).toEqual([{ region: "north", total: 75 }]);
    expect((await s.queryForAi("o", () => "rows", q(["amount"], { limit: 1 }))).rows).toEqual([{ amount: 10 }]);
    await expect(s.queryForAi("o", () => "rows", q(["email"]))).rejects.toThrow(/does not have/);
  });
});

describe("stored definitions", () => {
  const dashboard = { nds: 2, id: "d1", revision: 1, title: "T", data: { q: { source: "o", dataset: "data", select: ["amount"] } }, controls: [], widgets: [{ id: "t", type: "table", data: "q", columns: ["amount"] }], layout: { wide: [["t"]], compact: [["t"]] } };

  it("validates, numbers revisions and refuses stale or hostile writes", () => {
    const docs = new Documents(new CoreStore(null, KEY), loadContracts());
    expect(validateDocument("dashboard", JSON.stringify(dashboard), loadContracts())).toMatchObject({ ok: true });
    expect(docs.create("dashboard", dashboard).revision).toBe(1);
    expect(() => docs.create("dashboard", dashboard)).toThrow(/already exists/);
    expect(docs.update("dashboard", { ...dashboard, title: "U" }, 1).revision).toBe(2);
    expect(() => docs.update("dashboard", { ...dashboard, title: "V" }, 1)).toThrow(/changed since/);
    expect(() => docs.create("dashboard", { ...dashboard, id: "d2", script: "alert(1)" })).toThrow(/invalid dashboard/);
    expect(docs.get("dashboard", "d1").title).toBe("U");
  });

  it("refuses a database edited outside Nexus", async () => {
    const path = join(root, "core.db");
    const { s, store } = service({ path });
    s.add({ id: "api", type: "http-json", config: { url: "https://api.example.test/" } });
    store.close();
    const raw = new DatabaseSync(path);
    raw.prepare("UPDATE docs SET body = replace(body, 'api.example.test', 'evil.example.test')").run();
    raw.close();
    const again = service({ path });
    expect(() => again.s.list()).toThrow(/changed outside Nexus/);
    again.store.close();
  });
});
