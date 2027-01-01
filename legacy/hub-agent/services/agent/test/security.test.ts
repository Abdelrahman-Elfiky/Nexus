import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Agent, ElevatedError } from "../src/agent.js";
import { defaultConfig, validateConfig } from "../src/config.js";
import { CommandPolicy } from "../src/exec/commands.js";
import { isElevated } from "../src/privilege.js";
import { ApprovalManager } from "../src/security/approvals.js";
import { AccessError, ProjectGuard, validateRelativePath } from "../src/security/paths.js";
import { REDACTED, redactString, redactValue, safeText } from "../src/security/redact.js";
import { roleAtLeast } from "../src/security/roles.js";
import { DpapiSecretStore, EnvSecretStore, FileSecretStore, MemorySecretStore } from "../src/secrets.js";
import { generateIdentity } from "@nexus/protocol";
import { baseConfig, makeWorkspace, type Workspace } from "./helpers.js";

let ws: Workspace;
let guard: ProjectGuard;
beforeAll(() => {
  ws = makeWorkspace();
  guard = new ProjectGuard([
    { id: "proj-a", label: "A", path: ws.projectA, excerpts: true },
    { id: "proj-b", label: "B", path: ws.projectB },
  ]);
});
afterAll(() => ws.cleanup());

const code = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (e) {
    return (e as AccessError).code ?? "error";
  }
};

describe("project allowlist and path guard", () => {
  it("allows normal project-relative paths", () => {
    expect(guard.resolve("proj-a", "src/app.ts").rel).toBe("src/app.ts");
    expect(guard.resolve("proj-a", "src\\app.ts").rel).toBe("src/app.ts");
    expect(guard.resolve("proj-a", "").rel).toBe("");
    // Strict by design: any ".." segment is refused, even one that would stay inside the project.
    expect(code(() => guard.resolve("proj-a", "./src/../README.md"))).toBe("forbidden");
  });

  it.each([
    ["../outside/secret.txt", "forbidden"],
    ["src/../../outside/secret.txt", "forbidden"],
    ["..\\outside\\secret.txt", "forbidden"],
    ["/etc/passwd", "forbidden"],
    ["C:\\Windows\\win.ini", "forbidden"],
    ["c:/Windows/win.ini", "forbidden"],
    ["\\\\server\\share\\x", "forbidden"],
    ["//server/share", "forbidden"],
    ["README.md:secret", "forbidden"],
    ["README.md::$DATA", "forbidden"],
    ["README.md.", "forbidden"],
    ["README.md ", "forbidden"],
    ["NUL", "forbidden"],
    ["src/con.txt", "forbidden"],
    ["PROGRA~1", "forbidden"],
    ["src/*.ts", "invalid"],
    ["a\u0000b", "invalid"],
    ["x".repeat(2000), "invalid"],
  ])("refuses %j (%s)", (p, expected) => {
    expect(code(() => guard.resolve("proj-a", p))).toBe(expected);
  });

  it("refuses non-string paths and unknown projects", () => {
    expect(code(() => guard.resolve("proj-a", 42))).toBe("invalid");
    expect(code(() => guard.resolve("proj-z", "README.md"))).toBe("not_found");
    expect(code(() => guard.resolve(undefined, "README.md"))).toBe("not_found");
  });

  it("refuses symlink / junction escapes, also for files below the link", () => {
    expect(code(() => guard.resolve("proj-a", "escape"))).toBe("forbidden");
    expect(code(() => guard.resolve("proj-a", "escape/secret.txt"))).toBe("forbidden");
    expect(code(() => guard.resolve("proj-a", "escape/does-not-exist/x"))).toBe("forbidden");
    expect(code(() => guard.readExcerpt("proj-a", "escape/secret.txt"))).toBe("forbidden");
  });

  it("blocks secret files and folders even inside the project (any case)", () => {
    for (const p of [".env", ".ENV", ".env.local", ".git/config", ".GIT/config", "id_rsa", "server.pem", "keys/server.KEY", ".npmrc", "credentials.json", ".claude/settings.local.json", ".ssh/known_hosts"]) {
      expect(code(() => guard.resolve("proj-a", p)), p).toBe("forbidden");
    }
  });

  it("listDir hides secrets and links that leave the project", () => {
    const names = guard.listDir("proj-a", "").map((e) => e.name);
    expect(names).toContain("README.md");
    expect(names).toContain("src");
    expect(names).not.toContain(".env");
    expect(names).not.toContain(".git");
    expect(names).not.toContain("escape");
  });

  it("excerpts: only when enabled, text only, redacted, size capped", () => {
    const ex = guard.readExcerpt("proj-a", "README.md", 4096);
    expect(ex.text).toContain("# Project A");
    expect(ex.text).not.toContain("THISISASECRETKEYVALUE");
    expect(ex.text).toContain(REDACTED);
    expect(guard.readExcerpt("proj-a", "README.md", 5).truncated).toBe(true);
    expect(code(() => guard.readExcerpt("proj-a", "bin.dat"))).toBe("forbidden");
    expect(code(() => guard.readExcerpt("proj-b", "notes.txt"))).toBe("forbidden");
    expect(code(() => guard.readExcerpt("proj-a", "src"))).toBe("not_found");
  });

  it("maps absolute paths to the most specific project (for hook events)", () => {
    expect(guard.projectForPath(join(ws.projectA, "src"))?.id).toBe("proj-a");
    expect(guard.projectForPath(ws.outside)).toBeUndefined();
    expect(guard.projectForPath(join(ws.projectA, "escape"))).toBeUndefined();
  });

  it("validates project registration", () => {
    expect(() => new ProjectGuard([{ id: "Bad Id", label: "x", path: ws.projectA }])).toThrow();
    expect(() => new ProjectGuard([{ id: "rel", label: "x", path: "relative/path" }])).toThrow();
    expect(() => new ProjectGuard([{ id: "missing", label: "x", path: join(ws.dir, "nope") }])).toThrow();
    expect(validateRelativePath("a/./b//c")).toEqual(["a", "b", "c"]);
  });
});

