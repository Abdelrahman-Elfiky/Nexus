/** Phase P1: contracts only. Shared vectors (also run by Dart), fuzzing and architecture rules. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertSupportedSchema, parseClientMessage, validateDocument, type Contracts, type DocumentKind, type Schema } from "../src/index.js";

const root = new URL("../../../protocol/", import.meta.url);
const load = <T>(p: string): T => JSON.parse(readFileSync(new URL(p, root), "utf8")) as T;

interface Method { name: string; class: "read" | "change" | "sensitive"; minRole: string; params: Schema }
interface Tool { name: string; permission: string; approval: boolean; readOnly: boolean; inputSchema: Schema; outputSchema: Schema }
const appMethods = load<{ ttlSeconds: Record<string, number>; methods: Method[] }>("contracts/v1/app-methods.json");
const mcp = load<{ tools: Tool[] }>("contracts/v1/mcp-tools.json");
const schemaFiles = ["dashboard", "workspace", "command", "hub-enrolment", "query"].map((n) => load<Schema>(`contracts/v1/${n}.schema.json`));
const contracts: Contracts = { schemas: Object.fromEntries(schemaFiles.map((s) => [s.$id as string, s])), catalogue: appMethods as unknown as Contracts["catalogue"], tools: mcp };

interface Vector { name: string; kind: DocumentKind; reason: string; json: string; mode?: "render"; target?: string }
const { vectors } = load<{ vectors: Vector[] }>("test-vectors/contracts-v1.json");

describe("shared contract vectors", () => {
  it("has at least 60 vectors including every outcome and unique names", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(60);
    expect(new Set(vectors.map((v) => v.reason))).toEqual(new Set(["ok", "parse", "limits", "schema", "semantic"]));
    expect(new Set(vectors.map((v) => `${v.kind}:${v.name}`)).size).toBe(vectors.length);
  });
  it.each(vectors)("$kind: $name -> $reason", (v) => {
    const r = validateDocument(v.kind, v.json, contracts, { ...(v.mode ? { mode: v.mode } : {}), ...(v.target ? { name: v.target } : {}) });
    expect(r.ok ? "ok" : r.reason, r.ok ? "" : r.path).toBe(v.reason);
  });
});

describe("the hub's runtime parser agrees with the enrolment vectors", () => {
  it.each(vectors.filter((v) => v.kind === "hub"))("$name", (v) => {
    const run = () => parseClientMessage(v.json);
    if (v.reason === "ok") expect(run).not.toThrow();
    else expect(run).toThrow();
  });
});

describe("fuzzing", () => {
  let seed = 0x5eed;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const junk: unknown[] = [null, true, -1, 1.5, 1e308, "", "x", "<script>", "__proto__", [], {}, [[]], ["a", "a"], { a: 1 }];
  function mutate(node: unknown): unknown {
    if (rnd(8) === 0 || typeof node !== "object" || node === null) return junk[rnd(junk.length)];
    const copy: Record<string, unknown> | unknown[] = Array.isArray(node) ? [...node] : { ...(node as Record<string, unknown>) };
    const keys = Object.keys(copy);
    if (keys.length === 0) return junk[rnd(junk.length)];
    const k = keys[rnd(keys.length)]!;
    const c = copy as Record<string, unknown>;
    if (rnd(10) === 0) delete c[k];
    else if (rnd(10) === 0) c[`z${rnd(9)}`] = c[k];
    else c[k] = mutate(c[k]);
    return copy;
  }
  it("10,000 mutated documents never throw", () => {
    const seeds = vectors.filter((v) => v.reason === "ok");
    for (let i = 0; i < 10_000; i++) {
      const v = seeds[i % seeds.length]!;
      let text = JSON.stringify(mutate(mutate(JSON.parse(v.json))));
      if (i % 7 === 0) text = text.slice(0, rnd(text.length + 1)) + ["", "{", "]", "\u0000", "\""][rnd(5)];
      const r = validateDocument(v.kind, text, contracts, { ...(i % 3 === 0 ? { mode: "render" as const } : {}), ...(v.target ? { name: v.target } : {}) });
      expect(typeof r.ok).toBe("boolean");
    }
  });
});

describe("architecture rules of the contracts", () => {
  /** Every object schema reachable from `s`. */
  function* objects(s: unknown): Generator<Schema> {
    if (typeof s !== "object" || s === null) return;
    if ((s as Schema).type === "object") yield s as Schema;
    for (const v of Object.values(s)) yield* objects(v);
  }
  const inputs = [...mcp.tools.map((t) => [t.name, t.inputSchema] as const), ...appMethods.methods.map((m) => [m.name, m.params] as const)];
  const secretLike = /pass(word|phrase)?$|secret|token|api[_-]?key|credential|private[_-]?key/i;

  it("uses only schema keywords both validators implement", () => {
    for (const s of schemaFiles) expect(() => assertSupportedSchema(s)).not.toThrow();
    for (const [, s] of inputs) expect(() => assertSupportedSchema(s)).not.toThrow();
    for (const t of mcp.tools) expect(() => assertSupportedSchema(t.outputSchema)).not.toThrow();
  });
  it("has no MCP tool that can grant, approve, pair, revoke, enrol or touch secrets", () => {
    for (const t of mcp.tools) expect(t.name).not.toMatch(/grant|approv|pair|revoke|enrol|secret|credential|device|passphrase/);
  });
  it("has no credential field in any MCP or app input, or in any document", () => {
    const all = [...inputs.map(([, s]) => s), ...schemaFiles.filter((s) => s.$id !== "nexus:hub-enrolment-1")];
    for (const s of all) for (const o of objects(s)) for (const k of Object.keys((o.properties ?? {}) as Schema)) expect(k).not.toMatch(secretLike);
  });
  it("closes every MCP tool input at the top level", () => {
    for (const t of mcp.tools) expect(t.inputSchema.additionalProperties, t.name).toBe(false);
  });
  it("requires approval for deletion and actions, and a values grant for data", () => {
    const by = new Map(mcp.tools.map((t) => [t.name, t]));
    expect(by.get("dashboard_delete")!.approval).toBe(true);
    expect(by.get("action_request")!.approval).toBe(true);
    expect(by.get("data_query")!.permission).toBe("values");
    expect(mcp.tools.filter((t) => t.permission === "values").map((t) => t.name)).toEqual(["data_query"]);
  });
  it("keeps state-changing command lifetimes at 60 s or less and marks dangerous methods sensitive", () => {
    expect(appMethods.ttlSeconds.change).toBeLessThanOrEqual(60);
    expect(appMethods.ttlSeconds.sensitive).toBeLessThanOrEqual(60);
    for (const name of ["source.remove", "dashboard.delete", "workspace.delete", "action.invoke", "approval.decide", "grant.set", "device.revoke"]) {
      expect(appMethods.methods.find((m) => m.name === name)?.class, name).toBe("sensitive");
    }
    expect(appMethods.methods.some((m) => m.name === "source.create" || m.name.startsWith("secret."))).toBe(false);
  });
});
