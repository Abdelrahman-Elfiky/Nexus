# Production onboarding plan — self-service Claude connectivity

Written 2026-12-29. Nothing here has been executed against a real provider. "Local" = proven by automated tests with synthetic customers.

## 1. Can an ordinary new customer connect their own Claude today?
**Not yet claimable.** Nexus's side is implemented and locally tested end to end for two brand-new synthetic customers (`test/customer-onboarding.test.mjs`, `test/customer-selfservice.test.mjs`): first sign-in provisions a workspace automatically, sharing is off, the customer enables it in the app, authorizes their own Claude client, Claude proposes a CSV bundle, the customer approves on the phone, another customer sees nothing. What is NOT proven: a real second Claude account through Claude Desktop, a production Clerk instance, a stable public origin. Until those are exercised the journey is "implemented, locally tested, not verified".

## 2. Customer journey and who acts
| Step | Actor | Automated by Nexus? |
|---|---|---|
| Install app, create account, sign in | Customer | Clerk-hosted sign-up in the app |
| Workspace + owner role | — | Yes, automatic on first sign-in (`src/workspaces.mjs`) |
| Turn on sharing with Claude (confirmation, off by default) | Customer, in app | App flow; cannot be automated by design |
| Add the Nexus connector in Claude (Settings → Connectors → custom connector, URL `https://<stable-host>/mcp`) | **Customer** | No. Nexus cannot push a connector into someone's Claude account |
| Sign in at the Clerk consent page when Claude asks | Customer | Clerk |
| Tap Allow for the connection in the app | Customer, in app | App flow |
| Attach CSVs in Claude Desktop, ask for a dashboard | Customer | Claude calls `propose_dashboard` |
| Review and approve in the app | Customer | App flow; mandatory |

Customer manual work that remains: add the connector URL once; sign in; two taps in the app. No operator action per customer is required **if** the production provider behaves as below.

## 3. Registration protocol (CIMD vs DCR) — what is known and what is not
- **Known (public metadata, read-only):** the *development* Clerk instance advertises CIMD, `none` auth, PKCE S256, no DCR endpoint. The developer's own Claude connected under exactly these conditions, which is real evidence that CIMD suffices for the Claude flow on that instance.
- **Per Anthropic's connector documentation:** Claude uses CIMD when the authorization server advertises it and allows `none`; otherwise DCR; otherwise the customer must enter a pre-registered client id (not self-service). Callback is Claude's own; the MCP server must answer 401 with `WWW-Authenticate: Bearer resource_metadata=…`, and the protected-resource `resource` must exactly equal the URL typed.
- **Nexus compatibility:** `/.well-known/oauth-protected-resource[/mcp]` returns `resource` and `authorization_servers:[issuer]`; 401 carries `resource_metadata`; tokens are validated for issuer, audience (= the `/mcp` URL), signature, expiry, client and membership. Covered by `claude-integration`, `mcp`, `mcp-e2e` tests.
- **NOT known:** that the *production* Clerk instance advertises the same. Do not assume. Verification (read-only, no secrets): `node scripts/check-claude-readiness.mjs https://<production frontend API host>` must print `selfService: true`. Also `clerk agents mcp check https://<host>/mcp --instance prod` (reports client registration). If the result is `mode: none`, DCR must be enabled by the operator in the Clerk dashboard (OAuth applications → enable dynamic client registration; this forces the consent screen on).
- A **stable public HTTPS origin is mandatory**: Claude's remote connectors are reached from Anthropic's side, the connector URL is stored per customer, and the token audience is that URL. A Quick Tunnel hostname changes each start and would invalidate every customer's connector and tokens.

## 4. Production Clerk (what the code now supports)
`config.json` `"environment": "production"` **and** process env `NEXUS_ENVIRONMENT=production` **and** `NEXUS_PUBLIC_ORIGIN=https://<host>` — all three, or startup refuses. In production mode only `pk_live_…` (host an ordinary domain, never `*.accounts.dev`) is accepted and the secret is read from the separate file `secrets/clerk-secret.production.dpapi` and must be `sk_live_…` matching a `pk_live_` publishable key. Development mode is unchanged and still refuses live keys and a live secret. Tests: `test/auth.test.mjs`. Not yet done: DPAPI is machine-bound (Windows); a hosted deployment needs a different secret store — see blockers.

## 5. Exact provider setup to perform (operator; none done)
1. Clerk: create the production instance; add the production domain (DNS records at the DNS provider); enable native/email sign-up for the mobile app; create the OAuth application for the mobile app (public client, PKCE, redirect `app.nexus.mobile://oauth2redirect`) and the native-auth JWT template `nexus-mobile` with audience `nexus-mobile-native-v1`; copy new client id into `config.json` `mobile.clientIds`.
2. Clerk OAuth settings for Claude: verify CIMD advertised (section 3); scopes `nexus:dashboards.read` offered; consent screen on.
3. Organizations enabled (personal workspaces are Clerk organizations).
4. Hosting: stable hostname with a named Cloudflare tunnel or real reverse proxy; public paths only `/mcp`, `/.well-known/*`, `/api/mobile/*` (current guard).
5. Secrets: store `sk_live_…` via the production secret mechanism; set `NEXUS_ENVIRONMENT=production`, `NEXUS_PUBLIC_ORIGIN`.
6. Mobile build: production API origin and client id build-time values; release signing (see `docs/ANDROID-RELEASE.md`).
7. Verification gate: run `check-claude-readiness`, `preflight`, then the real two-account end-to-end below.

## 6. Real-account acceptance test (not yet performed)
Two real people, two real Claude accounts, two Clerk users, production origin, Claude Desktop: each signs up, enables sharing, adds the connector, allows it, attaches different CSVs, gets a proposal on **their own** phone only, approves, sees the dashboard with real data; then one disables sharing and the other keeps working. Only after this passes may the journey be called self-service.

## 7. Blockers (owner → next action)
| Blocker | Owner | Next action |
|---|---|---|
| No production Clerk instance | Operator | Create it (section 5.1) |
| Production CIMD/DCR unverified | Operator | Run both checks in section 3; enable DCR if needed |
| No stable HTTPS origin | Operator | Named tunnel/hosting + DNS |
| Production secret storage (DPAPI is Windows/machine bound) | Developer | Choose hosting target, implement matching secret loader in `src/secret.mjs` behind the same checks |
| Real two-account end-to-end | Operator + two testers | Section 6 |
| Account-deletion Clerk provider not enabled; backup pruning will run on restart | Operator | Before any production start: copy `data/backups/`, review `ACCOUNT-DELETION-DESIGN.md`; enable `NEXUS_CLERK_ACCOUNT_DELETION` only after testing against production |
| Release signing / Play Store, iOS | Operator | `docs/ANDROID-RELEASE.md`, `IOS-READINESS.md` |
