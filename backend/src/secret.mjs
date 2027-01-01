import { readFileSync } from "node:fs";
import { ROOT } from "./config.mjs";
import { unprotect } from "./dpapi.mjs";

/** The only place that decides which Clerk secret keys may be used. Pure so it can be tested without a key file. */
export function checkSecretKey(key, publishableKey, mode = "development") {
  if (mode === "production") {
    if (!key.startsWith("sk_live_")) throw new Error("the stored secret is not a Clerk production key");
    if (!publishableKey?.startsWith("pk_live_")) throw new Error("a production secret key needs the production publishable key");
    return key;
  }
  if (!key.startsWith("sk_test_")) throw new Error("the stored secret is not a Clerk development key");
  if (publishableKey !== undefined && !publishableKey.startsWith("pk_test_")) throw new Error("a development secret key needs the development publishable key");
  return key;
}

/** Development reads secrets/clerk-secret.dpapi; production reads a DIFFERENT file, so a development key can never be mistaken for a live one. */
export function clerkSecretKey(mode = "development", publishableKey = undefined) {
  const file = mode === "production" ? "clerk-secret.production.dpapi" : "clerk-secret.dpapi";
  return checkSecretKey(unprotect(readFileSync(`${ROOT}secrets/${file}`, "utf8")), publishableKey, mode);
}
