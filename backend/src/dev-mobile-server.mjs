// DEVELOPMENT ONLY. Isolated server for trying the Nexus mobile app against the REAL /mcp implementation, on loopback, with synthetic data.
// It is a stand-in for sign-in, NOT an alternative authentication mechanism: nothing imports this file, `server.mjs` and `app.mjs` never
// mention it (test-enforced), it refuses to start unless NEXUS_DEV_MOBILE=1, and its signing key lives only in this process's memory
// (stop it, or type `revoke`, and every token it ever issued is dead). Real Clerk, the real store and the real `data/` folder are not used.
// Run:  $env:NEXUS_DEV_MOBILE = "1"; node src/dev-mobile-server.mjs      Console commands: code | revoke | quit
import { createSign, generateKeyPairSync, randomBytes, randomInt } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createApp, listen } from "./app.mjs";
import { createSessionVerifier, createVerifier } from "./auth.mjs";
import { MCP_SCOPES, ROOT } from "./config.mjs";
import { createConsent } from "./consent.mjs";
import { acquireInstanceLock } from "./instance-lock.mjs";
import { Store } from "./store.mjs";
import { devTestProvider } from "./dev-test-provider.mjs";
import { DEV_DASHBOARDS } from "./dev-dashboards.mjs";

// A FAKE provider identity so the consent layer can record a chat grant. Nothing is ever sent to this endpoint: the provider is in-process.
const TEST_PROVIDER_IDENTITY = Object.freeze({ vendor: "nexus-dev-test", endpoint: "http://127.0.0.1/none", model: "scripted-test-provider", account: "none", configVersion: "1" });
export const DEV = Object.freeze({ user: "user_dev_phone", org: "org_dev_phone", clientId: "nexus-mobile-dev", memberId: "orgmem_dev_phone",
  issuer: "https://nexus-dev-mobile.clerk.accounts.dev", tokenSeconds: 15 * 60, codeSeconds: 5 * 60, maxWrongCodes: 5 });
