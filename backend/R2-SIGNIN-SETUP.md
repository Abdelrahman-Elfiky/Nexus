## Status on 2026-12-23 (read this first)

- **Done by me in the Clerk dashboard (development instance, signed-in session you provided):** OAuth application "Nexus mobile" created: Public, consent screen on, scopes `nexus:dashboards.read`, `user:org:read`, `offline_access`, redirect URI `app.nexus.mobile://oauth2redirect`. Instance settings checked (not changed): Require PKCE on, JWT access tokens, Include Audience on. Public Client ID `<mobile-oauth-client-id>` is in `config.json` (`mobile.clientIds`) and in the installed debug app. The one-time client secret Clerk displayed was never copied, stored or used (public client; the app has no secret).
- **Verified on the Galaxy A15:** app installed; Account → Sign in opens the real Clerk page "Sign in to nexus-poc-test" in Chrome; a fake redirect with a wrong `state` is caught by the app's intent filter and refused ("Could not sign in", no token exchange).
- **Not done (needs you):** the actual login at Clerk, and the real server running. Port 8787 currently holds the isolated synthetic dev server (fake issuer) in your terminal tab; stop it and start the real server (`node src\server.mjs`, uses your DPAPI Clerk secret and `data\`) on 8787, keep `adb reverse tcp:8787 tcp:8787`, then Account → Sign in and log in with your Clerk user (an organization member).

# R2: real sign-in (Clerk OAuth, Authorization Code + PKCE). What exists, and the steps only you can do

## What the code does
- **App (mobile):** `Sign in` on the Account screen opens Clerk's authorize page in the phone's own browser (never an embedded page), with PKCE S256, a random `state`, the redirect `app.nexus.mobile://oauth2redirect` and `resource=<mobile audience>`. The app receives the code on that redirect, checks `state` (and `iss`), exchanges the code with the PKCE verifier (no client secret exists), stores the tokens in an Android-Keystore-encrypted vault, and refreshes the access token before it expires (single-flight, rotated refresh token stored before use). `Sign out` ends the token at Nexus, revokes the refresh token at Clerk and clears the vault.
- **Backend (backend):** `/api/mobile/v1/*` is the phone's door. It accepts only a Clerk access token whose **audience is `<origin>/api/mobile`**, whose **client id is in `config.json -> mobile.clientIds`**, signed by your Clerk instance (issuer pinned), unexpired (and not older than the 24 h limit), with the read scope. Every request then repeats the existing checks: live organization membership, Nexus's own role record, and the disconnect kill switch. The phone can: `GET me`, `POST logout` (kills that one token), list/read its own dashboards, and list/read/approve/reject its own proposals. It cannot reach destinations, groups, conversations, consent or tab control, and a mobile client id is refused on `/mcp`.
- Development pairing is unchanged and still the way to run the R1 workflow.

## Your steps (the only ones)
1. **Clerk dashboard -> OAuth applications -> Applications -> Add** (https://dashboard.clerk.com/~/oauth-applications). Development instance `nexus-poc-test` only.
   - Name: `Nexus mobile`
   - **Public**: on. **Require PKCE**: on. Consent screen: on.
   - Redirect URI, exactly: `app.nexus.mobile://oauth2redirect`
   - Scopes: `nexus:dashboards.read`, `user:org:read`, `offline_access` (if listed).
   - Copy the **Client ID** (public). There is no client secret to use; if Clerk shows one, ignore it and never paste it anywhere.
2. Same page, **Settings** tab: confirm **Include Audience** is on and **Access token format** is JWT (as in CLERK-SETUP.md).
3. Put the client id in `backend\config.json`, next to `publishableKey`:
   `"mobile": { "clientIds": ["<the Client ID>"] }`
   Then restart the real server the way you normally do. (Leave it out and `/api/mobile` answers 404: sign-in stays off.)
4. Build and install the app with sign-in configured (public values only):
   `powershell -File mobile\scripts\build-signin-debug.ps1 -ClientId <the Client ID> -Install`
5. Make sure `adb reverse tcp:8787 tcp:8787` is active (USB debugging). On the phone: Account -> Sign in -> sign in with your test user in the browser -> the app returns and shows "Signed in" with your organization and role.

If anything in Clerk is missing or refused (a plan limit, no `offline_access`, an unexpected field), stop and tell Claude exactly what the page says.

## What is and is not proven
Automated: PKCE (RFC vectors), state/callback/code exchange/refresh/rotation/single-flight/logout/expiry/failure handling against fakes (Flutter `test/auth_test.dart`); the backend door against synthetic tokens (`test/mobile-auth.test.mjs`); the app's HTTP client against the real backend app with a synthetic key (`test/mobile_live_test.dart`).
**Not proven until you complete the steps above:** that Clerk accepts this exact client, redirect and resource, and a real sign-in on the phone.
