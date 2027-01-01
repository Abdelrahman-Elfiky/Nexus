// The real server: real Clerk development instance, real membership lookups. No test switches.
import { createClerkClient } from "@clerk/backend";
import { createApp, listen } from "./app.mjs";
import { clerkMembership, createSessionVerifier, createVerifier } from "./auth.mjs";
import { loadConfig, ROOT } from "./config.mjs";
import { clerkSecretKey } from "./secret.mjs";
import { Store } from "./store.mjs";
import { createMobileVerifier, mobileAudience } from "./mobile-auth.mjs";
import { createNativeVerifier, combineMobileVerifiers, NATIVE_CLIENT_ID } from "./mobile-native-auth.mjs";
import { clerkIdentityProvider } from "./account-deletion.mjs";
import { createWorkspaces, clerkWorkspaceApi, withWorkspace } from "./workspaces.mjs";
import { acquireInstanceLock } from "./instance-lock.mjs";
import { prepareStore } from "./store-migrate.mjs";
import { hkdfSync } from "node:crypto";

const cfg = loadConfig();
const secretKey = clerkSecretKey(cfg.environment, cfg.publishableKey);
const log = (event, fields) => console.log(new Date().toISOString(), event, JSON.stringify(fields));
// One server per data directory. It is taken before anything reads or repairs the stored state.
const instanceLock = await acquireInstanceLock(`${ROOT}data`);
if (!instanceLock.held()) { log("refused_to_start", { reason: "another Nexus server is using this data directory" }); process.exit(1); }
prepareStore(`${ROOT}data`, log); // honors a requested engine switch (verified, reversible); a failed switch leaves the current engine
const store = new Store(`${ROOT}data/store.json`);
// Mobile sign-in is off until config.json names the app's OAuth client id(s): { "mobile": { "clientIds": ["..."] } }. Public values only.
const clerkApi = createClerkClient({ secretKey, publishableKey: cfg.publishableKey, telemetry: { disabled: true } });
const mobileClientIds = cfg.mobile?.clientIds ?? [];
const nativeCfg = cfg.mobile?.native?.audience ? cfg.mobile.native : null; // { audience, authorizedParties? }: public values only
const oauthMobile0 = mobileClientIds.length ? createMobileVerifier({ verify: createVerifier({ secretKey, publishableKey: cfg.publishableKey, issuer: cfg.issuer, resource: mobileAudience(cfg.resource) }), clientIds: mobileClientIds, store }) : null;
// A person's own workspace is created on first sign-in (workspaces.mjs); the organization is never taken from a token or from the phone.
const workspaceFor = createWorkspaces({ store, api: clerkWorkspaceApi(clerkApi), log });
const oauthMobile = oauthMobile0 && (async (authorization) => { const v = await oauthMobile0(authorization); if (!v.ok) return v; try { return { ...v, principal: { ...v.principal, orgId: await workspaceFor(v.principal.userId) } }; } catch { return { ok: false, reason: "workspace unavailable" }; } });
const nativeMobile = nativeCfg ? createNativeVerifier({ secretKey, issuer: cfg.issuer, audience: nativeCfg.audience, authorizedParties: nativeCfg.authorizedParties ?? [], store, workspaceFor }) : null;
const mobile = oauthMobile || nativeMobile ? { clientIds: [...mobileClientIds, ...(nativeMobile ? [NATIVE_CLIENT_ID] : [])], audience: mobileAudience(cfg.resource),
  verify: nativeMobile ? combineMobileVerifiers({ oauth: oauthMobile, native: nativeMobile, audience: nativeCfg.audience }) : oauthMobile } : null;
const app = createApp({
  fingerprintKey: Buffer.from(hkdfSync("sha256", secretKey, "nexus", "workspace-fingerprint-v1", 32)), // one-way: the Clerk secret cannot be recovered from it
  mobile,
  instanceLock, // no AI provider and no provider identity are configured: nothing is sent anywhere
  verify: withWorkspace(createVerifier({ secretKey, publishableKey: cfg.publishableKey, issuer: cfg.issuer, resource: cfg.resource }), workspaceFor),
  // The browser app is only ever served locally (the public name exposes /mcp, discovery and the phone API only), so its sessions are bound to the local origin even when the MCP resource is public.
  verifySession: withWorkspace(createSessionVerifier({ secretKey, issuer: cfg.issuer, origin: `http://localhost:${cfg.port}` }), workspaceFor),
  publishableKey: cfg.publishableKey,
  // Optional in config.json (bounds every membership lookup of a request); createApp refuses an unusable value and the server does not start.
  requestMembershipTimeoutMs: cfg.requestMembershipTimeoutMs,
  isMember: clerkMembership(secretKey, cfg.publishableKey),
  store, issuer: cfg.issuer, resource: cfg.resource, log,
  // Deleting the sign-in account at Clerk is OFF unless the operator asks for it. Without it a deletion request still closes and purges everything Nexus holds,
  // reports "awaiting_identity" and retries; it never claims the Clerk account is gone.
  ...(process.env.NEXUS_CLERK_ACCOUNT_DELETION === "enabled" ? { identityProvider: clerkIdentityProvider(clerkApi) } : {}),
  // Development only: plain-http loopback destinations. createApp refuses it in production or off loopback.
  devLoopback: process.env.NEXUS_DEV_LOOPBACK === "1",
});
await listen(app, cfg.port);
// Retention: expired proposals give up their CSV text at start-up and every 10 minutes, whether or not anyone proposes anything.
const sweep = () => { try { store.sweepProposals(); } catch (e) { log("sweep_failed", { name: e?.name }); } };
sweep();
setInterval(sweep, 10 * 60 * 1000).unref();
// Account deletion: removal after the grace period, retries of the identity step, and bounded backup retention.
const deletionSweep = () => app.deletion.sweep().catch((e) => log("deletion_sweep_failed", { name: e?.name }));
deletionSweep();
setInterval(deletionSweep, 10 * 60 * 1000).unref();
log("listening", { resource: cfg.resource, issuer: cfg.issuer });
