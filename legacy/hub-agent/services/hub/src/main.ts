#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { createEnrolmentCode } from "./enrolment.js";
import { consoleLogger } from "./log.js";
import { DisabledPush } from "./push.js";
import { HubServer } from "./server.js";
import { SqliteStore } from "./store.js";

const cfg = loadConfig();
const logger = consoleLogger(cfg.logLevel);
const store = new SqliteStore(cfg.dbPath);
if (process.argv[2] === "enrol-code") {
  // Operator action on the Hub machine: one code admits one Core. Printed once, stored only as a hash.
  process.stdout.write(createEnrolmentCode(store, Math.floor(Date.now() / 1000)) + "\n");
  store.close();
  process.exit(0);
}
// Push providers are not configured until FCM/APNs accounts exist (decision D3).
const hub = new HubServer(cfg.hub, { store, logger, push: new DisabledPush() });
const port = await hub.start();
logger.log("info", "hub.listening", { host: cfg.hub.host, port, name: cfg.hub.hubName });

const shutdown = async () => {
  await hub.stop();
  store.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
