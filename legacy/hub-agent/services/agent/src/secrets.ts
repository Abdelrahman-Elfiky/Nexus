import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, writeFileAtomic } from "./util/fsx.js";

/**
 * Credential storage on the agent machine (docs/claude-integration.md §2).
 * Secrets are addressed by reference; nothing in the protocol can read or write them.
 */
export interface SecretStore {
  readonly kind: string;
  get(ref: string): Promise<string | undefined>;
  /** Whether a secret exists, WITHOUT decrypting it (cheap; used to report "credential configured"). */
  has(ref: string): Promise<boolean>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
}

const REF_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
function checkRef(ref: string): void {
  if (!REF_RE.test(ref)) throw new Error(`invalid secret reference: ${ref}`);
}

export class MemorySecretStore implements SecretStore {
  readonly kind = "memory";
  private readonly m = new Map<string, string>();
  async get(ref: string) { checkRef(ref); return this.m.get(ref); }
  async set(ref: string, value: string) { checkRef(ref); this.m.set(ref, value); }
  async has(ref: string) { checkRef(ref); return this.m.has(ref); }
  async delete(ref: string) { this.m.delete(ref); }
}

/**
 * Plain files with mode 0600 in a 0700 directory. For Linux servers and containers (where the
 * volume is the user's isolated environment) and, for now, macOS (Keychain backend is planned but
 * needs a Mac to implement and test — see docs/agent.md).
 */
export class FileSecretStore implements SecretStore {
  readonly kind: string = "file-0600";
  constructor(protected readonly dir: string) {}
  protected path(ref: string) { checkRef(ref); return join(this.dir, `${ref}.secret`); }
  async get(ref: string) {
    const p = this.path(ref);
    return existsSync(p) ? readFileSync(p, "utf8") : undefined;
  }
  async set(ref: string, value: string) {
    ensurePrivateDir(this.dir);
    writeFileAtomic(this.path(ref), value);
  }
  async has(ref: string) { return existsSync(this.path(ref)); }
  async delete(ref: string) { rmSync(this.path(ref), { force: true }); }
}

function powershell(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 },
      (err, stdout) => (err ? reject(new Error(`DPAPI call failed: ${err.message.split("\n")[0]}`)) : resolve(stdout.trim())),
    );
    // Secret material goes through stdin, never the command line (visible to other processes).
    child.stdin?.end(input);
  });
}

const PROTECT = "Add-Type -AssemblyName System.Security; $i=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($i); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
const UNPROTECT = "Add-Type -AssemblyName System.Security; $i=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($i); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";

/** Values this process already decrypted, by file and exact ciphertext. Each DPAPI call costs a PowerShell start. */
const unprotected = new Map<string, { blob: string; value: string }>();

/** Windows: files encrypted with DPAPI (CurrentUser scope) — only this Windows user can decrypt them. */
export class DpapiSecretStore extends FileSecretStore {
  override readonly kind = "windows-dpapi";
  protected override path(ref: string) { checkRef(ref); return join(this.dir, `${ref}.dpapi`); }
  override async get(ref: string) {
    const p = this.path(ref);
    if (!existsSync(p)) return undefined;
    const blob = readFileSync(p, "utf8");
    const cached = unprotected.get(p);
    if (cached?.blob === blob) return cached.value;
    const value = Buffer.from(await powershell(UNPROTECT, blob), "base64").toString("utf8");
    unprotected.set(p, { blob, value });
    return value;
  }
  override async set(ref: string, value: string) {
    const blob = await powershell(PROTECT, Buffer.from(value, "utf8").toString("base64"));
    ensurePrivateDir(this.dir);
    writeFileAtomic(this.path(ref), blob);
    unprotected.set(this.path(ref), { blob, value });
  }
}

/**
 * Read-only store for containers: `NEXUS_SECRET_<REF>` environment variables or files in
 * `/run/secrets/nexus_<ref>` (Docker/Kubernetes secrets). Writes go to the fallback store.
 */
export class EnvSecretStore implements SecretStore {
  readonly kind = "env+fallback";
  constructor(private readonly fallback: SecretStore, private readonly env: NodeJS.ProcessEnv = process.env, private readonly secretsDir = "/run/secrets") {}
  async get(ref: string) {
    checkRef(ref);
    const v = this.env[`NEXUS_SECRET_${ref.toUpperCase().replace(/[.-]/g, "_")}`];
    if (v) return v;
    const f = join(this.secretsDir, `nexus_${ref}`);
    if (existsSync(f)) return readFileSync(f, "utf8").trim();
    return this.fallback.get(ref);
  }
  async has(ref: string) {
    checkRef(ref);
    if (this.env[`NEXUS_SECRET_${ref.toUpperCase().replace(/[.-]/g, "_")}`]) return true;
    return existsSync(join(this.secretsDir, `nexus_${ref}`)) || this.fallback.has(ref);
  }
  set(ref: string, value: string) { return this.fallback.set(ref, value); }
  delete(ref: string) { return this.fallback.delete(ref); }
}

export function defaultSecretStore(home: string): SecretStore {
  const dir = join(home, "secrets");
  if (process.platform === "win32") return new DpapiSecretStore(dir);
  return new EnvSecretStore(new FileSecretStore(dir));
}
