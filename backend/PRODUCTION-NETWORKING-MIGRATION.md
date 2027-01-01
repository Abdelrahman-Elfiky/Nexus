# Production networking migration (NOT DONE; nothing live was changed)

Today: Cloudflare Quick Tunnel (`*.trycloudflare.com`, new random hostname each start, no uptime promise) in front of a laptop backend, and a Clerk DEVELOPMENT instance (`example-app-0000`).

## 1. Everything that depends on the origin or the Clerk instance
| Item | Where | Changes at migration |
|---|---|---|
| Public origin | `NEXUS_PUBLIC_ORIGIN` env var (`src/config.mjs`); must be https, no path | new stable `https://api.<domain>` |
| MCP resource / audience `<origin>/mcp` | derived from the origin; Clerk OAuth access tokens carry it | re-issued automatically; every Claude connection must be reconnected |
| Mobile audience `<origin>/api/mobile` | `mobileAudience()` | same |
| Clerk issuer | `issuerFromPublishableKey(config.json publishableKey)` | production publishable key |
| Clerk secret key | `src/secret.mjs` REFUSES anything not `sk_test_` | remove/replace that guard deliberately; store the production key only in the host's secret store |
| Mobile OAuth app (client id `<mobile-oauth-client-id>`) | `config.json mobile.clientIds`; app `--dart-define NEXUS_OAUTH_CLIENT_ID` | create a new OAuth app in the PRODUCTION Clerk instance; new client id in both |
| Redirect URI `app.nexus.mobile://oauth2redirect` | `AuthConfig.defaultRedirect`, Android manifest, Clerk OAuth app | register the same value in production Clerk; iOS must claim the same scheme |
| Native auth template/audience | `config.json mobile.native` (`nexus-mobile-native-v1`) | recreate in production Clerk |
| Flutter build values | `--dart-define` NEXUS_OAUTH_ISSUER / CLIENT_ID / AUDIENCE / API origin | production values; release manifest already has INTERNET |
| Claude connector (MCP) | the URL customers add in Claude: `<origin>/mcp`. Claude registers itself with Clerk's OAuth server; dynamic client registration is OFF today | BLOCKER: decide the registration path for customers' Claude clients (enable DCR in production Clerk, or a registered connector) |
| Public route allowlist | `src/public-guard.mjs`: only `/mcp`, `/.well-known/*`, `/api/mobile/*` | keep; re-test through the real edge |
| Data directory | `data/` on the laptop disk | production host with backups, encryption at rest, retention |
| Logs | stdout | collected with rotation, no tokens/content |

## 2. Ordered plan (each step needs the owner)
1. Choose and buy a domain; pick a host (VM or container) that is always on. (Owner action.)
2. Create a Cloudflare named tunnel or a reverse proxy with a real certificate on `api.<domain>`, forwarding only the allowed paths. (External.)
3. Create the production Clerk instance; recreate the OAuth app, native template, allowed redirect, and decide DCR for Claude. (External.)
4. Change the key guard in `src/secret.mjs` to accept production keys only when an explicit production flag is set, with a test that a test key is refused in production mode.
5. Dry-run with a staging origin (`staging.<domain>`) and a staging Clerk instance before touching production.
6. Run `node scripts/verify-public.mjs` against the staging origin; run the two end-to-end flows (phone sign-in; Claude connect, propose, approve).
7. Build the release app with production `--dart-define` values and the signing key (docs/ANDROID-RELEASE.md in the mobile repo).
8. Cut over: customers reconnect Claude (the audience changed).

## 3. Risks
Quick Tunnel hostnames change on restart: the phone app's API origin and every Claude connection break. Single laptop host: no availability. Data migration: copy `data/` once, stop writers first, keep the lock files consistent.


## Addendum 2026-12-29 — Claude client registration (CIMD/DCR)
The development Clerk instance advertises Client ID Metadata Documents with the `none` auth method and no DCR endpoint (`node scripts/check-claude-readiness.mjs`, read-only). Before any customer is onboarded, run the same check against the **production** issuer and `clerk agents mcp check <resource URL> --instance prod`. See `CLAUDE-SELF-SERVICE.md`. Not verified against production.
