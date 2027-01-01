import type { Grant, ReplayGuardState } from "@nexus/protocol";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { hmacHex, loadOrCreateKey } from "./security/at-rest.js";
import type { SecretStore } from "./secrets.js";
import { canonicalJson } from "./util/canonical.js";
import type { CommandRecord } from "./security/command-gate.js";
import type { Role } from "./security/roles.js";
import type { McpTokenRecord } from "./security/mcp-tokens.js";
import { readJsonFile, writeJsonAtomic } from "./util/fsx.js";

export interface DeviceRecord {
  id: string;
  spk: string;
  kpk: string;
  name: string;
  platform: string;
  role: Role;
  pairedAt: number;
  lastSeen?: number;
}

export interface StateFile {
  v: 1;
  devices: DeviceRecord[];
  /** Revoked device ids are remembered so a revoked key can never be re-paired silently. */
  revoked: { id: string; at: number }[];
  replay: ReplayGuardState;
  tasks: unknown[];
  /** Command ids already accepted, with their expiry. */
  commands?: Record<string, CommandRecord>;
  mcpTokens?: McpTokenRecord[];
  grants?: Grant[];
  adminThrottle?: { fails: number; until: number };
  /** Per local day, per profile: aggregated cost/tokens (no text content). */
  usage?: Record<string, Record<string, { tasks: number; costUsd: number; inputTokens: number; outputTokens: number }>>;
}

/**
 * Persistent agent state (paired devices, replay guard, tokens, grants, task history).
 *
 * The file is authenticated with HMAC-SHA256 under a key in the OS secret store, and numbered; a second
 * file remembers the highest number. So an edit, a damaged file, a deleted file or an older copy put
 * back is detected, and the agent then refuses to start. It does NOT stop software running as the same
 * user, which can read the key, or put back older copies of both files (docs/security-p1s.md).
 */
export class StateStore {
  data: StateFile = empty();
  private key: Buffer | undefined;
  private seq = 0;

  constructor(private readonly path: string | null) {}

  /** Verifies and loads the file. Must be called before anything is saved. Never repairs silently. */
  open(key: Buffer, create = false): this {
    if (!this.path) return this;
    const anchorPath = `${this.path}.anchor`;
    const anchor = existsSync(anchorPath) ? this.verified(anchorPath, "anchor", key) : undefined;
    if (!existsSync(this.path)) {
      if (anchor) throw new StateIntegrityError("the state file is missing");
      // Losing both files is not a new installation. Only `init` and `state reset` create state.
      if (!create) throw new StateIntegrityError("there is no saved state (new installations are created by init; otherwise run state reset)");
    } else {
      const file = this.verified(this.path, "state", key);
      // The anchor is written after the state, so a crash in between leaves the state one AHEAD.
      if (!anchor && file.seq !== 1) throw new StateIntegrityError("the state anchor is missing");
      if (anchor && file.seq < anchor.seq) throw new StateIntegrityError("the state file is older than the last one written (rollback)");
      this.data = file.data as StateFile;
      this.seq = file.seq;
    }
    this.key = key;
    return this;
  }

  private verified(path: string, kind: "state" | "anchor", key: Buffer): { seq: number; data: unknown } {
    let f: { seq?: unknown; mac?: unknown; data?: unknown };
    try {
      f = readJsonFile<typeof f>(path, {});
    } catch {
      throw new StateIntegrityError(`the ${kind} file is damaged`);
    }
    const bad = () => new StateIntegrityError(`the ${kind} file failed its integrity check`);
    if (!f || typeof f.seq !== "number" || typeof f.mac !== "string") throw bad();
    const expected = Buffer.from(mac(key, kind, f.seq, f.data ?? null), "hex");
    const got = Buffer.from(f.mac, "hex");
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) throw bad();
    return { seq: f.seq, data: f.data };
  }

  save(): void {
    if (!this.path) return;
    if (!this.key) throw new Error("state saved before it was opened");
    const data = JSON.parse(JSON.stringify(this.data)) as StateFile;
    const seq = ++this.seq;
    writeJsonAtomic(this.path, { seq, mac: mac(this.key, "state", seq, data), data });
    writeJsonAtomic(`${this.path}.anchor`, { seq, mac: mac(this.key, "anchor", seq, null), data: null });
  }

  device(id: string): DeviceRecord | undefined {
    return this.data.devices.find((d) => d.id === id);
  }

  isRevoked(id: string): boolean {
    return this.data.revoked.some((r) => r.id === id);
  }

  upsertDevice(d: DeviceRecord): void {
    this.data.devices = [...this.data.devices.filter((x) => x.id !== d.id), d];
    this.save();
  }

  revokeDevice(id: string, at: number): DeviceRecord | undefined {
    const d = this.device(id);
    this.data.devices = this.data.devices.filter((x) => x.id !== id);
    if (!this.isRevoked(id)) this.data.revoked.push({ id, at });
    this.save();
    return d;
  }
}

export class StateIntegrityError extends Error {
  constructor(reason: string) {
    super(`refusing to use the saved state: ${reason}. The files were left untouched.`);
  }
}

const mac = (key: Buffer, kind: string, seq: number, data: unknown) => hmacHex(key, `nexus-${kind}\n${seq}\n${canonicalJson(data)}`);

export async function openState(path: string | null, secrets: SecretStore, create = false): Promise<StateStore> {
  const store = new StateStore(path);
  return path ? store.open((await loadOrCreateKey(secrets, "state-mac-key")).key, create) : store;
}

function empty(): StateFile {
  return { v: 1, devices: [], revoked: [], replay: { floor: 0, entries: [] }, tasks: [] };
}
