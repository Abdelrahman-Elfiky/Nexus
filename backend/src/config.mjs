// Non-secret settings. The publishable key is public by design; the secret key is never stored here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const SCOPE_READ = "nexus:dashboards.read";
export const SCOPE_WRITE = "nexus:dashboards.write";
export const SCOPES = [SCOPE_READ, SCOPE_WRITE, "user:org:read"];
// What /mcp announces to clients: /mcp has no write tool, so the write scope is not offered there (tokens that carry it are still accepted).
export const MCP_SCOPES = [SCOPE_READ]; // user:org:read is deliberately not requested: it makes Clerk show an organization picker, and Nexus resolves the workspace from the user itself

/**
 * A Clerk publishable key encodes the instance's Frontend API host. DEVELOPMENT is the default and accepts only development keys.
 * A PRODUCTION key is accepted only when the caller says mode "production" (see loadConfig, which needs two independent switches), and then ONLY a live key
 * whose host is an ordinary domain name and not a Clerk development host.
 */
export function issuerFromPublishableKey(key, mode = "development") {
  if (mode === "production") {
    if (!key.startsWith("pk_live_")) throw new Error("production mode needs a Clerk PRODUCTION publishable key (pk_live_)");
    const host = Buffer.from(key.slice(8), "base64").toString("utf8").replace(/\$$/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /(^|\.)accounts\.dev$/.test(host) || /^(localhost|127\.)/.test(host)) throw new Error("publishable key does not name a Clerk production instance");
    return `https://${host}`;
  }
  if (!key.startsWith("pk_test_")) throw new Error("only a Clerk DEVELOPMENT publishable key (pk_test_) is allowed");
  const host = Buffer.from(key.slice(8), "base64").toString("utf8").replace(/\$$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.clerk\.accounts\.dev$/.test(host)) throw new Error("publishable key does not name a Clerk development instance");
  return `https://${host}`;
}

/**
 * The environment is "development" unless BOTH config.json says "production" AND the process environment says NEXUS_ENVIRONMENT=production.
 * One without the other is refused, so neither a copied config file nor a stray variable can switch a machine into production, and production
 * additionally requires the public https origin (a production server never listens for customers on a local address).
 */
export function environmentOf(fileValue, envValue, publicOrigin) {
  const f = fileValue ?? "development", e = envValue ?? "development";
  if (!["development", "production"].includes(f) || !["development", "production"].includes(e)) throw new Error("environment must be development or production");
  if (f !== e) throw new Error("config.json environment and NEXUS_ENVIRONMENT disagree; production needs both");
  if (f === "production" && !publicOrigin) throw new Error("production needs NEXUS_PUBLIC_ORIGIN (the stable https origin)");
  return f;
}

/** The MCP resource URL. Local only unless the operator sets NEXUS_PUBLIC_ORIGIN to the https origin of their tunnel or proxy (an environment value, never a stored one). */
export function resourceUrl(port, publicOrigin) {
  if (!publicOrigin) return `http://localhost:${port}/mcp`;
  const u = new URL(publicOrigin);
  if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash || u.username || /^(localhost|127\.|\[::1\])/.test(u.hostname)) throw new Error("NEXUS_PUBLIC_ORIGIN must be a plain https origin on a public host name");
  return `${u.origin}/mcp`;
}

export function loadConfig() {
  const c = JSON.parse(readFileSync(`${ROOT}config.json`, "utf8"));
  if (!c.publishableKey) throw new Error("config.json: publishableKey is empty");
  const environment = environmentOf(c.environment, process.env.NEXUS_ENVIRONMENT, process.env.NEXUS_PUBLIC_ORIGIN);
  return { ...c, environment, issuer: issuerFromPublishableKey(c.publishableKey, environment), resource: resourceUrl(c.port, process.env.NEXUS_PUBLIC_ORIGIN) };
}
