// STAND-IN for Clerk, loaded only by dryrun.mjs. It checks the client script's mechanics; it proves nothing about Clerk.
import { createHash, createPublicKey, randomBytes } from "node:crypto";

// fetch must be replaced BEFORE anything imports @clerk/backend, which keeps its own reference at load time.
const real = globalThis.fetch;
let stand = (input, init) => real(input, init);
globalThis.fetch = (input, init) => stand(input, init);
const { sign, ISSUER } = await import("../helpers.mjs");

const pem = JSON.parse(process.env.DRYRUN_KEYS);
const jwk = { ...createPublicKey(pem.publicKey).export({ format: "jwk" }), kid: "test", use: "sig", alg: "RS256" };
const refreshes = new Map(), used = new Set();
const json = (status, o) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const issue = (g) => {
  const r = randomBytes(16).toString("hex"); refreshes.set(r, g);
  return json(200, { access_token: sign(g.resource ?? "", { user: g.user, org: g.org, scope: g.scope, key: pem.privateKey, claims: g.resource ? {} : { aud: undefined } }), refresh_token: r, token_type: "Bearer", scope: g.scope });
};
stand = async (input, init = {}) => {
  const url = String(input.url ?? input);
  if (url.startsWith("https://api.clerk.com/")) return url.endsWith("/jwks") ? json(200, { keys: [jwk] }) : json(404, {});
  if (!url.startsWith(ISSUER)) return real(input, init);
  if (url.endsWith("oauth-authorization-server")) return json(200, { issuer: ISSUER, authorization_endpoint: `${ISSUER}/oauth/authorize`, token_endpoint: `${ISSUER}/oauth/token`, revocation_endpoint: `${ISSUER}/oauth/token/revoke` });
  const f = Object.fromEntries(new URLSearchParams(init.body));
  if (url.endsWith("/revoke")) { refreshes.delete(f.token); return json(200, {}); }
  if (f.grant_type === "refresh_token") {
    const g = refreshes.get(f.refresh_token);
    if (!g || used.has(f.refresh_token)) return json(400, { error: "invalid_grant" });
    used.add(f.refresh_token); return issue(g);
  }
  const g = JSON.parse(Buffer.from(f.code, "base64url").toString());
  if (createHash("sha256").update(f.code_verifier).digest("base64url") !== g.challenge) return json(400, { error: "invalid_grant" });
  return issue(g);
};
