// AUTHENTICATION only: is this a genuine, current access token, issued by our Clerk instance, for this server?
import { withAbort } from "./abortable-fetch.mjs"; // first: the Clerk SDK keeps the fetch it finds when it loads
import { createClerkClient, verifyToken } from "@clerk/backend";
import { SCOPE_READ } from "./config.mjs";

const claims = (token) => {
  const part = token.split(".")[1];
  return part ? JSON.parse(Buffer.from(part, "base64url").toString("utf8")) : undefined;
};

/** `jwtKey` is used by the offline tests only; the real server lets the SDK fetch Clerk's keys. */
export function createVerifier({ secretKey, publishableKey, issuer, resource, jwtKey = undefined }) {
  const clerk = createClerkClient({ secretKey, publishableKey, telemetry: { disabled: true } });
  return async function verify(authorization) {
    const fail = (reason) => ({ ok: false, reason });
    const m = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization ?? "");
    if (!m) return fail("no bearer token");
    const token = m[1];
    let state, payload;
    try {
      state = await clerk.authenticateRequest(new Request(resource, { headers: { authorization } }),
        { acceptsToken: "oauth_token", audience: resource, ...(jwtKey ? { jwtKey } : {}) });
      if (!state.isAuthenticated) return fail(String(state.reason ?? "rejected by Clerk SDK"));
      payload = claims(token);
    } catch {
      return fail("verification error");
    }
    // The SDK does not check the issuer, and opaque tokens carry no readable claims: both fail closed here.
    if (!payload) return fail("opaque token: issuer and audience cannot be checked");
    if (payload.iss !== issuer) return fail("wrong issuer");
    const aud = [payload.aud].flat();
    if (!aud.includes(resource)) return fail("wrong audience");
    const auth = state.toAuth();
    const scopes = Array.isArray(auth.scopes) ? auth.scopes : String(payload.scope ?? "").split(" ").filter(Boolean);
    const userId = auth.userId ?? payload.sub;
    if (typeof userId !== "string") return fail("no user");
    return { ok: true, principal: { userId, clientId: auth.clientId ?? payload.client_id ?? "unknown", scopes, orgId: auth.orgId ?? payload.org_id ?? null }, expiresAt: payload.exp };
  };
}

/** Browser session tokens (header type "JWT"), as opposed to OAuth access tokens ("at+jwt"). */
export function isSessionToken(authorization) {
  try { return JSON.parse(Buffer.from(String(authorization).slice(7).split(".")[0], "base64url").toString("utf8")).typ === "JWT"; } catch { return false; }
}

/** The web app's signed-in user. Read only, and only for our own origin; never accepted by /mcp. */
export function createSessionVerifier({ secretKey, issuer, origin, jwtKey = undefined }) {
  return async function verifySession(authorization) {
    const fail = (reason) => ({ ok: false, reason });
    const m = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization ?? "");
    if (!m || !isSessionToken(authorization)) return fail("no session token");
    let payload;
    try {
      // Signature, expiry and not-before are checked by Clerk's SDK.
      payload = /** @type {any} */ (await verifyToken(m[1], { secretKey, authorizedParties: [origin], ...(jwtKey ? { jwtKey } : {}) }));
    } catch {
      return fail("session verification failed");
    }
    // The SDK skips the party check when the claim is absent and never checks the issuer.
    if (payload.iss !== issuer) return fail("wrong issuer");
    if (payload.azp !== origin) return fail("wrong authorized party");
    if (payload.aud !== undefined) return fail("unexpected audience");
    if (typeof payload.exp !== "number") return fail("no expiry");
    if (typeof payload.sid !== "string" || typeof payload.sub !== "string") return fail("not a session token");
    if (payload.sts === "pending" || payload.act !== undefined) return fail("session not usable");
    // `viaSession` marks a verified browser session. Only this function sets it; it is what lets the signed-in user
    // manage destinations, which an OAuth access token (Claude) can never do.
    return { ok: true, principal: { userId: payload.sub, clientId: "nexus-web", scopes: [SCOPE_READ], orgId: payload.o?.id ?? payload.org_id ?? null, viaSession: true }, expiresAt: payload.exp };
  };
}

/**
 * Current membership, asked of Clerk on every request: the token's organization is only a consent-time snapshot.
 * Answers the membership's ID (consent is bound to it), null for "not a member", or true if Clerk named no usable ID.
 * A list that is incomplete and does not contain the organization is not an answer: it throws.
 */
export function clerkMembership(secretKey, publishableKey, { apiUrl = undefined } = {}) {
  // `apiUrl` is for tests, which point the real SDK at a stand-in on this machine. The server never sets it.
  const clerk = createClerkClient({ secretKey, publishableKey, telemetry: { disabled: true }, ...(apiUrl ? { apiUrl } : {}) });
  return async (userId, orgId, { signal } = {}) => {
    // With a signal, giving up cancels the request itself. Without one, nothing is different.
    const list = await withAbort(signal, () => clerk.users.getOrganizationMembershipList({ userId, limit: 100 }));
    return membershipIn(list, orgId);
  };
}

/** Reads one answer out of a user's membership list (see clerkMembership). */
export function membershipIn(list, orgId) {
  const found = list.data.find((x) => x.organization.id === orgId);
  if (found) return typeof found.id === "string" && found.id !== "" ? found.id : true;
  if (!(list.totalCount <= list.data.length)) throw new Error("the membership list is incomplete");
  return null;
}
