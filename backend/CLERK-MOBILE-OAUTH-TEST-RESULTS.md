# Clerk mobile OAuth: controlled test results

Date: 2026-12-22. Environment: Clerk **development** instance only, one test user, one temporary public OAuth application (now deleted).
No Nexus source or configuration was modified. No token, code, secret or personal value appears in this file; claim **names and types** and
pass/fail outcomes only. Raw run output was kept in memory and in a harness task log that contains only those safe lines.

## 1. Actual test configuration
- Application: one **public** OAuth application, name marked as temporary. Scopes: `nexus:dashboards.read`, `user:org:read`, `offline_access`
  (write, email and profile scopes were removed at creation). Device authorization grant **off**, consent screen **on**. No client secret was used or
  copied. (Clerk displayed a secret once at creation although the app is public; it was never used.)
- No instance-wide setting, existing application, JWT template, role or membership was changed. Existing applications ("Claude Code" CIMD client and
  "nexus-poc-script") were not touched.
- Redirect URIs tried on the temporary app only (section 5). Flow: Authorization Code + PKCE S256 through a one-shot receiver bound to `127.0.0.1:53682`,
  one callback, `state` validated, code and tokens in memory only, resource parameter `https://nexus-mobile-api.test/api` (a made-up audience).
- Discovery metadata (public): `code_challenge_methods_supported: ["S256"]`; grants `authorization_code`, `refresh_token`, device code; token endpoint
  auth methods include `none`; revocation endpoint advertised; `authorization_response_iss_parameter_supported: true`; no resource-indicator or
  introspection endpoint advertised; ID-token claims list includes `org_id`.

## 2. OAuth and PKCE behavior (VERIFIED by running it)
- Callback: `state` matched; the `iss` response parameter was present and equal to the instance issuer; no error.
- Code exchange as a public client with the PKCE verifier and **no secret**: HTTP 200. Response fields: `access_token`, `refresh_token`, `expires_in`,
  `scope`, `token_type` (bearer). No `id_token` (no `openid` scope requested).
- Authorization-code replay: rejected (`invalid_grant`). Receiver closed right after the single callback; port 53682 was not listening afterwards.
- Not tested: an exchange with a wrong verifier or a plain (non-S256) challenge (the metadata says S256 only).

## 3. Access token claims and validation
Format: **JWT**, header `alg RS256`, `typ at+jwt`, `kid` present. Lifetime: `expires_in` 86400 seconds (24 hours), same after every refresh.

| Claim | Type | Observation |
|---|---|---|
| `iss` | string | equals the instance issuer |
| `aud` | string | present; equals the requested `resource` value |
| `sub` | string | a Clerk user id (`user_` form) |
| `client_id` | string | equals the temporary application's client id |
| `scope` | string | space-separated granted scopes (order not stable between tokens) |
| `org_id` | string | present (the user granted `user:org:read`) |
| `exp`, `iat`, `nbf` | number | standard |
| `jti` | string | present; **changes at every refresh** |
| `azp` | not present | |
| `sid`, session/grant identifier | not present | only `jti` exists |
| `granted_orgs` | not present | only one organization was available/granted |
| `o` (session-token org structure) | not present | |
No roles or permissions are carried. Org claim is the snapshot made at consent (see section 9).

Validation through **Nexus' own `createVerifier`** (imported read-only, offline key from the instance JWKS): **NOT VERIFIED.** Every token, including with the
correct audience, returned `token-verification-failed`. Because the correct-audience case failed too, this is a defect of my harness (most likely the SDK's
OAuth-token path wanting something my dummy secret key could not provide), not evidence about Nexus. It means two required checks are **not demonstrated
by this run**: that Nexus' verifier accepts a real Clerk app token, and that it rejects an absent or wrong audience on a real token. The code path
(`aud.includes(resource)`) is covered by the existing offline tests with synthetic tokens; a real-token confirmation needs a second authorization run
with a corrected harness (separate approval, since the approved scope was one callback).

## 4. Audience verification
- VERIFIED: with Include Audience in effect for this application, `aud` equals the `resource` sent at authorization, and **persists after refresh both
  with and without the `resource` parameter**.
- VERIFIED (important finding): Clerk accepted an **arbitrary, unregistered `resource` value**. Nothing ties an application to an audience.
  Therefore any holder of the mobile client id could ask for a token whose `aud` is the **MCP resource** (inferred; not attempted). Audience alone
  does not isolate surfaces. Nexus must also **allowlist `client_id` per surface**: the MCP verifier must reject the mobile client id, and the mobile verifier
  must accept only the mobile client id with the app audience.
