import { readFileSync } from "node:fs";
import { ROOT } from "./config.mjs";
import { unprotect } from "./dpapi.mjs";

export function clerkSecretKey() {
  const key = unprotect(readFileSync(`${ROOT}secrets/clerk-secret.dpapi`, "utf8"));
  if (!key.startsWith("sk_test_")) throw new Error("the stored secret is not a Clerk development key");
  return key;
}
