import type { HubConfig } from "./server.js";

/**
 * Configuration from environment variables (12-factor; works the same on any VPS, home server,
 * container or LAN box — no provider-specific APIs).
 *
 *   NEXUS_HUB_NAME            required in production, e.g. "hub.example.com"
 *   NEXUS_HUB_HOST            default 127.0.0.1
 *   NEXUS_HUB_PORT            default 8787
 *   NEXUS_HUB_DB              default ./nexus-hub.sqlite (":memory:" for ephemeral)
 *   NEXUS_HUB_TLS_CERT/_KEY   PEM files; enables wss:// directly (or terminate TLS at a reverse proxy)
 *   NEXUS_HUB_ALLOW_INSECURE_LAN=1   permit ws:// on a non-loopback address (LAN-only mode)
 *   NEXUS_HUB_LOG_LEVEL       debug|info|warn|error (default info)
 */
export interface LoadedConfig {
  hub: HubConfig;
  dbPath: string;
  logLevel: "debug" | "info" | "warn" | "error";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const port = Number(env.NEXUS_HUB_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("NEXUS_HUB_PORT must be a port number");
  const cert = env.NEXUS_HUB_TLS_CERT;
  const key = env.NEXUS_HUB_TLS_KEY;
  if (!!cert !== !!key) throw new Error("Set both NEXUS_HUB_TLS_CERT and NEXUS_HUB_TLS_KEY, or neither");
  const level = (env.NEXUS_HUB_LOG_LEVEL ?? "info") as LoadedConfig["logLevel"];
  if (!["debug", "info", "warn", "error"].includes(level)) throw new Error("bad NEXUS_HUB_LOG_LEVEL");
  const hub: HubConfig = {
    hubName: env.NEXUS_HUB_NAME ?? "localhost",
    host: env.NEXUS_HUB_HOST ?? "127.0.0.1",
    port,
    allowInsecureLan: env.NEXUS_HUB_ALLOW_INSECURE_LAN === "1",
    ...(cert && key ? { tls: { certFile: cert, keyFile: key } } : {}),
  };
  return { hub, dbPath: env.NEXUS_HUB_DB ?? "nexus-hub.sqlite", logLevel: level };
}
