/** P2 acceptance: add a file and a local fake API from the CLI (real processes, real secret store). */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = join(import.meta.dirname, "..", "dist", "cli.js");
const PASS = "core cli passphrase 4711";
const TOKEN = "mock-credential-77aa88bb";
let home: string;
let project: string;
let server: Server;
let url: string;
let seen = "";

function run(args: string[], stdin = ""): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [cli, ...args, "--home", home], { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => { p.kill(); reject(new Error(`timed out: ${args.join(" ")}\n${err}`)); }, 200_000);
    p.on("close", (code) => { clearTimeout(t); resolve({ code, out, err }); });
    p.stdin.end(stdin);
  });
}
const ok = async (args: string[], stdin = PASS + "\n") => {
  const r = await run(args, stdin);
  expect(r.code, `${args.join(" ")}: ${r.err}`).toBe(0);
  return r.out;
};

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "nexus-core-home-"));
  project = mkdtempSync(join(tmpdir(), "nexus-core-project-"));
  writeFileSync(join(project, "sales.csv"), "month,total\n2026-10-01,5\n2026-11-01,7\n");
  server = createServer((req, res) => {
    seen = String(req.headers["x-key"] ?? "");
    res.end(JSON.stringify({ items: [{ name: "queue", depth: 3 }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/metrics`;
});
afterAll(() => {
  server.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe("sources from the command line", () => {
  it("adds, tests, enables, queries and removes a file and a local API; every change needs the passphrase", async () => {
    await ok(["init", "--hub-url", "ws://127.0.0.1:1/v1", "--hub-name", "h", "--name", "core"], "");
    await ok(["passphrase", "set"]);
    await ok(["project", "add", "data", project]);
    const refused = await run(["source", "add", "sales", "--type", "file", "--project", "data", "--path", "sales.csv"], "wrong passphrase\n");
    expect(refused.err).toMatch(/wrong passphrase/);
    await new Promise((r) => setTimeout(r, 3000));

    await ok(["source", "add", "sales", "--type", "file", "--project", "data", "--path", "sales.csv"]);
    await ok(["source", "test", "sales"]);
    await ok(["source", "enable", "sales"]);
    const query = join(project, "q.json");
    writeFileSync(query, JSON.stringify({ dataset: "data", select: ["total"], aggregates: [{ field: "total", fn: "sum", as: "sum" }] }));
    expect(JSON.parse(await ok(["source", "query", "sales", "--file", query])).rows).toEqual([{ sum: 12 }]);

    await ok(["source", "add", "api", "--type", "http-json", "--url", url, "--allow-private", "--records", "items", "--header-name", "x-key"]);
    const stored = await ok(["source", "set-secret", "api"], `${PASS}\n${TOKEN}\n`);
    expect(stored).not.toContain(TOKEN);
    await ok(["source", "test", "api"]);
    await ok(["source", "enable", "api"]);
    expect(seen).toBe(TOKEN);

    const list = await ok(["source", "list"], "");
    expect(JSON.parse(list).map((s: { id: string; state: string }) => `${s.id}:${s.state}`)).toEqual(["api:active", "sales:active"]);
    for (const f of ["core.db", "audit.log", "agent.json"]) expect(readFileSync(join(home, f)).toString("latin1"), f).not.toContain(TOKEN);

    await ok(["source", "remove", "api"]);
    expect(existsSync(join(home, "secrets", "source.api.header.dpapi"))).toBe(false);
    expect((await ok(["audit-verify"], "")).replace(/\s/g, "")).toContain('"ok":true');
  }, 900_000);
});
