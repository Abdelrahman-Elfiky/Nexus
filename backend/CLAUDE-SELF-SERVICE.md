# Customer self-service Claude connectivity — audit and status

Written 2026-12-29. Status labels: **IMPLEMENTED, LOCALLY TESTED** / **EXTERNALLY DEPENDENT** / **NOT VERIFIED**.
Nothing below has been verified with a second real customer account. This document must not be read as "self-service is proven".

## The journey, step by step

| # | Step | Who/what does it | Status |
|---|---|---|---|
| 1 | Customer installs the Nexus phone app and signs up/in | App + Clerk (native sign-in or OAuth PKCE) | Implemented; dev Clerk instance only |
| 2 | First sign-in creates the customer's own workspace (a personal Clerk organization) and role | `src/workspaces.mjs` provisioning, automatic, no developer action | Implemented, tested (two synthetic customers) |
| 3 | Customer opens Account → Claude connection and turns **sharing on** (explicit confirmation; **off by default**) | Phone app → `POST /api/mobile/v1/sharing/enable` (owner+editor, verified phone session only) | Implemented, tested |
| 4 | Customer adds the Nexus connector in Claude (Settings → Connectors → custom connector → `<public origin>/mcp`) | **The customer, by hand, in Claude** | Manual by design; EXTERNALLY DEPENDENT |
| 5 | Claude discovers the protected-resource and authorization-server metadata, registers itself, and sends the customer to sign in at Clerk | Claude + Clerk (CIMD or DCR) | EXTERNALLY DEPENDENT; NOT VERIFIED for a second account or production Clerk |
| 6 | The customer's own Claude token is bound to their own user and workspace; first contact appears in the phone app | `/mcp` verifier (issuer, audience, signature, `client_id`, membership) | Implemented, tested |
| 7 | Customer taps **Allow** for that Claude connection (T0/T1…, T3 for sending files) | Phone app → consent routes | Implemented, tested |
| 8 | In Claude Desktop the customer attaches CSVs; Claude calls `propose_dashboard` with `definition` + `files` | Claude → Nexus MCP | Implemented; tested at protocol level with synthetic clients; NOT VERIFIED with real Claude Desktop for a second customer |
| 9 | The proposal (one bundle) appears in **that customer's** app only; they review it and approve **once** | Phone app only | Implemented, tested |
| 10 | Sources and dashboard are created in that customer's workspace; identical CSVs the customer already has are reused; nothing is overwritten | `store.approveBundle` | Implemented, tested |
| 11 | Disconnect: revoke in the app, or turn sharing off (blocks existing MCP sessions immediately). Reconnect = allow again | Phone app | Implemented, tested |

## Remaining manual steps (not self-service)
1. Step 4: the customer must add the connector URL in Claude themselves, on a Claude plan that allows custom connectors. Nexus cannot do this for them; there is no published way to push a connector into a customer's Claude.
2. A **stable HTTPS origin** is required. The current Cloudflare Quick Tunnel hostname changes on every start, so it cannot be given to customers (see `PRODUCTION-NETWORKING-MIGRATION.md`).
3. A **production Clerk instance** is required (the code refuses non-`sk_test_` keys today — release blocker), with its OAuth application settings verified as below.

## Dynamic Client Registration (DCR) / CIMD findings
Read-only check (`node scripts/check-claude-readiness.mjs`, GETs the public Clerk metadata only) on the development instance returned:
`client_id_metadata_document_supported: true`, token auth methods include `none`, PKCE `S256`, **no `registration_endpoint`** (DCR off). The pure classifier `src/oauth-readiness.mjs` reports `mode: "cimd", selfService: true`.
- Anthropic's connector documentation says Claude uses a Client ID Metadata Document when the authorization server advertises it and allows `none`; otherwise it falls back to DCR; a pre-registered client id/secret typed in by each customer is the manual alternative (not self-service). This is consistent with the developer's Claude having connected with DCR off.
- **Provider-side requirements for production:** (a) a production Clerk instance whose published metadata passes the same check — run `node scripts/check-claude-readiness.mjs https://<production issuer>` and `clerk agents mcp check <url> --instance prod`; (b) Clerk's consent screen must appear for new clients; (c) Nexus's `/.well-known/oauth-protected-resource` `resource` must equal exactly the URL the customer types; (d) `WWW-Authenticate` on 401 (already implemented); (e) if the production instance does not advertise CIMD, DCR must be enabled by hand in the Clerk dashboard (it forces the consent screen on). **None of this was changed or verified against production.**
- Open risk: DCR/CIMD behavior can change on Anthropic's or Clerk's side; re-run the check before each release.

## Boundaries enforced (tested)
Claude may only *propose*. There is no approve/publish tool; the mobile approve/reject routes refuse every non-phone-session token; one proposal carries its CSV bundle and needs one approval; reuse is exact-content, same customer only; nothing is overwritten; sharing off or a revoked grant blocks the very next MCP call on an already-open session; a tombstoned (deleting) account is refused on every route.

## Test evidence
- `test/customer-selfservice.test.mjs` (8 tests, real HTTP + real MCP tools, two synthetic customers): defaults, independent authorization, token/workspace/issuer/audience binding, proposal ownership, cross-customer approve/read denial, phone-only approval, exact-content reuse, disable/reconnect, one customer's disconnect not affecting the other.
- `test/account-deletion.test.mjs`: deleting one customer leaves the other's account, sources, Claude connection and sharing intact.
- Existing: `bundle-proposals`, `bundle-source-reuse`, `mobile-consent`, `isolation-mcp`, `mcp-e2e` suites.
- **Automated tests are not a real-account end-to-end.** A real second customer (own Claude account, own Clerk user, public HTTPS origin, real Claude Desktop) has **not** been exercised.


## Update 2026-12-29 (phase 2)
See `PRODUCTION-ONBOARDING-PLAN.md` for the production migration plan, protocol findings and blocker table. New: `test/customer-onboarding.test.mjs` (two brand-new synthetic customers, real provisioning code, native phone sign-in, MCP, approval; 5 tests), dual-switch production Clerk key support (`src/config.mjs`, `src/secret.mjs`), and the phone's Claude connection screen now states the customer's phase (not connected / waiting / allow / connected / expired / paused) with one next action. Status unchanged: **not verified with real accounts or a production provider**.

## Addendum: the Nexus panel inside Claude (MCP Apps)

The connector now offers a seventh read-only tool, `dashboard_overview` ("Open Nexus"), linked to the static panel resource `ui://nexus/home`. It reuses the same OAuth, workspace isolation, consent tiers (T2) and phone-only approval; there is no second login and no backend for the panel. Proven only with synthetic tenants and a mock host. Whether Claude lists the tile, opens the side panel and lets the customer pin it is **not verified**; see `CLAUDE-APPS-ACCEPTANCE.md` for the exact real-account steps.
