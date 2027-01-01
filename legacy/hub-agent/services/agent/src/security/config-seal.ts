/**
 * Authenticity of agent.json. It decides which folders, commands and connectors exist, so a change must
 * come from someone who knows the admin passphrase: the CLI seals what it writes, a hand edit has to be
 * accepted with `config approve`, and the agent refuses to run an unsealed file.
 */
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "../util/fsx.js";
import { hmacHex } from "./at-rest.js";

const sealPath = (config: string) => `${config}.seal`;
const macOf = (bytes: string, key: Buffer) => hmacHex(key, `nexus-config\n${bytes}`);

export function sealConfig(path: string, key: Buffer): void {
  writeFileAtomic(sealPath(path), macOf(readFileSync(path, "utf8"), key) + "\n");
}

/** Returns the exact bytes that were checked, so the caller parses those and nothing else. */
export function readSealedConfig(path: string, key: Buffer): string {
  const bytes = readFileSync(path, "utf8");
  const seal = existsSync(sealPath(path)) ? readFileSync(sealPath(path), "utf8").trim() : "";
  const a = Buffer.from(seal, "hex");
  const b = Buffer.from(macOf(bytes, key), "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("agent.json was changed without approval. Check the file, then run: nexus-agent config approve");
  }
  return bytes;
}
