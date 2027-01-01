# Nexus: Project Overview

Document status: written 2027-01-01 from the repository, its existing documents and test runs. Where something is implemented but has not been shown to work in the real world, this document says so. Section 10 separates the two explicitly.

---

## 1. Executive summary

Nexus is a business-intelligence product whose main interface is a mobile app. A customer connects their own Claude account to Nexus. Claude can then read non-sensitive structure from the customer's Nexus workspace and **propose** dashboards and data files built from CSVs the customer gives Claude. Nothing proposed takes effect until the customer approves it, once, in the Nexus mobile app. Claude has no way to approve.

This repository (`backend`) is the backend and the remote MCP (Model Context Protocol) connector. The Flutter mobile app lives in a separate repository (`mobile`).

State at the time of writing:

* **Implemented and automatically tested:** the MCP connector with seven tools, OAuth sign-in through Clerk, per-customer workspaces, consent tiers, the proposal and phone-approval workflow, CSV sources, a static interactive panel for Claude (MCP Apps), and a durable SQLite store running under a supervisor. The full suite is **785 of 785 tests passing**.
* **Not verified in the real world:** a second, independent customer using their own Claude and Nexus accounts; the interactive panel opening in Claude's side panel or being pinned to the sidebar; a production Clerk instance; Anthropic Directory approval.
* **Directory:** a submission draft is fully populated but **not submitted**. Three items need the owner (support contact, a personal-health-data declaration, and the policy acknowledgements).

The two remaining major goals are (A) a real interactive Nexus interface inside Claude, reachable from its sidebar, and (B) one public connector usable by any customer with independent sign-in, automatic workspace creation and strict data isolation. Both are built as far as can be shown without a real Claude account. Neither is verified end to end.

---

## 2. What Nexus is, and why

**Purpose.** Small teams and individuals hold data in CSV exports and want dashboards without building them by hand. Claude is good at reading a CSV and designing a dashboard, but giving an AI assistant unrestricted write access to business data is a poor default. Nexus provides the controlled path: Claude proposes, the person decides.

**Product vision.**

* The customer's home is the **Nexus mobile app**: their dashboards, data sources, and every approval.
* Claude (Claude Desktop, claude.ai, or Claude mobile) is an **assistant channel**. The customer attaches CSVs in a Claude conversation and asks for a dashboard. Claude sends a proposal to Nexus.
* The customer reviews the proposal on the phone and approves or rejects it. Approval atomically creates the data sources and the dashboard together.
* Nexus is not a second website. The Claude-side interface (section 7) is an integration surface for status and review pointers, not a replacement for the app.

**Identity model.** Nexus, Claude, Google and Clerk identities are independent. A customer can use one e-mail for Claude and another for Nexus. Nexus identifies a customer by the verified Clerk subject (`sub`), never by e-mail.

---

## 3. How Nexus works with Claude

### 3.1 Connection

1. The customer adds the Nexus connector in Claude by URL: `https://your-node.your-tailnet.ts.net/mcp` (current public origin, served through a Tailscale Funnel).
2. Claude starts OAuth. Nexus publishes protected-resource and authorization-server metadata. Clerk is the authorization server, using Client ID Metadata Documents (CIMD). Dynamic client registration is not used. The scope is `nexus:dashboards.read`.
3. The customer signs in to Nexus (Clerk). The first sign-in creates their own workspace (a personal Clerk organization, handled in `src/workspaces.mjs`).
4. In the mobile app the customer turns on sharing (Account, Claude connection) and allows each consent tier. Sharing is off by default.

### 3.2 The seven MCP tools

All tools are declared once in `src/tool-registry.mjs`. The registry is validated at startup: an MCP-offered tool must be read or propose, must have a defined consent tier, and must have a result allowlist. The server refuses to start otherwise.

| Tool | Access | Consent tier | Purpose |
|---|---|---|---|
| `dashboard_overview` ("Open Nexus") | read | T2 | The customer's dashboards (id, title, revision, widget count) and pending proposals (kind, name, expiry). With `dashboardId`, a structure-only outline. No values or chart data. Opens the interactive panel. |
| `destination_list` | read | T1 | Lists configured destinations. |
| `nexus_status` | read | T1 | Connection status, workspace fingerprint, whether phone approval is required. |
| `propose_dashboard` | propose | T1 | Submits a dashboard definition, optionally with CSV files, as a **pending** proposal. |
| `propose_source` | propose | T3 | Submits a CSV data file as a **pending** proposal. |
| `schema_get` | read | T1 | Static dashboard and workspace JSON schemas. |
| `user_source_list` | read | T2 | The customer's uploaded sources: id, name, row count, column names and types. No cell values. |