- NOT VERIFIED: a token with no `aud` (needs a request without `resource` at authorization; every token here carried `aud`).
- NOT VERIFIED on a real token: rejection of a wrong audience by Nexus' verifier (see section 3).

## 5. Redirect URI findings (dashboard acceptance on the temporary app, saved and persisted)
| URI form | Result |
|---|---|
| `https://app.nexus-mobile.test/oauth/callback` (App Link / Universal Link style) | **accepted and saved** |
| `com.nexus.mobile.test://oauth2redirect` (reverse-domain scheme, two slashes) | **accepted and saved** |
| `com.nexus.mobile.test:/oauth2redirect` (single slash, the common Android form) | **rejected**: "redirect uris must be a valid url" |
| `http://127.0.0.1:53682/callback` (loopback with port) | **accepted, saved and worked end to end** |
Limits: Clerk only stores the string. Whether **Android App Links / iOS Universal Links** actually open the app needs the real domain's `assetlinks.json` /
`apple-app-site-association` and a device; this was NOT tested and no domain was configured. Only the loopback flow ran. Custom schemes must use the `//` form.

## 6. Refresh-token rotation findings
- VERIFIED: each refresh returns a new refresh token and a new access token (different `jti`); `scope` and `aud` persist.
- VERIFIED: presenting an old refresh token (R0, two generations old by then) was rejected (`invalid_grant`), both immediately and after 70 seconds.
- VERIFIED: after that attempt the **newest** refresh token was also rejected (`invalid_grant`): the whole authorization was revoked (reuse detection works).
- NOT VERIFIED: the **grace period**. R0 was two generations old, not the most recent replaced token, so the documented grace allowance did not apply;
  the test could not distinguish "revoked by the first reuse" from "revoked by the second". A proper grace test needs a fresh grant (reuse the single
  previous token immediately after one rotation).
- Refresh lifetime and whether lifetimes are configurable were not tested (the access token is fixed at 24 h in this run).

## 7. Revocation findings
- Reuse detection revoked the grant (section 6). Calls to `/oauth/token/revoke` afterwards returned HTTP 200 for both tokens (consistent with
  RFC 7009 behavior of answering 200 for already-invalid tokens). **Explicit revoke of a live refresh token and its effect was NOT tested**, because reuse
  detection had already ended the single grant.
- Introspection `POST /oauth/token_info` with the token and client id: **HTTP 401** every time (before and after revocation), so it is not usable
  as a public client in this form; whether a different authentication method works is NOT VERIFIED.
- Whether an already issued access token keeps working after grant revocation was **NOT demonstrated** (the verifier harness failed and introspection was
  unavailable). Clerk's documentation says JWT access tokens stay valid until `exp` unless the resource server checks revocation.
- Administrator-side grant revocation (Backend API) was not tested.

