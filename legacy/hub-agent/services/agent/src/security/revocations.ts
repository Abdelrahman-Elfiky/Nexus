/**
 * Revoked device ids, kept a second time in the OS secret store, apart from state.json. So losing,
 * rolling back or resetting the state does not forget a revocation. The agent only ever adds to it.
 * Software running as the same user can delete it (docs/security-p1s.md).
 */
import type { SecretStore } from "../secrets.js";

const REF = "revoked-devices";

export interface Revocation {
  id: string;
  at: number;
}

export async function readRevocations(secrets: SecretStore): Promise<Revocation[]> {
  // has() first: a failing decrypt must stop the agent, never read as "nothing was revoked".
  if (!(await secrets.has(REF))) return [];
  const list = JSON.parse((await secrets.get(REF)) ?? "null") as Revocation[];
  if (!Array.isArray(list)) throw new Error("the revoked-device record is damaged");
  return list;
}

export async function addRevocations(secrets: SecretStore, add: Revocation[]): Promise<void> {
  const list = await readRevocations(secrets);
  const fresh = add.filter((a) => !list.some((r) => r.id === a.id));
  if (fresh.length > 0) await secrets.set(REF, JSON.stringify([...list, ...fresh]));
}