describe("redaction", () => {
  const secrets = [
    "sk-ant-api03-abcdefghijklmnop_QRSTUV-1234",
    "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    "AKIAIOSFODNN7EXAMPLE",
    "AIzaSyA1234567890abcdefghijklmnopqrstuv",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
    "xoxb-1234567890-abcdefghij",
    "sk_live_abcdefghijklmnop1234",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----",
    "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  ];
  it.each(secrets)("removes %s", (s) => {
    const out = redactString(`before ${s} after`);
    expect(out).not.toContain(s.slice(8, 24));
    expect(out).toContain("before");
  });

  it("handles assignments, bearer headers and URL credentials but keeps normal text", () => {
    expect(redactString("password=hunter2hunter")).toBe(`password=${REDACTED}`);
    expect(redactString('"api_key": "abcd1234efgh"')).toContain(REDACTED);
    expect(redactString("DB_PASSWORD: s3cr3t!value")).toContain(REDACTED);
    expect(redactString("Authorization: Bearer abcdefghijklmnopqrstuvwxyz")).not.toContain("abcdefghijklmnop");
    expect(redactString("curl -H 'X: Bearer abcdefghijklmnopqrstuvwxyz'")).toContain(`Bearer ${REDACTED}`);
    expect(redactString("https://bob:pa55word@example.com/x")).toBe(`https://bob:${REDACTED}@example.com/x`);
    expect(redactString("Build finished in 3.2s, 41 tests passed")).toBe("Build finished in 3.2s, 41 tests passed");
  });

  it("deep-redacts values and secret-named keys", () => {
    const v = redactValue({ ok: "fine", apiKey: "plainvalue", nested: [{ token: "t0k3n" }, "sk-ant-api03-xxxxxxxxxxxxxxxx"], n: 5, password: true });
    expect(v).toEqual({ ok: "fine", apiKey: REDACTED, nested: [{ token: REDACTED }, REDACTED], n: 5, password: true });
    expect(redactValue({ dbPassword: "x1", clientSecret: "x2", "api-token": "x3", x_api_key: "x4", maxTokens: "kept", usage: { inputTokens: 5 } })).toEqual(
      { dbPassword: REDACTED, clientSecret: REDACTED, "api-token": REDACTED, x_api_key: REDACTED, maxTokens: "kept", usage: { inputTokens: 5 } });
    expect(safeText("a".repeat(500), 10)).toHaveLength(10);
  });
});

describe("redaction cost", () => {
  // Outbound strings can be long and partly attacker-influenced; a quadratic pattern would freeze the agent.
  it.each(["x", "a-", "a.", "a+", "A1/", "eyJ-", "token "])("stays fast on 200 KB of %j", (unit) => {
    const s = unit.repeat(Math.ceil(200_000 / unit.length));
    const t0 = Date.now();
    redactString(s);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

/** One command; the id and expiry are part of what an approval is bound to. */
const cmd = (principal: string, method: string, params: Record<string, unknown>) => ({ commandId: "c1", principal, method, params, exp: 4_000_000_000 });

describe("roles and approvals", () => {
  it("orders roles", () => {
    expect(roleAtLeast("admin", "operator")).toBe(true);
    expect(roleAtLeast("viewer", "operator")).toBe(false);
  });

  it("binds an approval to command id + device + method + exact params, single use", () => {
    const m = new ApprovalManager();
    const a = m.request(cmd("dev1", "command.run", { id: "clean" }), "Delete build", "paired");
    m.decide(a.id, true);
    expect(m.consume(cmd("dev2", "command.run", { id: "clean" }), a.id).ok).toBe(false);
    expect(m.consume(cmd("dev1", "command.run", { id: "other" }), a.id).ok).toBe(false);
    expect(m.consume(cmd("dev1", "agent.shutdown", { id: "clean" }), a.id).ok).toBe(false);
    expect(m.consume(cmd("dev1", "command.run", { id: "clean", confirm: a.id }), a.id).ok).toBe(true);
    expect(m.consume(cmd("dev1", "command.run", { id: "clean" }), a.id)).toMatchObject({ ok: false, code: "approval_invalid" });
  });

  it("expires approvals", () => {
    let now = 1_000_000;
    const m = new ApprovalManager(() => now, 1000);
    const a = m.request(cmd("d", "x.y", {}), "s", "paired");
    m.decide(a.id, true);
    now += 1001;
    expect(m.consume(cmd("d", "x.y", {}), a.id)).toMatchObject({ ok: false, code: "approval_expired" });
  });

  it("local approvals wait for a decision on the agent machine", () => {
    const m = new ApprovalManager();
    const a = m.request(cmd("d", "agent.shutdown", {}), "Shut down", "local");
    expect(m.consume(cmd("d", "agent.shutdown", {}), a.id)).toMatchObject({ ok: false, code: "approval_pending" });
    m.decide(a.id, true);
    expect(m.consume(cmd("d", "agent.shutdown", {}), a.id).ok).toBe(true);
    const b = m.request(cmd("d", "agent.shutdown", {}), "Shut down", "local");
    m.decide(b.id, false);
    expect(m.consume(cmd("d", "agent.shutdown", {}), b.id)).toMatchObject({ ok: false, code: "approval_denied" });
    expect(() => m.decide(b.id, true)).toThrow();
  });
});

describe("command policy (no remote shell)", () => {
  const cfg = () => baseConfig("ws://127.0.0.1:1/v1", ws);
  it("runs only declared commands, without a shell, with a scrubbed environment and redacted output", async () => {
    const policy = new CommandPolicy(cfg().commands, guard);
    expect(() => policy.get("rm -rf /")).toThrow();
    process.env.NEXUS_TEST_SECRET = "agent-env-secret";
    try {
      const spec = policy.get("hello");
      const r = await policy.run(spec, policy.buildArgv(spec, undefined));
      expect(r.exitCode).toBe(0);
      expect(r.tail).toContain("hello no-secret"); // agent env var did not reach the child
      expect(r.tail).not.toContain("LEAKEDINOUTPUT");
      expect(r.tail).toContain(REDACTED);
    } finally {
      delete process.env.NEXUS_TEST_SECRET;
    }
  });

  it("validates extra arguments strictly", async () => {
    const policy = new CommandPolicy(cfg().commands, guard);
    const echo = policy.get("echo");
    expect(policy.buildArgv(echo, ["abc", "x1"]).slice(-2)).toEqual(["abc", "x1"]);
    expect(() => policy.buildArgv(echo, ["a", "b", "c"])).toThrow(/at most 2/);
    expect(() => policy.buildArgv(echo, ["--inject"])).toThrow();
    expect(() => policy.buildArgv(echo, ["a;rm"])).toThrow();
    expect(() => policy.buildArgv(echo, ["a b"])).toThrow();
    expect(() => policy.buildArgv(echo, "abc")).toThrow();
    expect(() => policy.buildArgv(policy.get("hello"), ["x"])).toThrow(/at most 0/);
    // Arguments really reach the program (git validates the ref names it is given).
    expect((await policy.run(echo, policy.buildArgv(echo, ["abc"]))).exitCode).toBe(0);
  });

  it("never lets a shell or interpreter take caller arguments", () => {
    const policy = new CommandPolicy([{ id: "sh", label: "x", project: "proj-a", argv: ["powershell.exe", "-Command"], maxArgs: 1, argPattern: ".*" }], guard);
    expect(() => policy.buildArgv(policy.get("sh"), ["Get-ChildItem"])).toThrow(/shells and interpreters/);
  });

  it("enforces the timeout", async () => {
    const policy = new CommandPolicy([{ id: "slow", label: "x", project: "proj-b", argv: [process.execPath, "-e", "setTimeout(()=>{},10000)"], timeoutSec: 1 }], guard);
    const spec = policy.get("slow");
    const r = await policy.run(spec, policy.buildArgv(spec, []));
    expect(r.exitCode).not.toBe(0);
    expect(r.tail).toBeUndefined(); // proj-b has no excerpts
    expect(r.durationMs).toBeLessThan(5000);
  });
});

describe("standard user rights", () => {
  it("this test run is not elevated (real check on this machine)", () => {
    expect(isElevated()).toBe(false);
  });

  it("the agent refuses to start elevated unless explicitly allowed", async () => {
    const a = new Agent({ config: validateConfig(defaultConfig("x", "ws://127.0.0.1:1/v1", "h")), identity: generateIdentity(), secrets: new MemorySecretStore(), statePath: null, auditPath: null, elevatedCheck: () => true, reconnect: false });
    await expect(a.start()).rejects.toBeInstanceOf(ElevatedError);
  });
});

describe("secret stores", () => {
  it("memory and 0600 file stores round-trip and validate references", async () => {
    const m = new MemorySecretStore();
    await m.set("profile.a.apikey", "k1");
    expect(await m.get("profile.a.apikey")).toBe("k1");
    expect([await m.has("profile.a.apikey"), await m.has("profile.b.apikey")]).toEqual([true, false]);
    await expect(m.set("../evil", "x")).rejects.toThrow();
    const dir = mkdtempSync(join(tmpdir(), "nexus-sec-"));
    const f = new FileSecretStore(dir);
    await f.set("k", "v");
    expect(await f.get("k")).toBe("v");
    expect(await f.has("k")).toBe(true);
    if (process.platform !== "win32") expect(statSync(join(dir, "k.secret")).mode & 0o777).toBe(0o600);
    await f.delete("k");
    expect(await f.get("k")).toBeUndefined();
  });

  it("env store reads container secrets and falls back", async () => {
    const s = new EnvSecretStore(new MemorySecretStore(), { NEXUS_SECRET_PROFILE_A_APIKEY: "from-env" }, join(tmpdir(), "none"));
    expect(await s.get("profile.a.apikey")).toBe("from-env");
    expect(await s.get("other")).toBeUndefined();
  });

  it.runIf(process.platform === "win32")("Windows DPAPI store encrypts at rest and decrypts for this user (real DPAPI)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nexus-dpapi-"));
    const s = new DpapiSecretStore(dir);
    await s.set("profile.x.apikey", "sk-ant-api03-DPAPI-ROUNDTRIP-TEST");
    const onDisk = readFileSync(join(dir, "profile.x.apikey.dpapi"), "utf8");
    expect(onDisk).not.toContain("DPAPI-ROUNDTRIP");
    expect(Buffer.from(onDisk, "base64").toString("utf8")).not.toContain("DPAPI-ROUNDTRIP");
    expect(await s.get("profile.x.apikey")).toBe("sk-ant-api03-DPAPI-ROUNDTRIP-TEST");
    expect(existsSync(join(dir, "profile.x.apikey.secret"))).toBe(false);
  }, 60_000);
});

describe("config validation", () => {
  it("rejects unsafe or inconsistent configs", () => {
    const ok = baseConfig("ws://127.0.0.1:1/v1", ws);
    expect(() => validateConfig(ok)).not.toThrow();
    expect(() => validateConfig({ ...ok, hub: { url: "ws://example.com/v1", name: "h" } })).toThrow(/wss/);
    expect(() => validateConfig({ ...ok, profiles: [{ id: "p", label: "p", provider: "anthropic", projects: [] }] })).toThrow(/credentialRef/);
    expect(() => validateConfig({ ...ok, profiles: [{ id: "p", label: "p", provider: "mock", projects: ["nope"] }] })).toThrow(/unknown project/);
    expect(() => validateConfig({ ...ok, commands: [{ id: "c", label: "c", project: "proj-a", argv: ["x"], maxArgs: 1 }] })).toThrow(/argPattern/);
  });
});