No tool approves, rejects, deletes or modifies anything that already exists. A test asserts that no approving tool is offered.

### 3.3 What Claude can and cannot do

* Can: read names, structure and column metadata within the tiers the customer allowed; propose dashboards and data files.
* Cannot: see cell values or chart data through the panel tool; approve its own proposals; act for a customer who has not turned sharing on and allowed the tier.

---

## 4. Implemented components

| Area | What exists | Main files |
|---|---|---|
| HTTP server | Public and private routes; a public-host allowlist (only `/mcp`, `/.well-known/*`, `/api/mobile/*`, and a few static pages); request size and time limits | `src/app.mjs`, `src/server.mjs`, `src/static.mjs` |
| MCP connector | Streamable HTTP MCP server on `@modelcontextprotocol/server` 2.5.0; per-request server bound to the authenticated actor | `src/tools.mjs`, `src/bridge.mjs` |
| Tool registry | Single declaration of tools, access, resources, surfaces, egress tier and result allowlist | `src/tool-registry.mjs` |
| Consent and egress | Sharing switch, per-client grants, tiers T0 to T5, result minimization, secret scanning, audit log | `src/consent.mjs`, `src/egress-policy.mjs`, `src/content.mjs`, `src/audit.mjs` |
| Authentication | Clerk JWT verification for MCP (audience, issuer, scope) and a separate mobile session verifier | `src/auth.mjs`, `src/mobile-auth.mjs` |
| Workspaces and tenancy | Per-customer workspace provisioning, membership checks, ownership checks on every resource | `src/workspaces.mjs`, `src/authz.mjs` |
| Data store | SQLite (live) with a JSON rollback source, file locking, backups, concurrency tests | `src/store.mjs`, `src/file-lock.mjs` |
| Proposals | Pending dashboard and source proposals, 24 hour expiry, size limits, content hashing, bundle approval | `src/store.mjs` |
| CSV sources | Ingest and validation of uploaded CSV files; a query engine over approved sources | `src/data.mjs`, `src/dashboards.mjs` |
| Conversations | The in-app assistant conversation engine (separate from external Claude) | `src/conversations.mjs` |
| Account lifecycle | Membership cancellation handling (fail closed), account deletion design | `src/admin.mjs`, `ACCOUNT-DELETION-DESIGN.md` |
| Public pages | Connector connect page, favicon and icons, privacy-policy route (returns 404 until the policy's owner placeholders are filled) | `src/connector-meta.mjs`, `src/legal-pages.mjs`, `legal/` |
| Operations | Supervisor with restart trigger file, boot-service installer, control script, readiness and URL checks | `scripts/nexus-supervisor.mjs`, `scripts/nexus-ctl.mjs`, `scripts/check-*.mjs` |
| Interactive panel | Static MCP Apps view and resource registration | `src/app-view.html`, `src/app-view.mjs` |

---

## 5. Authentication, workspaces and customer isolation

**Authentication.** Every `/mcp` request needs a bearer token. The server checks the signature against Clerk keys, the issuer, the audience (must be the exact `/mcp` resource) and the scope. A phone session token is not accepted on `/mcp`, and a Claude token is not accepted on the phone API. Unauthenticated requests get `401` with a `resource_metadata` challenge.

**Workspace provisioning.** The first successful sign-in provisions the customer's own workspace. No developer account, personal token, hardcoded customer id or manual provisioning is involved in the code path.

**Isolation controls, in the order a request meets them.**

1. Token identity (user and organization) comes only from the verified token. No tool accepts a user or organization argument.
2. Membership: a valid token for a non-member is refused.
3. Consent: the customer's sharing switch, then a per-client grant at a tier. A client the customer never authorized gets nothing. A T1-only grant does not reach T2 tools.
4. Ownership: every resource id in a tool call is checked against the caller as owner, for each tool.
5. Result minimization: each tool's result passes through an allowlist and a secret scan before leaving the server.

**Evidence.** Synthetic-tenant tests cover two customers in both directions (A cannot see B and B cannot see A), swapped organization claims, wrong audience and issuer, cross-client grants, and that refusals do not leak the other customer's data. Relevant files: `test/customer-selfservice.test.mjs`, `test/isolation-*.test.mjs`, `test/mcp-apps.test.mjs`, `test/mobile-consent.test.mjs`.

**Limit of this evidence.** These are automated tests with synthetic identities and a temporary store. They prove Nexus's own enforcement. They do not prove a real second customer's experience.

---

## 6. Dashboards, CSV sources and the approval workflow

1. The customer attaches a CSV in a Claude conversation and asks for a dashboard.
2. Claude calls `propose_dashboard` (with the dashboard definition and the CSV files) or `propose_source`.
3. Nexus validates the definition and the CSV, checks size limits, hashes the content, and stores a **pending** proposal owned by that customer. It expires after 24 hours. There is a limit on pending proposals.
4. The Nexus mobile app shows the pending proposal. Approval is available only through phone-session routes in `src/app.mjs`. Approval of a bundle creates the sources and the dashboard in one step.
5. The customer can reject instead. Nothing is created.

Dashboard definitions follow a versioned schema (`schema_get`). Widgets are bound to sources by declared data bindings. The query engine runs only against the customer's own approved sources (and, for a still-pending bundle, its offered files).

---

## 7. Interactive MCP Apps implementation

This is the Claude-side interface. It is new in this phase.

**Specification basis.** The MCP Apps extension (`io.modelcontextprotocol/ui`, spec version 2026-01-26) and Anthropic's published guidance for interactive connectors.

**Components.**

* Tool `dashboard_overview`, title "Open Nexus", read-only, every input optional so it opens with empty arguments. Its metadata links it to the panel (`_meta.ui.resourceUri`) and declares the global entry point that Anthropic documents as the way an app appears as a tile and can be pinned.
* Resource `ui://nexus/home`, mime type `text/html;profile=mcp-app`. It is a single static HTML document, byte-identical for every customer, containing no customer data and no secret. It declares no content-security-policy widening, so all outside origins stay blocked. It declares a `domain` derived from the connector URL (hash-based, per Anthropic's rule), `prefersBorder`, and the Claude-specific `preferredDisplayMode: "fullscreen"`.
* The view talks to the host with the MCP Apps postMessage protocol (`ui/initialize`, `ui/notifications/initialized`, `tools/call` proxied by the host, size-change notifications, and a display-mode request from a button). It has no network code of its own and holds no token. Everything it shows comes from `nexus_status` and `dashboard_overview` called through the host, so the customer's existing connector authentication and every server-side check above apply unchanged.

**What the panel shows.** Nexus branding; connection state and workspace fingerprint; a message when sharing is off; the list of proposals waiting for approval with a clear instruction to approve in the Nexus mobile app; the customer's dashboards; selecting a dashboard shows its structure (widget titles and types, data source names). It has no approve or reject control and shows no values.

**Testing.** `test/mcp-apps.test.mjs` (6 tests) covers discovery metadata, resource mime type and contents (no external URL, no token handling, no approve control), identical bytes for two customers, per-customer results, refusal of another customer's dashboard id, authentication, the T2 consent tier, and that reading changes nothing and pending proposals stay pending. The panel script was also run against a mock host in a browser.

**What this does not establish.** See sections 10 and 12A.

---

## 8. Architecture and security model

```
Claude (Desktop / web / mobile)                    Nexus mobile app (Flutter)
        |  OAuth (Clerk) + MCP over HTTPS                 |  phone session (Clerk) + HTTPS
        v                                                 v
   Tailscale Funnel (public origin)  --->  Nexus backend (Node 22, src/server.mjs)
                                              |  auth -> membership -> consent tier -> ownership -> minimize
                                              v
                                        SQLite store (JSON rollback kept)
```

* The backend runs under a supervisor (`scripts/nexus-supervisor.mjs`). A code change is deployed by touching `.state/restart-backend`. The boot service installer and control script exist.
* The public host exposes only the allowlisted routes. Approval routes and the browser API are not reachable through the public MCP path with a Claude token.
* Defense properties: deny by default; least data (tiered metadata, result allowlists); propose-only writes; approval only on the phone; fail closed on membership lookup timeout and cancellation; secrets scanned out of results; audit logging; tool descriptions and parameter descriptions are factual with no instructions to the model (enforced by tests).
* Data: customer data is stored on the host machine running the backend. Retention and the privacy inventory are in `PRIVACY-DATA-INVENTORY.md`.

**Known security-relevant limits.** The backend runs on a single developer machine behind a Tailscale Funnel; that is a proof-of-concept hosting arrangement, not a production one (`PRODUCTION-NETWORKING-MIGRATION.md`, `PRODUCTION-READINESS.md`). The Clerk instance is a development instance; the code deliberately guards against production keys until a production instance is set up. Health or other sensitive data can be uploaded and is stored unencrypted at rest (`HEALTH-DATA-ASSESSMENT.md`).

---

## 9. Verified achievements

Verified means observed in a run, not just written.

* **Automated suite:** 785 tests, 785 passed, 0 failed (`node --test --test-concurrency=2 test/*.test.mjs`, latest full run). This includes synthetic two-customer isolation, consent tiers, proposal lifecycle, official MCP client end-to-end tests, store concurrency and race tests, SQLite behavior, and the MCP Apps tests.
* **Live deployment checks after the latest supervised restart:** public root, connect page, favicon and OAuth metadata return 200; `/privacy` returns 404 by design; unauthenticated `POST /mcp` returns 401; the connector URL check passes; the customer consent, egress-switch and conversation files and three source files matched their recorded hashes. The SQLite digest was not recomputed in the latest check.
* **Read-only live calls** through a real Claude Desktop session (authorized by the owner): `nexus_status`, `destination_list`, `user_source_list`, `schema_get` returned correct, authenticated, minimal results. `propose_*` was deliberately not called against live data. This confirms the existing connector works for the owner's own account.
* **Panel protocol against a mock host:** handshake, tool calls, selection and the display-mode request work in a browser. This is not Claude's host.

---

## 10. Implemented versus verified

| Capability | Implemented | Verified how | Status |
|---|---|---|---|
| Seven MCP tools, registry, consent tiers | Yes | Automated tests, official MCP client | Verified (automated) |
| Clerk OAuth, audience and scope checks | Yes | Automated; owner's real Claude Desktop session signs in | Verified for the owner's account |
| Per-customer workspace provisioning | Yes | Synthetic customers; owner's own first sign-in | Verified (automated); **not** with a real second customer |
| Customer isolation | Yes | Synthetic A/B tests, both directions | Verified (automated); **not** with real second customer |
| Proposals pending until phone approval | Yes | Automated, including bundle approval on phone routes | Verified (automated) |
| Claude cannot approve | Yes | No such tool exists; test asserts; routes require phone session | Verified (automated) |
| MCP Apps panel and `dashboard_overview` | Yes | Automated tests; mock-host browser run | Verified against a mock only |
| Panel opens in Claude, renders, side panel, pin to sidebar | Yes (metadata and view provided) | Not run in Claude | **Unverified** |
| `ui/initialize` parameter names accepted by Claude's host | Yes (from spec types) | Not run | **Unverified** |
| `ui.domain` accepted by Claude | Yes (derived per docs) | Not run | **Unverified** |
| Real second customer, independent Claude and Nexus accounts | Designed | Not run | **Unverified** |
| Production Clerk instance | No | n/a | **Not done** |
| Anthropic Directory listing | Draft only | Not submitted | **Not done** |
| Mobile app work for this phase | Separate repository | Not re-verified in this document | Out of scope here |

---

## 11. Anthropic Directory submission status

* A connector submission **draft exists and is not submitted**. It is kept open in the Directory portal; nothing has been published.
* Filled in: source (the Nexus connector, always-required auth), listing (name, slug, one-liner, description, categories Productivity and Data & Analytics, author, icon, documentation and privacy URLs), use cases, prerequisites, data handling answers (we own the API, not sponsored), company details.
* Owner-only items still open: **support contact**, the **personal health data** declaration (recommendation recorded in `HEALTH-DATA-ASSESSMENT.md`, decision is the owner's), and the **policy acknowledgements**. "Self-tested" is deliberately unticked until the real six-tool acceptance test is done. The privacy policy draft still contains owner placeholders (date, name, e-mail, country, minimum age, notification method), so `/privacy` returns 404.
* The draft holds a **stale snapshot** of the tool list: reconnecting did not refresh the parameter descriptions it captured, cause unproven. The seventh tool, `dashboard_overview`, was added after that snapshot, so the draft does not reflect it. Entry points for Directory installs also depend on Anthropic's listing tier (documented as available to Verified connectors and custom connectors, not community listings).
* Supporting documents: `DIRECTORY-SUBMISSION-PACKAGE.md`, `SUBMISSION-READY-CONTENT.md`, `CLAUDE-CONNECTOR-LISTING.md`, `MY-INPUT-REQUIRED.md`.

---

## 12. The two remaining major goals

### A. Nexus in Claude's sidebar, with a real interactive interface

**Goal.** Nexus appears like other interactive connectors: discoverable as a tile, opens as an app inside Claude, shows in the side panel next to the conversation, and can be pinned to the sidebar.

**Built.** Everything the server controls: the MCP Apps resource, the linked tool, the global entry point metadata, the view, the display-mode request, and tests.

**What Anthropic documents (from its public docs, not from a Nexus run).** Interactive connectors are available on Claude web, Desktop and mobile apps. The side panel, opening from the library, and pinning are described as rolling out on web and Desktop for accounts with the new Claude experience, and not yet on mobile. Some features "aren't available in every organization". Pins are per browser. Claude shows no error when it decides not to list an app. Tool-list changes can take up to about two hours unless refreshed from the connector menu.

**Not yet shown.** That any real account lists the Nexus tile, opens the panel, opens the side panel, or pins it. Until a real account does, Nexus must not claim those features.

**Risks.** The view implements the host protocol by hand. If Claude's host rejects a parameter, the panel will stay on "Loading". The documented fallback is bundling the official `@modelcontextprotocol/ext-apps` client into the HTML. Customers who granted only T1 must re-allow T2 on the phone before the overview returns data. Anthropic's organization gating may hide the feature from some customers regardless of Nexus.

### B. One public connector for every customer

**Goal.** Any Claude user adds the same official connector URL; each customer signs in with their own Nexus account; a workspace is provisioned automatically; all data, dashboards, sources, permissions and proposals are isolated; proposals always need approval in that customer's own mobile app.

**Built.** OAuth via Clerk CIMD (no dynamic registration), automatic first-sign-in workspace creation, sharing off by default with a phone-side opt-in and per-tier consent, identity from the verified token only, ownership checks on every resource, phone-only approval, fail-closed membership handling, an account-deletion design, and a public connect page.

**Not yet shown or not yet done.**

* No real second customer has used the connector.
* The Clerk instance is a development instance; a production instance and production keys are required before public launch.
* Hosting is a single machine behind a Tailscale Funnel.
* Adding the connector in Claude is a manual step by the customer unless and until Anthropic lists it.
* Legal readiness: privacy policy placeholders, support contact, data-handling declarations.
* Account deletion is designed but its operational completeness for a public launch needs its own review.

---

## 13. Remaining acceptance tests and roadmap

### 13.1 Real-world acceptance tests

The detailed procedure for the panel is in `CLAUDE-APPS-ACCEPTANCE.md` (11 steps). Summary:

1. A second, independent person adds the connector in their own Claude, signs in with their own Nexus account, and gets an empty, separate workspace.
2. They turn on sharing and allow tiers on their own phone.
3. They refresh the tools list and look for the "Nexus" tile in the Claude library. Record the Claude surface and plan. If no tile appears, record that and stop claiming the feature.
4. Open the panel; check branding, status, empty state.
5. Open the side panel; check the chat stays usable. Pin to sidebar; reload; check the pin (and again in Desktop, since pins are per browser).
6. Attach a CSV; have Claude propose a dashboard; check the panel shows it as pending with the phone instruction and not under dashboards.
7. Approve on the phone; check the dashboard appears and the pending item clears. Also test reject.
8. Confirm the developer's account and the second customer never see each other's data.
9. Confirm Claude cannot approve when asked.
10. The six-tool acceptance run required before ticking "Self-tested" in the Directory draft, done against a non-production test workspace.

### 13.2 Roadmap

| Order | Item | Reason |
|---|---|---|
| 1 | Run the real-account panel acceptance; fix any handshake mismatch (fallback: official ext-apps client) | Only way to confirm goal A |
| 2 | Real second-customer test | Only way to confirm goal B |
| 3 | Production Clerk instance and keys; remove the development guard deliberately | Required for any public customer |
| 4 | Production hosting and networking per `PRODUCTION-NETWORKING-MIGRATION.md` | Single-machine Funnel is not a production arrangement |
| 5 | Finish privacy policy and legal placeholders; support contact; health-data declaration (owner decisions) | Directory blockers |
| 6 | Refresh the Directory draft's tool snapshot; complete Self-tested; owner submits | Listing |
| 7 | Screenshots of the panel in Claude (3 to 5 PNGs, at least 1000 px wide) if submitting the app | Directory requirement for apps, per Anthropic's submission docs |
| 8 | Account deletion implementation review, backups and retention review | Public-launch readiness |

---

## 14. Document map

`NEXUS-PROJECT-OVERVIEW.md` (this file); `CLAUDE-SELF-SERVICE.md`; `CLAUDE-APPS-ACCEPTANCE.md`; `CLAUDE-DESKTOP-ACCEPTANCE.md`; `CLAUDE-MCP-INTEGRATION.md`; `MCP-FOUNDATION.md`; `MOBILE-AUTH-ARCHITECTURE.md`; `PRODUCTION-READINESS.md`; `PRIVACY-DATA-INVENTORY.md`; `PRIVACY-POLICY-DRAFT.md`; `HEALTH-DATA-ASSESSMENT.md`; `DIRECTORY-SUBMISSION-PACKAGE.md`; `MY-INPUT-REQUIRED.md`.
