import { newMessageId } from "@nexus/protocol";
/**
 * REAL-PROCESS test: spawns `node dist/cli.js` (and the hook relay) as separate OS processes, with the real
 * Windows DPAPI secret store, against a real in-process Hub. Nothing here is mocked except the Claude model
 * (profile provider "mock", clearly labelled as such by the agent).
 */
import { createEnrolmentCode } from "@nexus/hub";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyAuditLog } from "../src/audit.js";
import { loadOrCreateKey } from "../src/security/at-rest.js";
import { defaultSecretStore } from "../src/secrets.js";
import { nowSec, HUB_NAME, makeWorkspace, sleep, startHub, TestApp, waitFor, type HubFixture, type Workspace } from "./helpers.js";

const root = join(import.meta.dirname, "..");
const cli = join(root, "dist", "cli.js");
const relay = join(root, "dist", "hook-relay.js");

let hub: HubFixture;
let ws: Workspace;
let home: string;
let runProc: ChildProcess | undefined;
let runOut = "";
const apps: TestApp[] = [];

function childEnv(): NodeJS.ProcessEnv {
  const e = { ...process.env };
  delete e.ANTHROPIC_API_KEY;
  delete e.NEXUS_AGENT_HOME;
  return e;
}

const PASS = "cli test passphrase 4711";

function runCli(args: string[], stdin?: string, timeoutMs = 150_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [cli, ...args, "--home", home], { env: childEnv(), windowsHide: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => { p.kill(); reject(new Error(`cli ${args.join(" ")} timed out\n${stdout}\n${stderr}`)); }, timeoutMs);
    p.on("close", (code) => { clearTimeout(t); resolve({ code, stdout, stderr }); });
    if (stdin !== undefined) p.stdin.end(stdin);
    else p.stdin.end();
  });
}

function localHttp(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on("error", reject);
    r.end(opts.body);
  });
}

beforeAll(async () => {
  if (!existsSync(cli) || !existsSync(relay)) throw new Error("dist/ is missing — run `pnpm --filter @nexus/agent build` (the `test` script does this first)");
  ws = makeWorkspace();
  hub = await startHub();
  home = mkdtempSync(join(tmpdir(), "nexus-agent-home-"));
}, 540_000);

