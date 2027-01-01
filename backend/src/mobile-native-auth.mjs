// The mobile app's NATIVE sign-in door (email + password handled by Clerk inside the app, no browser). A separate verifier from the browser
// session verifier (auth.mjs createSessionVerifier) on purpose: it never sets the browser's authority, and the browser verifier refuses its tokens.
//
// What the app sends is a Clerk JWT-template token minted for THIS app: Clerk signs it, and the template fixes `aud` to the value configured
// here. The audience is the binding: a browser session token has no `aud`, an OAuth token for /mcp names another one, so neither is accepted
// here and this one is accepted nowhere else. The template is created once in the Clerk dashboard (see NATIVE-AUTH.md); nothing in it comes from
// the phone. Identity is the verified `sub`; the organization is the person's own workspace (workspaces.mjs), never a claim. Membership, role and the disconnect kill switch are re-checked on every request by admit().
import { verifyToken } from "@clerk/backend";
import { SCOPE_READ } from "./config.mjs";

export const NATIVE_CLIENT_ID = "nexus-mobile-native";
const JWT_TEMPLATE_CATEGORY = "cl_B7d4PD222AAA"; // the SDK's JWT_CATEGORY_JWT_TEMPLATE
const b64json = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/**
 * @param audience  the exact `aud` the template sets (config: mobile.native.audience)
 * @param authorizedParties  optional allowlist for `azp`; when a token carries one it must be listed
 * @param workspaceFor  async (userId) => the organization id of this person's own workspace, created on first use (never read from the phone)
 * @param jwtKey  tests only
 */
export function createNativeVerifier({ secretKey, issuer, audience, authorizedParties = [], store, workspaceFor, jwtKey = undefined, maxLifetimeSeconds = 3600 }) {
  if (typeof audience !== "string" || audience.length < 8) throw new Error("native: an audience of at least 8 characters is required");
  return async function verifyNative(authorization) {
    const fail = (reason) => ({ ok: false, reason });
    const m = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization ?? "");
    if (!m) return fail("no bearer token");
    let header, payload;
    try {
      const [h] = m[1].split("."); header = b64json(h);
      payload = await verifyToken(m[1], { secretKey, ...(jwtKey ? { jwtKey } : {}) }); // signature, expiry, not-before
    } catch { return fail("verification failed"); }
    if (header.typ !== "JWT" || header.alg !== "RS256") return fail("wrong token type");
    if (header.cat !== JWT_TEMPLATE_CATEGORY) return fail("not a JWT-template token"); // Clerk marks template tokens with this category; session tokens carry another
    if (payload.iss !== issuer) return fail("wrong issuer");
    const aud = [payload.aud].flat();
    if (aud.length !== 1 || aud[0] !== audience) return fail("wrong audience");
    if (payload.azp !== undefined && !authorizedParties.includes(payload.azp)) return fail("wrong authorized party");
    for (const k of ["sub", "sid", "jti"]) if (typeof payload[k] !== "string" || payload[k] === "") return fail(`no ${k}`);
    if (typeof payload.exp !== "number" || typeof payload.iat !== "number" || typeof payload.nbf !== "number") return fail("time claims missing");
    if (payload.exp - payload.iat > maxLifetimeSeconds) return fail("token lifetime too long");
    if (payload.sts === "pending" || payload.act !== undefined) return fail("session not usable");
    if (store.isTokenRevoked(payload.jti) || store.isTokenRevoked(`sid:${payload.sid}`)) return fail("signed out");
    let orgId;
    try { orgId = await workspaceFor(payload.sub); } catch { return fail("workspace unavailable"); }
    if (typeof orgId !== "string" || orgId === "") return fail("no workspace");
    return { ok: true, jti: payload.jti, sid: payload.sid, expiresAt: payload.exp,
      principal: { userId: payload.sub, clientId: NATIVE_CLIENT_ID, scopes: [SCOPE_READ], orgId, viaSession: true, channel: "app" } };
  };
}

/** One mobile verifier over both doors. The token's own `aud` picks the door; either door fails closed. */
export function combineMobileVerifiers({ oauth, native, audience }) {
  return async (authorization) => {
    const m = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization ?? "");
    let aud;
    try { aud = [b64json(m[1].split(".")[1]).aud].flat(); } catch { return { ok: false, reason: "unreadable token" }; }
    if (aud.includes(audience)) return native(authorization);
    return oauth ? oauth(authorization) : { ok: false, reason: "wrong audience" };
  };
}
