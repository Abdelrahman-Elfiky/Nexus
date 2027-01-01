// AUTHENTICATION only: is this a genuine, current access token, issued by our Clerk instance, for this server?
import { withAbort } from "./abortable-fetch.mjs"; // first: the Clerk SDK keeps the fetch it finds when it loads
import { createClerkClient, verifyToken } from "@clerk/backend";
import { SCOPE_READ } from "./config.mjs";

const claims = (token) => {
  const part = token.split(".")[1];
  return part ? JSON.parse(Buffer.from(part, "base64url").toString("utf8")) : undefined;
};

// A failure to REACH Clerk (network down, DNS, timeout, its key set not loadable) says nothing about the token: it must never become "invalid token",
// or the client throws its sign-in away over an outage. Anything else that throws (a malformed token) is still a refusal.
const NET_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT"]);
export function isReachabilityError(e) {
  for (let x = e, i = 0; x && i < 5; x = x.cause, i++) {
    if (NET_CODES.has(x.code) || x.name === "TimeoutError" || x.name === "AbortError" || x.name === "FetchError") return true;
    if (/fetch failed|network|socket hang up|timed? ?out/i.test(String(x.message ?? "")) && x.name !== "TokenVerificationError") return true;
  }
  return false;
}
// The Clerk SDK reports "cannot load the key set" and "bad signature" with the SAME reason. For a token that otherwise looks like ours (right issuer, audience,
// not expired) we therefore ask the issuer directly whether it can be reached; if it cannot, the honest answer is "try again", not "sign in again".
let probeAt = 0, probeOk = true;
async function issuerReachable(issuer) {
  if (Date.now() - probeAt < 3000) return probeOk;
  try { const r = await globalThis.fetch(`${issuer}/.well-known/jwks.json`, { signal: AbortSignal.timeout(4000) }); probeOk = r.status < 500; }
  catch { probeOk = false; }
  probeAt = Date.now();
  return probeOk;
}
const unavailable = () => ({ ok: false, reason: "verification service unavailable", unavailable: true });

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
      if (!state.isAuthenticated) {
        // The SDK reports every failure alike. The token is refused either way; this only picks the most useful WORD for the log and the challenge,
        // reading the claims unverified (never trusted for anything but the wording).
        const u = claims(token);
        if (u && typeof u.exp === "number" && u.exp * 1000 < Date.now()) return fail("token expired");
        if (u && ![u.aud].flat().includes(resource)) return fail("wrong audience");
        if (state.reason === "jwk-remote-failed-to-load") return unavailable();
        if (!jwtKey && u && u.iss === issuer && [u.aud].flat().includes(resource) && !(await issuerReachable(issuer))) return unavailable();
        return fail(String(state.reason ?? "rejected by Clerk SDK"));
      }
      payload = claims(token);
    } catch (e) {
      return isReachabilityError(e) ? unavailable() : fail("verification error");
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
    return { ok: true, principal: { userId, clientId: auth.clientId ?? payload.client_id ?? "unknown", scopes, orgId: auth.orgId ?? payload.org_id ?? null }, expiresAt: payload.exp, jti: typeof payload.jti === "string" ? payload.jti : undefined };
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
