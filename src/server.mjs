// The real server: real Clerk development instance, real membership lookups. No test switches.
import { createApp, listen } from "./app.mjs";
import { clerkMembership, createSessionVerifier, createVerifier } from "./auth.mjs";
import { loadConfig, ROOT } from "./config.mjs";
import { clerkSecretKey } from "./secret.mjs";
import { Store } from "./store.mjs";
import { acquireInstanceLock } from "./instance-lock.mjs";

const cfg = loadConfig();
const secretKey = clerkSecretKey();
const log = (event, fields) => console.log(new Date().toISOString(), event, JSON.stringify(fields));
// One server per data directory. It is taken before anything reads or repairs the stored state.
const instanceLock = await acquireInstanceLock(`${ROOT}data`);
if (!instanceLock.held()) { log("refused_to_start", { reason: "another Nexus server is using this data directory" }); process.exit(1); }
const app = createApp({
  instanceLock, // no AI provider and no provider identity are configured: nothing is sent anywhere
  verify: createVerifier({ secretKey, publishableKey: cfg.publishableKey, issuer: cfg.issuer, resource: cfg.resource }),
  verifySession: createSessionVerifier({ secretKey, issuer: cfg.issuer, origin: new URL(cfg.resource).origin }),
  publishableKey: cfg.publishableKey,
  // Optional in config.json (bounds every membership lookup of a request); createApp refuses an unusable value and the server does not start.
  requestMembershipTimeoutMs: cfg.requestMembershipTimeoutMs,
  isMember: clerkMembership(secretKey, cfg.publishableKey),
  store: new Store(`${ROOT}data/store.json`), issuer: cfg.issuer, resource: cfg.resource, log,
  // Development only: plain-http loopback destinations. createApp refuses it in production or off loopback.
  devLoopback: process.env.NEXUS_DEV_LOOPBACK === "1",
});
await listen(app, cfg.port);
log("listening", { resource: cfg.resource, issuer: cfg.issuer });
