import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { SecretStore } from "../secrets.js";

/**
 * Local 256-bit keys for data at rest, kept in the agent's secret store. On Windows that is DPAPI
 * (CurrentUser). On macOS/Linux it is currently a 0600 file in the agent home, so there the encryption
 * only protects a copy of state.json taken without the `secrets` directory (docs/agent.md).
 * `created` tells the caller that no key existed before.
 */
export async function loadOrCreateKey(secrets: SecretStore, ref: string): Promise<{ key: Buffer; created: boolean }> {
  // has() first: a failing decrypt must surface as an error, never silently replace the key.
  if (await secrets.has(ref)) {
    const raw = await secrets.get(ref);
    const key = Buffer.from(raw ?? "", "base64");
    if (key.length !== 32) throw new Error(`stored key "${ref}" is unreadable or damaged`);
    return { key, created: false };
  }
  const key = randomBytes(32);
  await secrets.set(ref, key.toString("base64"));
  return { key, created: true };
}

/** AES-256-GCM. `aad` binds a ciphertext to the record it belongs to, so blobs cannot be moved around. */
export class StateCipher {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error("state key must be 32 bytes");
  }

  static ephemeral(): StateCipher {
    return new StateCipher(randomBytes(32));
  }

  seal(value: unknown, aad: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
  }

  /** Throws if the key, the context or the data is wrong. */
  open<T>(blob: string, aad: string): T {
    const b = Buffer.from(blob, "base64");
    const d = createDecipheriv("aes-256-gcm", this.key, b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8")) as T;
  }
}

export const hmacHex = (key: Buffer, data: string): string => createHmac("sha256", key).update(data).digest("hex");