## 8. Per-device identification findings
**No grant, session or device identifier exists in the access token.** The only per-token id is `jti`, which changes at every refresh, so it cannot
identify a device or a grant. No endpoint was found that lists or revokes a user's grants. Independent per-device revocation is **NOT demonstrated and not
possible from the token alone**. Only one grant existed, so independence between devices could not be tested at all. Consequence: the first release can
only offer "disconnect all my phones" (Nexus' existing `setRevoked(userId, client)`), plus each device revoking its own refresh token.

## 9. Differences between actual behavior and the architecture documents
| Document statement | Actual |
|---|---|
| Access token ≤ 15 minutes | **24 hours**, not shortened by anything tested |
| Audience isolates `/mcp` from the mobile API | Clerk accepts any `resource`; audience is **not** a registration. Nexus must also allowlist `client_id` per surface (new requirement) |
| Token carries a grant/session id for per-device revocation | Only `jti` (changes per refresh) |
| `azp` may help identify the client | `azp` absent; `client_id` is the usable identifier |
| HTTPS App Link redirect usable | URI accepted by the dashboard; actual App Link behavior not tested |
| Android custom-scheme form `scheme:/path` | rejected; `scheme://host` form only |
| Refresh rotation with reuse detection | verified (reuse revoked the whole authorization); grace period unverified |
| Organization claims are a consent-time snapshot, no role | consistent: `org_id` string only, no role; Nexus must still check live membership |
| Nexus verifier accepts real Clerk app tokens | **not demonstrated** (harness failed on all tokens, including correct audience) |

## 10. Cleanup confirmation
- Receiver: exited with code 0; port 53682 not listening afterwards (only a closing socket); no node processes remain.
- Grant: revoked by reuse detection; explicit revoke calls to the revocation endpoint returned 200 for both tokens.
- Temporary application: **deleted** through the dashboard (the confirmation dialog named the temporary app) and **confirmed absent** from the OAuth
  applications list; the two pre-existing applications remain.
- The screenshot file that had captured the one-time client secret was removed from the tool results folder and confirmed gone. Other screenshots from the
  session show only the non-secret client id and settings.
- No tokens, codes, verifiers or secrets were written to disk or printed. The helper script (no secrets, client id passed by environment) remains in the scratchpad.
- Nexus: no source/config change, no consent granted, no egress, nothing committed or pushed (HEAD `9d247e7`; uncommitted work preserved).

## 11. Recommendation
**Proceed with OAuth Authorization Code + PKCE, with these conditions; the fallback is not needed on present evidence.**
Verified: public client + PKCE S256 without a secret; a registered client identity (`client_id` claim); audience carried when requested; JWT `at+jwt`;
rotating refresh tokens with working reuse detection; code replay rejected; loopback, HTTPS and `//`-scheme redirects accepted.
Conditions and open items before any implementation:
1. **Allowlist `client_id` per surface** in Nexus (mobile client only on the app path; MCP verifier rejects it) because Clerk does not bind clients to audiences.
2. **Do not rely on token expiry** (24 h). Authoritative controls stay Nexus-side: per-request membership lookup, `setRevoked`, audience + client allowlist,
   scope allowlist. Consider a Nexus-enforced maximum token age from `iat`.
3. Re-run, with approval, a **second single authorization** to settle what this run could not: Nexus verifier acceptance of a real token and wrong/absent audience
   rejection; the refresh grace window; explicit revoke of a live refresh token; whether an old access token still verifies after revocation; any admin-side grant
   revocation. Fix the harness first (use the SDK's supported verification path for OAuth JWTs).
4. Test real **Android App Links / iOS Universal Links** on a controlled domain with a device or emulator before choosing HTTPS redirects over the loopback/`//`-scheme forms.
5. Plan the first release around "disconnect all my phones"; per-device disconnect is not possible with this token.
6. Decide the audience/`resource` value and instance "Include Audience" setting formally (currently effective for this application; the instance-level setting was not changed or inspected beyond its observed effect).
Nothing was implemented. Waiting for your approval before any Nexus code change.

---

# Second run (2026-12-22): verifier diagnosis and remaining checks

One new temporary public app (same scopes, loopback redirect only, no secret), one test-user authorization, PKCE S256, tokens in memory only. The app was deleted afterwards.
Run 1's section 3 statement "Nexus verifier: NOT VERIFIED" is superseded by the diagnosis below. No Nexus source or config was changed.

## A. Exact verifier failure diagnosis (VERIFIED)
- **Stage: signature verification, because of the key format handed to the SDK.** Offline with a synthetic token, `createVerifier` accepted the offline key as a **PEM** and rejected it as a **JWK** string.
  The Clerk SDK's own message for the JWK case: "JWT signature is invalid" (`token-verification-failed`). Issuer, audience and client checks were never reached.
- Run 1's harness passed the instance JWKS entry as a JWK. That was the harness fault. The verifier is not at fault: in production the SDK fetches keys itself, and `jwtKey` exists only for offline tests, which use PEM.
- Run 2 converted the real JWKS key to PEM and the SDK returned `authenticated: true` for the real Clerk token. No Nexus change was needed.
- Limit: the SDK reports a single `token-verification-failed` reason for signature and audience failures, so a rejection's reason string alone does not tell you which stage failed.

## B. Required verification results (real tokens unless stated)
| Check | Result |
|---|---|
| Correct issuer, signature, audience, mobile client id and scopes accepted | **VERIFIED**: real token accepted by Nexus `createVerifier` (resource = mobile audience). Principal keys: `userId`, `clientId`, `scopes`, `orgId`. Scopes were the 3 granted. |
| Wrong audience rejected | **VERIFIED**: the same real token checked against the MCP resource was rejected. |
| Missing audience rejected | **NOT VERIFIED on a real token**: every real token carried `aud`; an authorization without `resource` was not made (one authorization only). The existing offline test "audience: wrong and missing are refused" covers it with synthetic tokens (not re-run in this session). |
| Mobile client id rejected on `/mcp` even if the token has the MCP audience | **PARTLY**. Existing `createVerifier` has **no client allowlist**: it accepted the real token whose `client_id` was not in the allowlist I applied (the verifier returned "accepted", my proposed allowlist then rejected). So the rejection exists only in the **proposed** layer (a harness wrapper, not Nexus code). A real mobile-client token with the MCP audience could not be obtained: refresh with `resource` set to the MCP value returned `invalid_target`, i.e. **the audience is bound to the grant after authorization and cannot be changed at refresh**. Whether authorization itself would issue the MCP audience to the mobile client was **not tested** this run; run 1 showed an arbitrary unregistered `resource` is accepted at authorization, so assume yes. |
| Non-mobile client id rejected on the mobile path | **LOGIC VERIFIED, not with a second real client**: the proposed allowlist check rejected the real token's `client_id` when the allowlist held another id. No token from another client was obtained (one app only). |
| Membership and role still derived server-side | **NOT VERIFIED live**. The real token's principal contains `orgId` (consent-time snapshot) and **no role**. Live membership lookup needs the Clerk Backend API with a real secret key, which was not used. Existing offline tests cover `admit()`; not re-run now. |
| Explicit grant revocation | **PARTLY**: revoking the **access token** at `/oauth/token/revoke` returned **HTTP 400** (unsupported or not accepted for access tokens). Explicit revocation of a live **refresh token** was **NOT VERIFIED** (reuse detection had to be last; run 1 only saw 200 on already dead tokens). |
| Refresh rotation | **VERIFIED** in run 1 (new refresh and access tokens, new `jti`). In run 2 the refresh keeping the mobile `resource` worked and kept `aud`; a rotation just before reuse succeeded. |
| Grace period | **NOT VERIFIED**: the first refresh attempt failed with `invalid_target`, so no rotation happened, and the next presentation of the "old" token was simply the current token. The later reuse check waited 70 s, which is past the documented 60 s maximum, so it also did not probe the window. |
| Reuse detection (last) | **VERIFIED**: after one rotation and 70 s, presenting the replaced token returned `invalid_grant` and the newest token then also returned `invalid_grant` (whole grant revoked). |

## C. New findings
1. **Clerk has a live validity check for access tokens: `GET /oauth/userinfo`.** With the 3 scopes it returned **200** for a valid access token, **200 after the access-token revoke attempt**, and **401 after the grant was revoked**. Meanwhile **local JWT verification still accepted that access token**. Confirmed: a revoked grant's access token stays accepted by offline verification until `exp` (up to 24 h). If Nexus needs prompt revocation it must either call userinfo (a network call per check or short cache), or rely on its own `setRevoked`/per-device state, or shorten lifetime if Clerk allows.
2. Audience is **bound to the grant** at authorization; refresh cannot change it (`invalid_target`). Good for token substitution; but the binding is only as strong as what the app may ask for at authorization.
3. Access-token revocation at the revocation endpoint is not supported as called (400). Plan for refresh-token revocation only.
4. Per-device identification: unchanged. Only `jti`, which changes every refresh. No grant or session id in the token.

## D. Updated differences from the architecture documents
- Existing Nexus verifier needs a **per-surface `client_id` allowlist** added; today it accepts any client id for a valid audience.
- Audience binding at refresh is stronger than I assumed in run 1.
- Offline verification cannot see revocation; userinfo can. Document this in the design.

## E. Cleanup confirmation (second run)
- Receiver exited with code 0, port 53682 not listening, no node processes.
- Grant: revoked by reuse detection; explicit revoke calls to dead refresh tokens were sent in cleanup.
- Temporary app 2: **deleted** (dialog named it exactly) and **confirmed absent** from the list; "Claude Code" and "nexus-poc-script" remain untouched.
- Secret screenshot: no screenshot of the creation dialog was taken this time; the dialog was closed by script without capture. Run 1's secret screenshot remains deleted. A later screenshot shows only a masked secret field.
- No token, code or secret written to disk or printed. Nexus untouched, nothing committed or pushed (HEAD `9d247e7`, uncommitted work preserved, no egress switches file).

## F. Still unverified (would need a third authorization, not requested)
Missing-audience on a real token; whether the mobile client can be issued the MCP audience at authorization; a second real client; live membership lookup; explicit refresh-token revocation on a live grant; the true grace-window behaviour; Android App Links / iOS Universal Links.
Recommendation unchanged: proceed with OAuth PKCE with the conditions in section 11, plus condition 7: add the per-surface client allowlist, and decide how Nexus handles revoked grants given offline verification cannot see them. Nothing was implemented.


---

# Clarification of evidence statements (added with architecture revision 2; historical results above are unchanged)
- Second-run section A says "in production the SDK fetches keys itself". That comes from the code comment in `src/auth.mjs` and the SDK design; it was **not exercised live** (no real secret key was used). Only the offline PEM path was run against a real Clerk token.
- "Revoking an access token returned HTTP 400": the observed fact is the status code only; "unsupported for access tokens" is an inference.
- "Audience is bound to the grant": observed only for a refresh with a different `resource`; whether a mobile client can obtain a different audience at authorization was not tested.
