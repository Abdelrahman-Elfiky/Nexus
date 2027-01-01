# Privacy: data inventory and flows (NOT A PRIVACY POLICY)

This is an engineering inventory of what Nexus processes, derived from the code. It is the input a privacy policy and the store questionnaires need.
It makes no legal claims; wording, lawful basis, jurisdictions (for example GDPR, NZ Privacy Act) and the retention numbers marked DECISION need the owner and legal review. Do not publish this file as the policy.

## 1. What is processed
| Data | Where it comes from | Where it is stored | Sensitivity |
|---|---|---|---|
| Account identity: user id, email, session ids | Clerk sign-in | Clerk; user id and org id in Nexus files; tokens on the phone (Android Keystore vault) | personal data |
| Workspace membership, role | provisioning | `store.json` | personal data |
| Uploaded CSV files: file name, column names and types, every ROW | the person's phone or a Claude proposal the person approves | `data/sources/<id>.json`; names/columns in `store.json` | may contain anything, including personal data of third parties |
| Dashboard definitions | Claude proposals the person approves, or built in the app | `store.json` | derived from the person's data |
| Proposals awaiting approval (CSV text inside) | Claude via MCP | `store.json`; CSV text deleted when no longer approvable | as above |
| In-app assistant conversations | the person | `data/conversations.json`; sent to the model provider (Anthropic) when the person allows it | may be personal |
| Consent decisions and the sharing switch | the person | `consent-grants.json`, `egress-switches.json` | personal data (linked to user) |
| Security audit | server | `consent-audit.jsonl`: event, user, org, client, tier, policy version, time. No content | personal data (user id) |
| Server logs | server | stdout (not persisted by Nexus); user ids in events such as sign-out | personal data |

## 2. Flows
1. Phone → Clerk: sign-in (OAuth with PKCE) in the system browser. Nexus never sees the password.
2. Phone ↔ Nexus backend (`/api/mobile/*`): HTTPS bearer token (audience `<origin>/api/mobile`).
3. Claude ↔ Nexus (`/mcp`): only after the person turns sharing on AND allows the connection (tiers T0–T3). Claude (Anthropic) receives, by tier: T0 conversation text only; T1 destination names and the dashboard format; T2 file NAMES and COLUMN names/types (never rows); T3 lets Claude SEND a CSV in as a proposal. Rows and dashboard data are never returned to Claude. Everything Claude sends becomes a proposal only the person can approve.
4. Nexus → Anthropic (in-app assistant provider): conversation text when the person has allowed it and the switches are on.
5. Phone and Claude ↔ Nexus server: all public traffic crosses Tailscale Funnel (a third party; TLS terminates at the Funnel relay, which can see connection metadata). Hosting is one operator-run Windows PC.

## 3. Third parties to disclose
Clerk (identity), Anthropic (Claude and the in-app assistant), Tailscale (public network path), the app stores (Google Play, Apple). The app's only third-party packages are `clerk_auth` (0.0.18-beta, a pre-release identity SDK: confirm what it collects and keeps), `shared_preferences` and the Flutter/material packages. No analytics, advertising or crash-reporting SDK is declared in `pubspec.yaml`: re-check before release.

## 4. Retention (what the code does today)
| Data | Today | DECISION |
|---|---|---|
| Pending proposals | expire after 24 h; CSV text removed when it can no longer be approved; records removed 7 d (24 h for source proposals) after decision | keep |
| Sources, dashboards | until the person deletes them or deletes the account (account deletion exists: 7-day grace, then removal) | done; see section 7 |
| Conversations | no limit found | choose a limit |
| Consent grants | until revoked or the sharing switch changes | keep |
| Audit | append-only; on account deletion the user id is replaced by a one-way label `h_<hash>`; no limit otherwise | choose a period |
| Backups (`data/backups`) | full store copies; the deletion job prunes backups older than 30 days (`BACKUP_MAX_AGE_MS`) | confirm 30 days |
| Revoked token ids | until the token expires (sessions: 7 days) | keep |

## 5. Security controls (verified by tests in this repo)
Tenant isolation per user and workspace; sharing OFF by default and customer-controlled with server-side enforcement; consent tiers and result minimization toward outside AI; fail-closed membership checks; token audience separation (phone vs MCP); Android Keystore token vault; no INTERNET permission is needed for secrets; secrets and tokens kept out of logs. Not yet done: encryption at rest of `data/` files (OS disk only), backups pruning, rate limiting for the public hostname beyond existing guards (re-verify).

## 6. Disclosures required before public release (checklist)
- Public privacy policy URL (store listing field) and an in-app link (Account or sign-in screen). Served nowhere yet: no policy URL exists until the owner publishes one.
- Google Play Data safety form and Apple App Privacy answers (data types: email/user id, files, app activity; shared with: Anthropic only when the person enables it; deletion: yes once implemented).
- Account-deletion path in the app (exists) and a web address for Google Play (not yet published).
- In-app wording about what Claude can see (already present on the sharing and connection screens) kept consistent with the policy.
- A support/contact address and the operator's legal identity: owner to supply.
- Terms of service if the owner wants them.


## 7. Update (2027-01-01): verified against the current code
- **Account deletion now exists** (`src/account-deletion.mjs`, routes `POST /api/mobile/v1/account/deletion`, `.../cancel`): a request writes a persistent tombstone that `admit()` checks on every route and token, switches sharing off and ends grants; after the grace period a resumable job removes dashboards, sources (rows files first), proposals, conversations, consent grants, workspace records and the Clerk user. Security audit lines are kept in minimised form; backups are pruned by age (`backupMaxAgeMs`). The earlier "no deletion" rows in sections 4 and 6 are out of date. Limits that remain: the Clerk guard in `src/secret.mjs` accepts only a development key (`sk_test_`) unless a production key is configured, so deleting the Clerk user in production depends on that configuration.
- **Network path is Tailscale Funnel, not a Cloudflare Quick Tunnel** (stable name `your-node.your-tailnet.ts.net`, TLS terminated by Tailscale's Funnel relay, which can see connection metadata). Section 2 item 5 and section 3 should name Tailscale, not Cloudflare.
- **Storage is SQLite** (`data/store.sqlite`) on one Windows PC, with JSON backups in `data/backups/`.
- **The public name serves only**: `/mcp`, `/.well-known/*`, `/api/mobile/*`, and two static, data-free pages, `/connect` and `/brand/nexus-icon.svg`.
- Still true: no privacy policy URL, support contact or legal identity exists; the owner must supply them.
