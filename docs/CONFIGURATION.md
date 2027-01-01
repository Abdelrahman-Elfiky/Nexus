# Configuration reference

Nothing secret is stored in this repository. There are four kinds of values.

## 1. Public values in `backend/config.json` (committed as placeholders)

| Key | Meaning | Where to get it |
|---|---|---|
| `publishableKey` | Clerk **publishable** key `pk_test_…`. Public by design; it also tells the backend which Clerk host (issuer) to trust. Only development keys are accepted. | Clerk dashboard → API keys |
| `scriptClientId` | Client id of the optional scripted OAuth client used by developer scripts (`src/preflight.mjs`, `src/oauth-client.mjs`). | Clerk → OAuth applications (see `backend/CLERK-SETUP.md`) |
| `port` | Local listening port (default 8787). | — |
| `mobile.clientIds` | OAuth client id(s) of the mobile application (browser sign-in path). Mobile sign-in is off while this is empty/placeholder. | Clerk → OAuth applications (`backend/R2-SIGNIN-SETUP.md`) |
| `mobile.native.audience` / `template` | Audience (`nexus-mobile-native-v1`) and name (`nexus-mobile`) of the Clerk JWT template used by in-app email sign-in. | Clerk → JWT templates (`backend/NATIVE-AUTH.md`) |
| `requestMembershipTimeoutMs` | Upper bound of a live Clerk membership lookup per request. | — |

The shipped values decode to `example-app-0000.clerk.accounts.dev` and `REPLACE_WITH_…`. `scripts\start-backend.ps1`, `scripts\build-apk.ps1` and `scripts\check-repo.mjs` refuse to work with them
(the checker also refuses to let a *real* instance be committed).

## 2. Environment variables (backend, run time)

Listed in `backend/.env.example`. The important one is `NEXUS_PUBLIC_ORIGIN`: the public `https` origin (no path) of this backend. Unset, the MCP resource is `http://localhost:8787/mcp` (local only).
Production needs both `"environment": "production"` in `config.json` **and** `NEXUS_ENVIRONMENT=production` **and** `NEXUS_PUBLIC_ORIGIN`; either alone is refused.

## 3. Build-time values of the mobile app (`--dart-define`, public values only)

| Define | Meaning | Set by |
|---|---|---|
| `NEXUS_API_ORIGIN` | https origin of your backend. **Required** in release builds; release builds with `http`, `localhost`, a path or credentials refuse to start. | `scripts\build-apk.ps1 -Origin` |
| `NEXUS_CLERK_PUBLISHABLE_KEY` | Clerk publishable key (native sign-in). Secret keys (`sk_…`) are rejected by the script. | from `backend\config.json` |
| `NEXUS_OAUTH_ISSUER` | `https://<your Clerk frontend host>` | derived from the publishable key |
| `NEXUS_OAUTH_AUDIENCE` | `<origin>/api/mobile` | derived from the origin |
| `NEXUS_OAUTH_CLIENT_ID` | mobile OAuth client id | `config.json` → `mobile.clientIds[0]` |

There is no hidden default: a build with no origin shows an explanatory screen and makes no network request. (`mobile/test/release_backend_config_test.dart`.)

## 4. Secrets (never in Git)

| Secret | Where it lives | How to create |
|---|---|---|
| Clerk secret key `sk_test_…` | `backend/secrets/clerk-secret.dpapi` — DPAPI-encrypted for one Windows user on one computer | `backend\scripts\set-secret.ps1` |
| Android release keystore + passwords | `mobile/android/key.properties` + a `.jks` you create | `mobile/docs/ANDROID-RELEASE.md` |
| Claude / Clerk tokens | Held by the clients; never by this repository | — |
| Data | `backend/data/` (local store), `backend/.state/` (logs and runtime files) | created at run time, git-ignored |

`.gitignore` excludes all of the above plus `.env*`, `*.jks`, `*.keystore`, `*.pem`, `*.dpapi`, `local.properties` and `settings.local.json`. `scripts\check-repo.mjs` fails the check if any of them
or any secret-shaped text would be published.
