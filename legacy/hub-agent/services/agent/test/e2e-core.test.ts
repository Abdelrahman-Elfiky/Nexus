/**
 * End to end against the RUNNING agent: a real `nexus-agent run` process with the real Windows secret
 * store, driven by the real CLI, with an MCP token reading over the loopback API.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = join(import.meta.dirname, "..", "dist", "cli.js");
const PASS = "e2e passphrase 4711";
const CANARY = "canary-zebra-9931";
let home: string;
let project: string;
let agent: ChildProcess | undefined;
let log = "";
let slow: Server;
let release: (() => void) | undefined;
let asked: (() => void) | undefined;

function run(args: string[], stdin = PASS + "\n"): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [cli, ...args, "--home", home], { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => { p.kill(); reject(new Error(`timed out: ${args.join(" ")}\n${err}`)); }, 200_000);
    p.on("close", (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${args.join(" ")}: ${err}`)); });
    p.stdin.end(stdin);
  });
}

async function start(): Promise<void> {
  log = "";
  agent = spawn(process.execPath, [cli, "run", "--home", home], { windowsHide: true });
  agent.stdout!.on("data", (d) => (log += d));
  agent.stderr!.on("data", (d) => (log += d));
  const began = Date.now();
  const end = began + 200_000;
  while (!log.includes("local API on")) {
    if (agent.exitCode !== null || Date.now() > end) throw new Error(`agent did not start (exit ${agent.exitCode}, after ${Date.now() - began} ms):\n${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
async function stop(): Promise<void> {
  const exited = new Promise<void>((r) => agent!.once("exit", () => r()));
  await run(["stop"]);
  await exited;
  agent = undefined;
}

const base = () => `http://127.0.0.1:${JSON.parse(readFileSync(join(home, "runtime.json"), "utf8")).port}`;
async function call(token: string, tool: string, input: unknown = {}) {
  const r = await fetch(`${base()}/mcp/call`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tool, input }) });
  return { status: r.status, body: (await r.json()) as Record<string, any>, text: "" };
}

const rows = (sourceId: string) => ({ sourceId, query: { dataset: "data", select: ["name", "total"], sort: [{ field: "total", dir: "asc" }] } });
const sum = (sourceId: string) => ({ sourceId, query: { dataset: "data", select: ["team", "total"], groupBy: ["team"], aggregates: [{ field: "total", fn: "sum", as: "sum" }] } });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "nexus-e2e-home-"));
  project = mkdtempSync(join(tmpdir(), "nexus-e2e-project-"));
  const people = [...Array.from({ length: 6 }, (_, i) => `a,${CANARY}-${i},${i + 1}`), `b,${CANARY}-solo,1000`];
  writeFileSync(join(project, "people.csv"), `team,name,total\n${people.join("\n")}\n`);
  writeFileSync(join(project, "items.json"), JSON.stringify([{ team: "a", name: CANARY, total: 1 }]));
  slow = createServer((_req, res) => {
    const send = () => res.end(JSON.stringify([{ team: "a", name: CANARY, total: 1 }]));
    if (!asked) return void send();
    release = send;
    asked();
  });
  await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
}, 60_000);

afterAll(() => {
  agent?.kill();
  slow.closeAllConnections();
  slow.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe("running agent: sources, grants and lifecycle", () => {
  let token: string;
  let id: string;

  async function denied(source: string): Promise<void> {
    for (const input of [rows(source), sum(source)]) {
      const r = await call(token, "data_query", input);
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain(CANARY);
    }
  }

  it("gives names only by default, then exactly what each grant allows, and nothing after revocation", async () => {
    await run(["init", "--hub-url", "ws://127.0.0.1:1/v1", "--hub-name", "h", "--name", "e2e"], "");
    await run(["passphrase", "set"]);
    await run(["project", "add", "data", project]);
    for (const [source, file] of [["people", "people.csv"], ["items", "items.json"]] as const) {
      await run(["source", "add", source, "--type", "file", "--project", "data", "--path", file]);
      await run(["source", "test", source]);
      await run(["source", "enable", source]);
    }
    const url = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/x`;
    await run(["source", "add", "api", "--type", "http-json", "--url", url, "--allow-private"]);
    await run(["source", "test", "api"]);
    await run(["source", "enable", "api"]);

    // The read path is off until the owner turns it on.
    await start();
    const made = JSON.parse(await run(["mcp-token", "create", "claude", "--role", "reader", "--values"]));
    token = made.token;
    id = made.record?.id ?? made.id;
    expect((await call(token, "source_list")).status).toBe(501);
    await stop();
    await run(["ai-access", "enable"]);
    await start();

    expect((await call("nxm_wrong", "source_list")).status).toBe(401);
    const list = await call(token, "source_list");
    expect(list.body.sources.map((s: { id: string }) => s.id)).toEqual(["api", "items", "people"]);
    for (const source of ["people", "items"]) {
      const d = await call(token, "source_describe", { sourceId: source });
      expect(d.status).toBe(200);
      expect(d.body.datasets[0].fields.map((f: { name: string }) => f.name)).toEqual(["team", "name", "total"]);
      expect(JSON.stringify([list.body, d.body])).not.toContain(CANARY);
      await denied(source);
    }

    await run(["grant", id, "people", "aggregates"]);
    const a = await call(token, "data_query", sum("people"));
    expect(a.status).toBe(200);
    expect(a.body.rows).toEqual([{ team: "a", sum: 21 }]); // the one-person team is left out
    expect(a.body).not.toHaveProperty("suppressed");
    expect((await call(token, "data_query", rows("people"))).status).toBe(403);
    const max = { sourceId: "people", query: { dataset: "data", select: ["total"], aggregates: [{ field: "total", fn: "max", as: "m" }] } };
    expect((await call(token, "data_query", max)).status).toBe(403);
    await denied("items"); // a grant is for one source

    await run(["grant", id, "people", "rows"]);
    const r = await call(token, "data_query", rows("people"));
    expect(r.body.rows).toHaveLength(7);
    expect(r.body.rows[6]).toEqual({ name: `${CANARY}-solo`, total: 1000 });

    await run(["grant", id, "people", "schema"]); // revoke
    await denied("people");
    expect((await call(token, "source_describe", { sourceId: "people" })).status).toBe(200);
    await run(["grant", id, "people", "hidden"]);
    expect((await call(token, "source_describe", { sourceId: "people" })).status).toBe(404);
    expect((await call(token, "source_list")).body.sources.map((s: { id: string }) => s.id)).not.toContain("people");
  }, 1_200_000);

  it("returns nothing when access is revoked while the source is still being read", async () => {
    await run(["grant", id, "api", "rows"]);
    const waiting = new Promise<void>((r) => (asked = r));
    const pending = call(token, "data_query", rows("api"));
    await waiting;
    await run(["grant", id, "api", "schema"]);
    asked = undefined;
    release!();
    const r = await pending;
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain(CANARY);
  }, 600_000);

  it("disable and remove end access and grants; re-enabling restores nothing", async () => {
    await run(["grant", id, "items", "rows"]);
    expect((await call(token, "data_query", rows("items"))).status).toBe(200);
    await stop();
    await run(["source", "disable", "items"]);
    await start();
    expect((await call(token, "data_query", rows("items"))).status).toBe(403);
    expect((await call(token, "source_describe", { sourceId: "items" })).status).toBe(503);

    await stop();
    await run(["source", "enable", "items"]);
    await start();
    await denied("items");
    expect((await call(token, "source_describe", { sourceId: "people" })).status).toBe(404); // the restriction stayed
    expect(JSON.parse(await run(["grants"], "")).filter((g: { source: string }) => g.source === "items")).toEqual([]);

    await run(["grant", id, "items", "rows"]);
    await stop();
    await run(["source", "remove", "items"]);
    await start();
    expect((await call(token, "source_describe", { sourceId: "items" })).status).toBe(404);
    await denied("items");
    expect(JSON.parse(await run(["grants"], "")).filter((g: { source: string }) => g.source === "items")).toEqual([]);

    // the same name again is a new source with no permissions
    await stop();
    await run(["source", "add", "items", "--type", "file", "--project", "data", "--path", "items.json"]);
    await run(["source", "test", "items"]);
    await run(["source", "enable", "items"]);
    await start();
    await denied("items");

    // revoking the token ends everything
    await run(["mcp-token", "revoke", id]);
    expect((await call(token, "source_list")).status).toBe(401);
    await stop();
    expect((await run(["audit-verify"], "")).replace(/\s/g, "")).toContain('"ok":true');
    expect(readFileSync(join(home, "audit.log"), "utf8")).not.toContain(CANARY);
  }, 1_500_000);
});
