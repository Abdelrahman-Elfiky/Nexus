// The mobile app's own door: /api/mobile/v1/*. The app signs in to Clerk with Authorization Code + PKCE in the system browser and sends the
// resulting OAuth access token here. This file only DECIDES whether that token belongs on the mobile surface; signature, issuer, audience,
// expiry and the user come from createVerifier (auth.mjs), and organization membership, role and the "disconnect" kill switch from admit()
// (authz.mjs) on every request. Nothing in a request body or header is trusted for identity.
import { SCOPE_READ } from "./config.mjs";

/** The audience a mobile token must name. A different value from /mcp, so an MCP token is useless here and the reverse. */
export const mobileAudience = (resource) => `${new URL(resource).origin}/api/mobile`;

/**
 * @param verify  createVerifier({... resource: <mobile audience>})
 * @param clientIds  the OAuth client ids registered for the mobile app (an allowlist; Clerk does not bind a client to an audience)
 * @param store  for per-token sign-out
 */
export function createMobileVerifier({ verify, clientIds, store, maxTokenAgeSeconds = 24 * 3600 }) {
  const allowed = new Set(clientIds);
  if (allowed.size === 0 || [...allowed].some((c) => typeof c !== "string" || c === "")) throw new Error("mobile: clientIds must be a non-empty list of client ids");
  return async function verifyMobile(authorization) {
    const fail = (reason) => ({ ok: false, reason });
    const v = await verify(authorization);
    if (!v.ok) return v;
    const { principal } = v;
    if (!allowed.has(principal.clientId)) return fail("client not allowed on the mobile surface");
    if (!principal.scopes.includes(SCOPE_READ)) return fail("missing scope");
    if (typeof v.jti !== "string" || v.jti === "") return fail("no token id");
    if (typeof v.expiresAt !== "number" || v.expiresAt * 1000 - Date.now() > maxTokenAgeSeconds * 1000 + 60000) return fail("token lifetime too long");
    if (store.isTokenRevoked(v.jti)) return fail("signed out");
    // `viaSession` means "a signed-in person using Nexus's own app, never an outside program". Only a verified mobile token gets it here,
    // and only for the routes app.mjs allows under /api/mobile/v1; /mcp refuses every mobile client id.
    return { ...v, principal: { ...principal, viaSession: true, channel: "app" } };
  };
}
