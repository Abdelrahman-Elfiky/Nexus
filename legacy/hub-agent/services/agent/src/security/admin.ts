/**
 * The Core admin passphrase (architecture-v2 §10b). Only a salted scrypt hash is stored. The argument
 * is never logged, audited, or written anywhere. Guessing is throttled across restarts.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { AdminAuthenticator, PassphraseVerifier } from "@nexus/protocol";
import type { SecretStore } from "../secrets.js";

const REF = "admin-verifier";
export const MIN_PASSPHRASE = 12;
const MAX_PASSPHRASE = 1024;
const MAX_LOCK_MS = 15 * 60_000;
export const SCRYPT_PARAMS = { N: 2 ** 17, r: 8, p: 1 };

export class AdminError extends Error {
  constructor(readonly code: "not_set" | "locked" | "weak", message: string, readonly retryAfterSec?: number) {
    super(message);
  }
}

export interface ThrottleStore {
  data: { adminThrottle?: { fails: number; until: number } };
  save(): void;
}

function derive(passphrase: string, salt: Buffer, p: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase.normalize("NFC"), salt, 32, { N: p.N, r: p.r, p: p.p, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k)));
  });
}

export class AdminAuth implements AdminAuthenticator {
  private busy = false;
  private configured = false;

  constructor(
    private readonly secrets: SecretStore,
    private readonly throttle: ThrottleStore,
    private readonly nowMs: () => number = Date.now,
    private readonly params = SCRYPT_PARAMS,
  ) {}

  /** Call once before `isSet`. */
  async load(): Promise<this> {
    this.configured = await this.secrets.has(REF);
    return this;
  }

  isSet(): boolean {
    return this.configured;
  }

  /** Setting is a local CLI operation; changing requires `verify` of the old one first. */
  async set(passphrase: string): Promise<void> {
    if (passphrase.length < MIN_PASSPHRASE || passphrase.length > MAX_PASSPHRASE) {
      throw new AdminError("weak", `the passphrase must be ${MIN_PASSPHRASE} to ${MAX_PASSPHRASE} characters`);
    }
    const salt = randomBytes(16);
    const hash = await derive(passphrase, salt, this.params);
    const v: PassphraseVerifier = { alg: "scrypt", ...this.params, salt: salt.toString("base64url"), hash: hash.toString("base64url") };
    await this.secrets.set(REF, JSON.stringify(v));
    this.configured = true;
  }

  async verify(passphrase: string): Promise<boolean> {
    // One attempt at a time, so parallel guesses cannot all pass the lock check.
    if (this.busy) throw new AdminError("locked", "another passphrase check is running", 1);
    this.busy = true;
    try {
      const raw = await this.secrets.get(REF);
      if (!raw) throw new AdminError("not_set", "no admin passphrase is set; run: nexus-agent passphrase set");
      const state = this.throttle.data.adminThrottle ?? { fails: 0, until: 0 };
      const now = this.nowMs();
      if (now < state.until) {
        const wait = Math.ceil((state.until - now) / 1000);
        throw new AdminError("locked", `too many failed attempts; wait ${wait} s`, wait);
      }
      // Counted before hashing, so killing the process mid-check does not give a free guess.
      const fails = state.fails + 1;
      this.throttle.data.adminThrottle = { fails, until: now + Math.min(1000 * 2 ** (fails - 1), MAX_LOCK_MS) };
      this.throttle.save();
      const v = JSON.parse(raw) as PassphraseVerifier;
      if (passphrase.length > MAX_PASSPHRASE) return false;
      const expected = Buffer.from(v.hash, "base64url");
      const got = await derive(passphrase, Buffer.from(v.salt, "base64url"), v);
      if (got.length !== expected.length || !timingSafeEqual(got, expected)) return false;
      this.throttle.data.adminThrottle = { fails: 0, until: 0 };
      this.throttle.save();
      return true;
    } finally {
      this.busy = false;
    }
  }
}