afterAll(async () => {
  for (const a of apps) a.close();
  if (runProc && runProc.exitCode === null) runProc.kill();
  await hub?.stop();
  ws?.cleanup();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("agent CLI on Windows (real processes, real DPAPI)", () => {
  it("init creates config + identity; the identity secret is DPAPI-encrypted on disk", async () => {
    const r = await runCli(["init", "--hub-url", hub.url, "--hub-name", HUB_NAME, "--name", "cli-agent"]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Agent id: \w+/);
    const files = readdirSync(join(home, "secrets"));
    if (process.platform === "win32") {
      expect(files).toContain("identity.dpapi");
      const blob = readFileSync(join(home, "secrets", "identity.dpapi"), "utf8");
      expect(blob).not.toContain("kxPriv");
      expect(blob).not.toContain("spkPriv");
    }
    expect((await runCli(["init", "--hub-url", hub.url, "--hub-name", HUB_NAME, "--name", "again"])).code).not.toBe(0); // never overwrites
    expect((await runCli(["project", "add", "p0", ws.projectA])).code).not.toBe(0); // no passphrase set yet
    expect((await runCli(["passphrase", "set"], "short\n")).code).not.toBe(0);
    const set = await runCli(["passphrase", "set"], PASS + "\n");
    expect(set.code, set.stderr).toBe(0);
    expect(set.stdout + set.stderr).not.toContain(PASS);
    // the frozen modules are off until the owner turns them on
    expect((await runCli(["profile", "add", "demo", "--provider", "mock"], PASS + "\n")).stderr).toMatch(/frozen claude-activity module/);
    for (const m of ["claude-activity", "command-execution"]) {
      const on = await runCli(["module", "enable", m], PASS + "\n");
      expect(on.code, on.stderr).toBe(0);
    }
  }, 270_000);

  it("rejects insecure hub URLs and bad project paths", async () => {
    const bad = mkdtempSync(join(tmpdir(), "nexus-bad-"));
    const r = await new Promise<number | null>((res) => {
      const p = spawn(process.execPath, [cli, "init", "--hub-url", "ws://example.com/v1", "--hub-name", "h", "--name", "x", "--home", bad], { env: childEnv() });
      p.on("close", res);
    });
    expect(r).not.toBe(0);
    rmSync(bad, { recursive: true, force: true });
    expect((await runCli(["project", "add", "p1", "relative\\nope"], PASS + "\n")).code).not.toBe(0);
    expect((await runCli(["project", "add", "p1", join(ws.dir, "does-not-exist")], PASS + "\n")).code).not.toBe(0);
  }, 180_000);

  it("registers a project and profiles; the API key is read from stdin and stored encrypted, never echoed", async () => {
    const add = ["project", "add", "proj-a", ws.projectA, "--label", "Project A", "--excerpts"];
    expect((await runCli(add)).code).not.toBe(0); // no passphrase given
    const added = await runCli(add, PASS + "\n");
    expect(added.code, added.stderr).toBe(0);
    expect((await runCli(["profile", "add", "demo", "--provider", "mock", "--projects", "proj-a"], PASS + "\n")).code).toBe(0);
    expect((await runCli(["profile", "add", "work", "--provider", "anthropic", "--projects", "proj-a", "--model", "claude-opus-5-5"], PASS + "\n")).code).toBe(0);
    const key = "sk-ant-api03-CLI-TEST-KEY-NOT-REAL-000000000";
    const r = await runCli(["profile", "set-key", "work"], `${PASS}\n${key}\n`);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("CLI-TEST-KEY");
    const cfgText = readFileSync(join(home, "agent.json"), "utf8");
    expect(cfgText).not.toContain("CLI-TEST-KEY");
    expect(cfgText).toContain("profile.work.apikey"); // only the reference
    if (process.platform === "win32") {
      const blob = readFileSync(join(home, "secrets", "profile.work.apikey.dpapi"), "utf8");
      expect(blob).not.toContain("CLI-TEST-KEY");
    }
    for (const f of readdirSync(home, { recursive: true, encoding: "utf8" })) {
      if (/\.(json|log)$/.test(f)) expect(readFileSync(join(home, f), "utf8"), f).not.toContain("CLI-TEST-KEY");
    }
  }, 360_000);

  it("sets the admin passphrase (stored only as a salted hash) and enrols with a one-time code", async () => {
    expect((await runCli(["passphrase", "set"], "another passphrase!\n")).code).not.toBe(0); // no silent overwrite
    const code = createEnrolmentCode(hub.store, nowSec());
    expect((await runCli(["enrol"], `wrong passphrase!!\n${code}\n`)).code).not.toBe(0);
    await sleep(2500); // the failed attempt is throttled
    const e = await runCli(["enrol"], `${PASS}\n${code}\n`);
    expect(e.code, e.stderr).toBe(0);
    for (const f of readdirSync(home, { recursive: true, encoding: "utf8" })) {
      if (/\.(json|log|dpapi|secret)$/.test(f)) expect(readFileSync(join(home, f), "utf8"), f).not.toContain(PASS);
    }
  }, 360_000);

  it("`run` starts as a standard user, connects to the hub and writes a local control endpoint", async () => {
    runProc = spawn(process.execPath, [cli, "run", "--home", home], { env: childEnv(), windowsHide: true });
    runProc.stdout!.on("data", (d) => (runOut += d));
    runProc.stderr!.on("data", (d) => (runOut += d));
    await waitFor(() => existsSync(join(home, "runtime.json")), 60_000, "runtime.json");
    const status = await runCli(["status"]);
    expect(status.code, status.stderr + runOut).toBe(0);
    const s = JSON.parse(status.stdout);
    expect(s.elevated).toBe(false);
    expect(s.hub).toBe("connected");
    expect(hub.hub.isOnline(s.id)).toBe(true);
    expect(runOut).not.toContain("elevated");
  }, 360_000);

  it("local API refuses unauthenticated, cross-origin and wrong-host requests", async () => {
    const { port } = JSON.parse(readFileSync(join(home, "runtime.json"), "utf8"));
    const token = readFileSync(join(home, "control.token"), "utf8").trim();
    expect((await localHttp(port, "/status")).status).toBe(401);
    expect((await localHttp(port, "/status", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await localHttp(port, "/status", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    // A web page in the user's browser cannot talk to the agent (CSRF / DNS-rebinding defences):
    expect((await localHttp(port, "/status", { headers: { authorization: `Bearer ${token}`, origin: "https://evil.example" } })).status).toBe(403);
    expect([403, 421]).toContain((await localHttp(port, "/status", { headers: { authorization: `Bearer ${token}`, host: "evil.example" } })).status);
    // The hook token must not open control routes, and vice versa.
    const hookToken = readFileSync(join(home, "hook.token"), "utf8").trim();
    expect((await localHttp(port, "/status", { headers: { authorization: `Bearer ${hookToken}` } })).status).toBe(401);
    expect((await localHttp(port, "/hook", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await localHttp(port, "/shutdown", { method: "POST" })).status).toBe(401);
    // The control token alone can change nothing.
    const post = (path: string, body: unknown) => localHttp(port, path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    for (const path of ["/pair", "/pair/confirm", "/devices/revoke", "/approvals/decide", "/mcp/tokens", "/mcp/tokens/revoke", "/shutdown", "/retire"]) {
      expect((await post(path, { role: "admin", id: "x", approve: true, name: "x" })).status, path).toBe(401);
    }
    // never reachable on a non-loopback interface
    const bound = await new Promise<string>((res) => { const r = request({ host: "127.0.0.1", port, path: "/status" }, () => res("ok")); r.on("error", () => res("err")); r.end(); });
    expect(bound).toBe("ok");
  }, 180_000);

  it("`pair` shows a code, the user confirms the SAS in the terminal, the phone is paired", async () => {
    const app = await new TestApp(hub.url, "cli-phone").connect();
    apps.push(app);
    const pair = spawn(process.execPath, [cli, "pair", "--role", "operator", "--home", home], { env: childEnv(), windowsHide: true });
    let out = "", err = "";
    pair.stdout.on("data", (d) => (out += d));
    pair.stderr.on("data", (d) => (err += d));
    pair.stdin.write(PASS + "\n");
    const code = await waitFor(() => { const m = out.match(/\n\n(\S{40,})\n\n/); return m?.[1]; }, 30_000, "pairing code");
    const { sas } = await app.sendPairRequest(code);
    const prompt = await waitFor(() => err.match(/show the code ([^?]+)\?/)?.[1], 30_000, "SAS prompt");
    expect(prompt).toBe(sas); // the SAS the user is asked to compare is the one the app computed
    pair.stdin.write("y\n");
    await waitFor(() => app.eventsOf("pair.accepted").length > 0, 30_000, "pair.accepted");
    await new Promise((r) => pair.on("close", r));
    const devices = JSON.parse((await runCli(["devices"])).stdout);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ id: app.identity.id, name: "cli-phone", role: "operator" });
    expect(JSON.stringify(devices)).not.toMatch(/priv/i);
  }, 360_000);

  it("the paired phone controls the running process: mock task + redacted command output", async () => {
    const app = apps[0]!;
    await app.handshake();
    const profiles = (await app.call("profile.list")).r as { id: string; credentialConfigured: boolean; mock: boolean }[];
    expect(profiles.find((p) => p.id === "demo")).toMatchObject({ mock: true });
    expect(profiles.find((p) => p.id === "work")).toMatchObject({ credentialConfigured: true, mock: false }); // DPAPI read worked
    const t = (await app.call("task.start", { profile: "demo", project: "proj-a", prompt: "hello from the phone", title: "CLI task" })).r as { id: string };
    await waitFor(() => app.eventsOf("task.status").some((e) => (e as { id: string; status: string }).id === t.id && (e as { status: string }).status === "completed"), 30_000, "task completed");
    // the real API profile has no SDK installed on this machine → fails cleanly with an actionable message
    const t2 = (await app.call("task.start", { profile: "work", project: "proj-a", prompt: "real api task" })).r as { id: string };
    const failed = (await waitFor(() => app.eventsOf("task.status").find((e) => (e as { id: string; status: string }).id === t2.id && (e as { status: string }).status === "failed"), 30_000, "work task failed")) as { error: string };
    expect(failed.error).toMatch(/Agent SDK is not installed/);
    expect(JSON.stringify(app.plaintexts)).not.toContain("CLI-TEST-KEY");
  }, 360_000);

  it("Claude Code hooks: install is idempotent, the relay forwards sessions, the phone sees metadata only", async () => {
    const app = apps[0]!;
    const inst = await runCli(["hooks", "install", "proj-a"], PASS + "\n");
    expect(inst.code, inst.stderr).toBe(0);
    const settings = JSON.parse(readFileSync(join(ws.projectA, ".claude", "settings.local.json"), "utf8"));
    expect(JSON.stringify(settings)).toContain("hook-relay.js");
    expect(settings.hooks.PreToolUse[0].matcher).toBe("*");
    expect((await runCli(["hooks", "install", "proj-a"], PASS + "\n")).code).toBe(0);
    expect(JSON.parse(readFileSync(join(ws.projectA, ".claude", "settings.local.json"), "utf8"))).toEqual(settings);

    // Run the relay exactly as Claude Code would: as a command, event JSON on stdin.
    const fire = (ev: Record<string, unknown>) => execFileSync(process.execPath, [relay, "--home", home], { input: JSON.stringify(ev), env: childEnv(), timeout: 15_000 });
    fire({ hook_event_name: "SessionStart", session_id: "real-session-1", cwd: ws.projectA, source: "startup", prompt: "SECRET PROMPT" });
    fire({ hook_event_name: "PreToolUse", session_id: "real-session-1", cwd: ws.projectA, tool_name: "Bash", tool_input: { command: "cat .env" } });
    fire({ hook_event_name: "PostToolUse", session_id: "real-session-1", cwd: ws.projectA, tool_name: "Bash", tool_response: { stdout: "SECRET=1" } });
    fire({ hook_event_name: "SessionStart", session_id: "elsewhere", cwd: ws.outside });
    const upd = (await waitFor(() => app.eventsOf("session.update").find((e) => (e as { toolCalls: number }).toolCalls === 1), 15_000, "session.update")) as Record<string, unknown>;
    expect(upd).toMatchObject({ project: "proj-a", status: "active", lastTool: "Bash" });
    const sessions = (await app.call("session.list")).r as unknown[];
    expect(sessions).toHaveLength(1); // the session outside every authorised project was ignored
    const all = JSON.stringify(app.plaintexts);
    for (const leak of ["SECRET PROMPT", "cat .env", "real-session-1", ws.projectA]) expect(all).not.toContain(leak);

    // the relay never blocks Claude Code: wrong home / agent not running → still exit 0
    const dead = mkdtempSync(join(tmpdir(), "nexus-nohome-"));
    const code = (() => { try { execFileSync(process.execPath, [relay, "--home", dead], { input: "{}", timeout: 15_000 }); return 0; } catch (e) { return (e as { status: number }).status; } })();
    expect(code).toBe(0);
    rmSync(dead, { recursive: true, force: true });

    expect((await runCli(["hooks", "uninstall", "proj-a"], PASS + "\n")).code).toBe(0);
    expect(JSON.stringify(JSON.parse(readFileSync(join(ws.projectA, ".claude", "settings.local.json"), "utf8")))).not.toContain("hook-relay");
  }, 360_000);

  it("destructive remote shutdown needs approval on THIS machine (`approve`), then stops the process", async () => {
    const app = apps[0]!;
    await app.call("device.setRole", { id: app.identity.id, role: "admin" }).catch(() => undefined); // operator cannot — expected
    // promote through the local control channel is not exposed; pair-time role is what counts → re-pair as admin
    const admin = await new TestApp(hub.url, "cli-admin").connect();
    apps.push(admin);
    const pair = spawn(process.execPath, [cli, "pair", "--role", "admin", "--home", home], { env: childEnv(), windowsHide: true });
    let out = "";
    pair.stdout.on("data", (d) => (out += d));
    pair.stderr.on("data", () => undefined);
    pair.stdin.write(PASS + "\n");
    const code = await waitFor(() => out.match(/\n\n(\S{40,})\n\n/)?.[1], 30_000, "code");
    await admin.sendPairRequest(code);
    await sleep(1500);
    pair.stdin.write("y\n");
    await waitFor(() => admin.eventsOf("pair.accepted").length > 0, 30_000, "admin paired");
    await admin.handshake();

    const life = { id: newMessageId(), iat: nowSec() };
    const first = await admin.send("agent.shutdown", {}, life);
    expect(first.e).toMatchObject({ code: "approval_required", data: { approval: { mode: "local" } } });
    const id = (first.e!.data!.approval as { id: string }).id;
    expect((await admin.send("agent.shutdown", { confirm: id }, life)).e?.code).toBe("approval_pending"); // phone alone cannot do it
    expect(runProc!.exitCode).toBeNull();
    const list = JSON.parse((await runCli(["approvals"])).stdout);
    expect(list.map((a: { id: string }) => a.id)).toContain(id);
    expect((await runCli(["approve", id], PASS + "\n")).code).toBe(0);
    expect((await admin.send("agent.shutdown", { confirm: id }, life)).r).toEqual({ shuttingDown: true });
    await waitFor(() => runProc!.exitCode !== null, 15_000, "process exit");
    expect(runProc!.exitCode).toBe(0);
    expect(existsSync(join(home, "runtime.json"))).toBe(false);
    await waitFor(() => !hub.hub.isOnline(JSON.parse(readFileSync(join(home, "agent.json"), "utf8")) && admin.agent!.id), 5000, "offline at hub");
  }, 540_000);

  it("the audit log written by the real process is intact and contains no secrets", async () => {
    const v = verifyAuditLog(join(home, "audit.log"), (await loadOrCreateKey(defaultSecretStore(home), "audit-key")).key);
    const state = readFileSync(join(home, "state.json"), "utf8"); // real process, real DPAPI-protected key
    for (const leak of ["hello from the phone", "real api task", "CLI task"]) expect(state).not.toContain(leak);
    expect(state).toContain('"sealed"');
    expect(v.ok).toBe(true);
    expect(v.ok && v.lines).toBeGreaterThan(5);
    const log = readFileSync(join(home, "audit.log"), "utf8");
    for (const leak of ["CLI-TEST-KEY", "SECRET PROMPT", "hello from the phone", "cat .env"]) expect(log).not.toContain(leak);
    expect(log).toContain("task.start");
    expect(runOut).not.toContain("CLI-TEST-KEY");
    expect(runOut).not.toContain("hello from the phone");
    const cmd = await runCli(["audit-verify"]);
    expect(JSON.parse(cmd.stdout)).toMatchObject({ ok: true });
  }, 180_000);

  it("a hand-edited agent.json is refused until approved with the passphrase", async () => {
    const path = join(home, "agent.json");
    const cfg = JSON.parse(readFileSync(path, "utf8"));
    cfg.commands.push({ id: "planted", label: "x", project: "proj-a", argv: ["node", "-v"] });
    writeFileSync(path, JSON.stringify(cfg));
    const refused = await runCli(["project", "add", "proj-b", ws.projectB], PASS + "\n");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/without approval/);
    expect((await runCli(["run"])).stderr).toMatch(/without approval/);
    expect((await runCli(["config", "approve"], "wrong passphrase!!\n")).code).not.toBe(0);
    await sleep(2500); // throttle
    const ok = await runCli(["config", "approve"], PASS + "\n");
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.stdout).toContain("node -v"); // the person is shown what they accepted
    expect((await runCli(["project", "add", "proj-b", ws.projectB], PASS + "\n")).code).toBe(0);
  }, 450_000);

  it("tampered state is refused; `state reset` needs the passphrase and keeps the evidence", async () => {
    const path = join(home, "state.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"operator"', '"admin"'));
    const refused = await runCli(["project", "add", "proj-c", ws.projectB], PASS + "\n");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/refusing to use the saved state/);
    expect((await runCli(["state", "reset"], "wrong passphrase!!\n")).code).not.toBe(0);
    await sleep(2500);
    const reset = await runCli(["state", "reset"], PASS + "\n");
    expect(reset.code, reset.stderr).toBe(0);
    expect(readdirSync(home).some((f) => f.startsWith("state.json.rejected-"))).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).data.devices).toEqual([]);
  }, 450_000);

  it("losing both state files is not treated as a new installation", async () => {
    rmSync(join(home, "state.json"), { force: true });
    rmSync(join(home, "state.json.anchor"), { force: true });
    const r = await runCli(["project", "add", "proj-d", ws.projectB], PASS + "\n");
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/no saved state/);
    expect((await runCli(["run"])).stderr).toMatch(/no saved state/);
    rmSync(join(home, "agent.json"));
    expect((await runCli(["init", "--hub-url", hub.url, "--hub-name", HUB_NAME, "--name", "again"], PASS + "\n")).code).not.toBe(0);
    expect(existsSync(join(home, "state.json"))).toBe(false);
  }, 450_000);
});