const PK = `pk_test_${Buffer.from("nexus-dev-mobile.clerk.accounts.dev$").toString("base64")}`;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const newKey = () => generateKeyPairSync("rsa", { modulusLength: 3072, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const SYNTHETIC = [
  { name: "Sales overview", url: "https://example.com/sales", description: "Synthetic example destination", aliases: ["sales"] },
  { name: "Support queue", url: "https://example.com/support", description: "Synthetic example destination", aliases: ["support"] },
  { name: "Operations health", url: "https://example.com/ops", description: "Synthetic example destination", aliases: ["ops"] },
];

/** The folder must be new, under this project's .state, a real directory, and nowhere inside or beside `data/`. Throws if anything is doubtful. */
export function assertIsolated(dir, root = ROOT) {
  const realDir = realpathSync.native(dir);
  if (lstatSync(dir).isSymbolicLink()) throw new Error("isolation: data directory is a symlink");
  const state = realpathSync.native(`${root}.state`);
  if (!(realDir + sep).toLowerCase().startsWith((state + sep).toLowerCase())) throw new Error("isolation: data directory is outside .state");
  const real = `${root}data`;
  if (existsSync(real)) {
    const realData = realpathSync.native(real);
    const inside = (a, b) => (a + sep).toLowerCase().startsWith((b + sep).toLowerCase());
    if (inside(realDir, realData) || inside(realData, realDir)) throw new Error("isolation: data directory overlaps the real data directory");
  }
  return realDir;
}

export async function startDevMobile({ port, env = process.env, root = ROOT, log = () => {} } = {}) {
  if (env.NEXUS_DEV_MOBILE !== "1") throw new Error("dev mobile server: set NEXUS_DEV_MOBILE=1 (development only)");
  if (env.NODE_ENV === "production") throw new Error("dev mobile server: refused in production");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("dev mobile server: bad port");
  const resource = `http://localhost:${port}/mcp`, origin = `http://localhost:${port}`;
  mkdirSync(`${root}.state`, { recursive: true });
  const dir = mkdtempSync(`${root}.state/dev-mobile-`);
  const realDir = assertIsolated(dir, root);
  const store = new Store(`${dir}/store.json`);
  const lock = await acquireInstanceLock(dir);
  if (!lock.held()) throw new Error("dev mobile server: could not take the instance lock");
  const consent = createConsent({ store, lock, providerIdentity: TEST_PROVIDER_IDENTITY }); // the real consent service; the only "provider" is the in-process scripted test one
  // The approved, scoped exception: sharing is switched on ONLY in this throw-away folder, for this synthetic organization.
  if (!consent.switches.setGlobal(true) || !consent.switches.enableOrg(DEV.org, 1)) throw new Error("dev mobile server: could not set the isolated sharing switch");
  store.seed(DEV.user, DEV.org);
  store.change((d) => { d.roles[`${DEV.user}|${DEV.org}`] = "editor"; });
  for (const s of SYNTHETIC) { const r = store.createDestination({ userId: DEV.user, orgId: DEV.org }, s); if (!r.ok) throw new Error(`dev mobile server: seed refused (${r.reason})`); }

  for (const d of DEV_DASHBOARDS) { const r = store.create({ userId: DEV.user, orgId: DEV.org }, d); if (!r.ok) throw new Error(`dev mobile server: dashboard seed refused (${r.reason} ${r.path ?? ""})`); }

  // Replaceable key material: `revoke` swaps it, which invalidates every token already issued.
  let current;
  const rekey = () => {
    const key = newKey();
    current = { key, verify: createVerifier({ secretKey: "sk_test_dev_mobile_offline", publishableKey: PK, issuer: DEV.issuer, resource, jwtKey: key.publicKey }),
      verifySession: createSessionVerifier({ secretKey: "sk_test_dev_mobile_offline", issuer: DEV.issuer, origin, jwtKey: key.publicKey }) };
  };
  rekey();
  const mint = (header, claims) => {
    const now = Math.floor(Date.now() / 1000);
    const payload = { iss: DEV.issuer, sub: DEV.user, iat: now - 5, nbf: now - 5, exp: now + DEV.tokenSeconds, jti: randomBytes(8).toString("hex"), ...claims };
    for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
    const input = `${b64({ alg: "RS256", kid: "dev", ...header })}.${b64(payload)}`;
    return { token: `${input}.${createSign("RSA-SHA256").update(input).sign(current.key.privateKey).toString("base64url")}`, expiresAt: payload.exp };
  };
  const issue = () => {
    const mcp = mint({ typ: "at+jwt" }, { aud: resource, org_id: DEV.org, scope: MCP_SCOPES.join(" "), client_id: DEV.clientId });
    const session = mint({ typ: "JWT", cat: "cl_B7d4PD111AAA" }, { azp: origin, sid: `sess_dev_${randomBytes(6).toString("hex")}`, o: { id: DEV.org } });
    return { mcpToken: mcp.token, sessionToken: session.token, expiresAt: Math.min(mcp.expiresAt, session.expiresAt), resource };
  };

  let code = null, codeExpires = 0, wrong = 0;
  const newCode = () => { code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""); codeExpires = Date.now() + DEV.codeSeconds * 1000; wrong = 0; return code; };
  const same = (a, b) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

  const app = createApp({ verify: (a) => current.verify(a), verifySession: (a) => current.verifySession(a), publishableKey: PK, isMember: async (u, o) => u === DEV.user && o === DEV.org && DEV.memberId,
    store, issuer: DEV.issuer, resource, consent, log, provider: devTestProvider, turnTimeoutMs: 90_000 });
  const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  const readSmall = (req) => new Promise((resolve) => { let n = 0; const parts = []; req.on("data", (c) => { n += c.length; if (n <= 1024) parts.push(c); }); req.on("end", () => { try { resolve(n > 1024 ? null : JSON.parse(Buffer.concat(parts).toString("utf8"))); } catch { resolve(null); } }); });
  const handler = async (req, res) => {
    const path = new URL(req.url, origin).pathname;
    if (!path.startsWith("/dev/")) return app(req, res);
    // Only this exact host name (blocks DNS rebinding), never a browser (no Origin), JSON only.
    if (req.headers.origin !== undefined || ![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? "")) return send(res, 403, { error: "forbidden" });
    if (req.method !== "POST" || !/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return send(res, 405, { error: "method_not_allowed" });
    if (path === "/dev/pair") {
      const body = await readSmall(req);
      if (!body || typeof body.code !== "string") return send(res, 400, { error: "invalid" });
      if (code === null || Date.now() > codeExpires) return send(res, 401, { error: "code_expired" });
      if (wrong >= DEV.maxWrongCodes) { code = null; return send(res, 429, { error: "locked" }); }
      if (!same(body.code.trim().toUpperCase(), code)) { wrong++; if (wrong >= DEV.maxWrongCodes) code = null; return send(res, 401, { error: "wrong_code" }); }
      code = null; // single use
      log("dev_paired", { until: new Date((Math.floor(Date.now() / 1000) + DEV.tokenSeconds) * 1000).toISOString() });
      return send(res, 200, issue());
    }
    if (path === "/dev/revoke") {
      const v = await current.verifySession(req.headers.authorization);
      if (!v.ok) return send(res, 401, { error: "invalid_token" });
      rekey(); log("dev_revoked", {});
      return send(res, 200, { revoked: true });
    }
    return send(res, 404, { error: "not_found" });
  };
  const close = await listen(handler, port);
  return {
    resource, dir, realDir, store, consent, newCode, revoke: () => rekey(),
    close: async () => { await close(); await lock.release(); if (realDir.includes(`${sep}dev-mobile-`)) rmSync(realDir, { recursive: true, force: true }); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadConfig } = await import("./config.mjs");
  const port = loadConfig().port;
  const say = (m) => console.log(m);
  const s = await startDevMobile({ port, log: (e, f) => say(`${new Date().toISOString()} ${e} ${JSON.stringify(f)}`) });
  say("NEXUS DEV-MOBILE SERVER (development only, synthetic data, loopback only)");
  say(`  listening   : 127.0.0.1:${port} and [::1]:${port}`);
  say(`  mcp         : ${s.resource}`);
  say(`  data folder : ${s.realDir} (temporary; deleted on quit; NOT the real data/ folder)`);
  say("  sharing     : ON in that folder only, organization org_dev_phone; nothing leaves this PC");
  say("  assistant   : SCRIPTED TEST PROVIDER (not Claude, no model, no network). Chat in the app is a test of the loop only.");
  say(`  pairing code: ${s.newCode()}   (single use, ${DEV.codeSeconds / 60} min)`);
  say("  commands    : code (new pairing code) | revoke (kill every issued token) | quit");
  const rl = createInterface({ input: process.stdin });
  const stop = async () => { await s.close(); process.exit(0); };
  rl.on("line", async (l) => { const c = l.trim().toLowerCase(); if (c === "code") say(`  pairing code: ${s.newCode()}`); else if (c === "revoke") { s.revoke(); say("  all issued tokens revoked"); } else if (c === "quit") await stop(); });
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
}
