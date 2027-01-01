// Non-secret settings. The publishable key is public by design; the secret key is never stored here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SCOPE_READ = "nexus:dashboards.read";
export const SCOPE_WRITE = "nexus:dashboards.write";
export const SCOPES = [SCOPE_READ, SCOPE_WRITE, "user:org:read"];

/** A Clerk publishable key encodes the instance's Frontend API host. Only development keys are accepted. */
export function issuerFromPublishableKey(key) {
  if (!key.startsWith("pk_test_")) throw new Error("only a Clerk DEVELOPMENT publishable key (pk_test_) is allowed");
  const host = Buffer.from(key.slice(8), "base64").toString("utf8").replace(/\$$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.clerk\.accounts\.dev$/.test(host)) throw new Error("publishable key does not name a Clerk development instance");
  return `https://${host}`;
}

export function loadConfig() {
  const c = JSON.parse(readFileSync(`${ROOT}config.json`, "utf8"));
  if (!c.publishableKey) throw new Error("config.json: publishableKey is empty");
  return { ...c, issuer: issuerFromPublishableKey(c.publishableKey), resource: `http://localhost:${c.port}/mcp` };
}
