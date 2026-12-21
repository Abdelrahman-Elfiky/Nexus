// Where a real Anthropic API key would come from, when one is approved: an encrypted file (Windows DPAPI, current user), exactly like the
// Clerk key, and NEVER an environment variable, a command line, a log or the browser. This module only READS; nothing in the project
// creates, asks for or fills that file. Errors carry a code and a fixed message: never the key, the path's contents or the blob.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../config.mjs";

export const ANTHROPIC_KEY_FILE = join(ROOT, "secrets", "anthropic-api-key.dpapi");
export const KEY_FORMAT = /^sk-ant-[A-Za-z0-9_-]{10,}$/;
const coded = (code, message) => Object.assign(new Error(message), { code });

/** `read` and `unprotect` are injectable so tests never touch DPAPI or the real secrets folder. */
export async function loadAnthropicKey({ path = ANTHROPIC_KEY_FILE, read = readFileSync, unprotect = undefined } = {}) {
  let blob;
  try { blob = read(path, "utf8"); } catch { throw coded("no_key_file", "no Anthropic key file is installed"); }
  const open = unprotect ?? (await import("../dpapi.mjs")).unprotect;
  let key;
  try { key = String(await open(blob)).trim(); } catch { throw coded("key_unreadable", "the Anthropic key file could not be decrypted"); }
  if (!KEY_FORMAT.test(key)) throw coded("bad_key_format", "the stored value is not an Anthropic API key");
  return key;
}
