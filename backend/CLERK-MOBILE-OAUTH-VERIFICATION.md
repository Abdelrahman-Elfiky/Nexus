# Clerk mobile OAuth feasibility verification

Scope: verification only. Nothing in Nexus or Clerk was changed. **No development-instance observation was made**: the remaining open points
can only be settled by creating an OAuth application and performing a sign-in, both of which this approval forbids (see section 9).
Evidence is from Clerk's official documentation pages listed at the end (read via a documentation-fetch helper; statements are paraphrased).
No token values, codes, secrets or personal data appear here. "Not stated" means the pages do not say; it is not evidence either way.

Status key: VERIFIED (documentation states it) · NOT SUPPORTED (documentation contradicts it) · NOT VERIFIED (not stated, needs a dev-instance test).

## 1-3. Assumptions from MOBILE-AUTH-ARCHITECTURE.md

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 1 | A manually registered **public** OAuth application can use Authorization Code + PKCE S256 | **VERIFIED** | A "Public" flag allows code exchange without a client secret (Dashboard; API `public`; object field `isPublic`). "Public" alone does not enforce PKCE; a per-app "Require PKCE" (`pkceRequired`) and an instance-level "Require PKCE" exist. The instance setting rejects requests without PKCE or with a method other than S256, and is on by default for newly created instances (not for older ones). Discovery metadata lists only `S256`. |
| 2 | HTTPS App Links / Universal Links usable as redirect URIs | **NOT VERIFIED** | The docs say only that an app has a `redirectUris` array. Allowed forms (https claimed links, custom schemes, localhost, http) are not described. Separate, unrelated finding: Clerk's *own native sign-in SDKs* use non-HTTP callback schemes and reject http/https/universal links, but that concerns Clerk's SDK flows, not OAuth-application redirects, so it must not be assumed to apply. |
| 3 | Access tokens are `at+jwt` with `iss`, `aud`, `exp`, `sub`, scopes, `client_id` | **PARTLY VERIFIED** | Verified in docs: JWT is the default format; header `typ` is `at+jwt`; `exp` exists; `aud` appears only when "Include Audience" is on **and** the client sent a `resource` parameter; org claims `org_id` and `granted_orgs`. **Not stated for access tokens:** `iss`, `azp`, `sub`, `scope`, `client_id`, any session/grant identifier. (The discovery document lists `sub, iss, aud, exp, iat, email, name, org_id` as supported claims, but for the ID token/discovery, not explicitly for access tokens.) Note: Nexus' existing OAuth verifier already reads `iss`, `aud`, `client_id`, scopes; that this matches real Clerk tokens needs a real token to confirm. |
| 4 | Separate audience per surface (mobile API vs `/mcp`) | **VERIFIED (mechanism), NOT VERIFIED (scope of setting)** | The client sends an RFC 8707 `resource` parameter; with "Include Audience" on, `aud` equals that resource, and resource servers pass `audience` to the SDK to enforce it (without it the SDK does not check which server the token was meant for; Nexus already pins `aud` itself). Whether "Include Audience" is per application or instance-wide is not stated. A token from a client that sends no `resource` has no `aud`: Nexus must reject that. |
| 5 | Access token lifetime ≤ 15 minutes | **NOT SUPPORTED as assumed** | Documented lifetime: access token **1 day**; refresh token **10 years**; authorization code 10 minutes; ID token 1 day. Whether these are configurable is **not stated**. |
| 6 | Refresh tokens rotate, with reuse detection | **VERIFIED** | Every refresh returns a new access and refresh token and the old refresh token stops working. Presenting a replaced token outside the grace period is rejected and the authorization's access and refresh tokens are revoked (event `oauth_token.revoked`, reason `refresh_token_reuse`). Grace period is an instance setting of 0-60 seconds; 30 s default for new instances, 0 for older ones; only the most recent replaced token is accepted, only at the token endpoint. Refresh tokens require `offline_access`, which Clerk always includes. |
| 7 | Grant-level revocation | **PARTLY VERIFIED** | A client can revoke its refresh token at `/oauth/token/revoke`; this ends that grant's future access tokens. Not stated: RFC 7009 conformance, an administrator-side API to revoke a given user's grant, revoking all grants of a client. |
| 8 | Independent per-device revocation | **NOT VERIFIED (likely only through the app's own refresh token)** | Each device gets its own authorization and refresh token, so a device can revoke itself. Nothing states a per-grant/session identifier in the access token, so Nexus cannot tell which device a request came from, and cannot revoke "device 2" from the server or another device. See section 6. |
| 9 | Backend can enforce immediate revocation without trusting org claims | **VERIFIED for Nexus' own revocation; JWT cannot be revoked at Clerk instantly** | See sections 5 and 7. |
| 10 | Clerk supports a separate registered mobile client identity | **VERIFIED** | OAuth applications are created manually (Dashboard, CLI or Backend API `POST /oauth_applications`: name, public, redirect URIs, scopes). Each has its own client ID. Custom scopes can be defined per application (the June 2025 changelog's "coming soon" is superseded by the current docs; the create-API page lists a narrower scope set than the overview, an unexplained inconsistency). Dynamic Client Registration also exists (public, unauthenticated, off unless published); it must stay off for Nexus' mobile client. |
| 11 | Native app does the sign-in in the system browser, Nexus sees no password | **VERIFIED (design property)** | Authorization-code flow against Clerk's hosted pages; consent screen on by default for new apps. |

## 4. Token claims (names and types only; no values)
Documented for the JWT access token: `org_id` (string), `granted_orgs` (array of `{id, name}`; present only when two or more organizations were
granted), `aud` (string or array; conditional as above), `exp` (number), header `typ` = `at+jwt` (string). **Organization claims exist only if the
user grants the `user:org:read` scope** and chooses up to five organizations they belong to on the consent screen; the chosen set is fixed at
consent and survives refresh. Not documented (must be observed): `iss`, `azp`, `sub`, `scope`/`scp`, `client_id`, `iat`, `nbf`, `jti`, `sid`.
For opaque tokens, Clerk's verification response (Backend API `POST /oauth_applications/access_tokens/verify`) returns the same org data and `aud`
when issued for a resource.

## 5. JWT or opaque access tokens for Nexus' revocation needs
- JWT: verified locally with the instance public key, no network call. Clerk's own pages state that a resource server that does not call Clerk
  keeps accepting a revoked JWT until it expires. With a documented **1-day** lifetime that window is long.
- Opaque: verified by a Clerk Backend API call each time, so Clerk-side revocation is immediate. Cost: one more network call per request beside the
  existing membership lookup (more latency, availability dependence; needs the same bounded/cancellable treatment). The current Nexus OAuth
  verifier **rejects opaque tokens** ("issuer and audience cannot be checked"), so using opaque means new verifier code that takes `aud` and the
  client/user from Clerk's verification response and fails closed if `aud` is absent.
- Nexus does **not** depend on Clerk-side token revocation for correctness: every request already checks `store.isRevoked(userId, clientId)` and
  current Clerk membership. Therefore **JWT is acceptable** (cheaper, simpler, same verifier shape), provided Nexus-side disconnect is the
  authoritative instant kill switch. **Opaque is the better choice only if** Clerk-side instant revocation of a stolen token is a hard requirement or
  the 1-day lifetime cannot be shortened. Recommendation: start with JWT + Nexus-side revocation; keep opaque as a configuration option decided after
  the lifetime question is answered.

## 6. Independent per-device revocation
- Possible today **per device by the device itself** (revoke its own refresh token at the revocation endpoint; rotation reuse also self-revokes).
- **Not demonstrated from the server or another device.** The docs name no grant/session identifier in tokens and no admin API to list/revoke one
  user's grants. Without an identifier Nexus cannot attribute requests to a device, so per-device "disconnect that phone" is NOT VERIFIED.
- Supported fallback (exists in Nexus now): `setRevoked(userId, <mobile client id>)` disconnects **all** of the person's phones instantly (blocks
  requests, closes streams, aborts in-flight work via the connection epoch), plus each device's refresh token expiring or being revoked.
- Possible refinement: the user's identifier in the access token is `sub`; if `jti` exists it could serve as a per-token marker but not a per-grant
  one (it changes at each refresh), so it is not a device identity.

## 7. Limits of organization claims; why Nexus must keep checking membership
Clerk's docs state that `org_id` / `granted_orgs` are **fixed at consent time**, are not updated when the user leaves an organization or the
organization is renamed or deleted, and carry **no role or permissions**; the resource server is told to check current membership and role itself
through the Backend API. Consequences for Nexus: (1) keep `admit()`'s per-request membership lookup, fail closed on lookup errors; (2) role stays
Nexus' own store value; (3) the token's `org_id` is only a *hint of which organization was granted*; for a user who granted several, Nexus must
define which organization a request is for (the claim `org_id` is the default one) and still verify membership in it; (4) a token without `org_id`
(user did not grant `user:org:read`) is refused, as today ("token names no organization"); (5) deleting a scope does not revoke issued access tokens
(docs), so Nexus' own scope allowlist must not rely on Clerk to withdraw scopes; (6) a consent decision of "one organization" must not become
access to organizations granted later.

## 8. Recommendation
**Proceed with OAuth Authorization Code + PKCE (Option B), conditionally**, and do **not** yet abandon the fallback:
1. Confirmed: public clients, PKCE S256 (enforceable), rotating refresh tokens with reuse detection, separate registered client identity, audience
   via RFC 8707 `resource`, custom scopes, current-membership checks remain necessary and already exist.
2. Must be settled by a dev-instance test before any implementation (needs approval to create a **test** OAuth application and one test sign-in):
   a. whether HTTPS App Links / Universal Links (or at least reverse-domain custom schemes, acceptable under RFC 8252 though weaker) are accepted
      as redirect URIs for a public app;
   b. the real claim set of the access token (`iss`, `sub`, `scope`, `client_id`, any session/grant id, whether `azp` appears);
   c. whether access-token and refresh-token lifetimes can be shortened, and whether "Include Audience" is per application;
   d. whether an administrator can revoke a user's grant (for the lost-device flow) and what `/oauth/token/revoke` accepts;
   e. whether consent for `user:org:read` and the organization choice behave as documented for a user with one and with several organizations.
3. **Change to the earlier design:** drop the "access token ≤ 15 minutes" assumption. With a 1-day lifetime, the architecture's security rests on the
   per-request checks already in Nexus (membership, `setRevoked`, scope allowlist, audience pin), not on token expiry; JWT remains acceptable on that basis.
   Add a Nexus rule to reject tokens lacking `aud`, and consider a Nexus-side maximum token age based on `iat` if Clerk exposes it.
4. If test 2a or 2b fails (no usable redirect, no stable client/user claims), fall back to Option A (Clerk native session tokens with a dedicated
   verifier) or investigate Option C.
5. Per-device disconnect is not guaranteed; plan the first release around "disconnect all my phones".

## 9. What was NOT done and what is needed for the remaining checks
No dev-instance inspection, sign-in, token decode or API call to Clerk was made, because every remaining check requires creating an OAuth application
(or reading settings only visible in the Dashboard behind the developer's own login) and a test sign-in, which this approval excludes. To finish, the
following exact permissions are needed: create ONE test public OAuth application in the Development Instance (name, redirect URIs, `S256`, scopes
`openid`, `offline_access`, `user:org:read`, `nexus:dashboards.read`; Include Audience on); sign in with the test user (no password handled by me; you
perform the sign-in); decode one issued access token locally and record **claim names and types only**; delete the test application afterward. None
of this was started.

## Sources (official Clerk documentation)
- https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth
- https://clerk.com/docs/guides/configure/auth-strategies/oauth/overview
- https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens.md
- https://clerk.com/docs/guides/development/machine-auth/token-formats.md
- https://clerk.com/docs/reference/backend/types/backend-oauth-application
- https://clerk.com/docs/reference/backend/oauth-applications/create
- https://clerk.com/changelog/2025-06-13-oauth-improvements
- (native redirect finding) https://clerk.com/docs/ios/reference/native-mobile/auth and https://clerk.com/docs/android/reference/native-mobile/auth
Not read: the client-ID-metadata-document, device-authorization, custom-consent-page and BAPI reference pages (linked from the above).
