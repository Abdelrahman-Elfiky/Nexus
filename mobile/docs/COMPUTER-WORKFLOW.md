# Claude Desktop → Nexus mobile: workflow readiness audit

**Status: inspected by reading code and the backend notes in `backend`. Not run end to end.** No Claude Desktop connector has been configured or tested in this task, and no real Claude account, tunnel or phone was used. Everything below that says "implemented" refers to code that exists and is covered by fake-backend tests; it is not proof of a working live chain.

## The intended workflow and where each step lives
| # | Step | Where it happens | Evidence |
|---|------|------------------|----------|
| 1–2 | User opens Claude Desktop and attaches CSV files to the conversation | Claude Desktop (outside Nexus) | n/a |
| 3 | Claude calls the Nexus MCP connector | Backend `/mcp` (Streamable HTTP, OAuth) | `backend\src\tool-registry.mjs`, `CLAUDE-MCP-INTEGRATION.md` (read) |
| 4 | Claude proposes a data source: `propose_source { name ≤ 60 chars, csv ≤ 90,000 chars }` → `{proposalId, status: "pending", expiresAt}` | Backend (pending record, 24 h, max 5 per person) | `DATA-SOURCES.md` (read) |
| 5 | The phone lists pending source proposals | App: "A file is waiting for your approval" card on the Library, then *Waiting for approval* list | `source_proposals.dart`, `source_proposals_test.dart` (fake backend) |
| 6 | User reviews columns and the first rows, then approves or rejects | App: review screen, sticky Approve / Reject bar; approval sends the fingerprint (`sha256`) the person saw | `source_proposals.dart`, tests |
| 7 | Claude reads the approved source's metadata with `user_source_list` (names, row counts, column names and types; no values) and calls `propose_dashboard` using the source id (`u_…`) | Backend | `DATA-SOURCES.md`, registry (read) |
| 8–9 | The phone lists the dashboard proposal; user reviews a rendered preview and approves or rejects | App: Home "Waiting for approval" card, list, review screen (`proposal-approve` / `proposal-reject`) | `proposal_screens.dart`, `proposals_test.dart` |
| 10 | The approved dashboard appears in the Library and opens with its data | App Library + viewer (snackbar says "Saved to your library: <title>") | `proposals_test.dart` |

## MCP tools involved (existing; none added or changed)
- `propose_source` (access *propose*, tier **T3**): offers one CSV. Stores nothing as a source until a person approves on the phone. Larger files are refused, not truncated.
- `user_source_list` (access *read*, tier **T2**): ids, names, row counts, column names/types of approved sources. Never values.
- `propose_dashboard` (access *propose*, tier **T1**): a complete dashboard document, recorded as pending.
- Read/orientation tools on `/mcp`: `whoami`, `destination_list`, `nexus_status`, `list_dashboards`, `get_dashboard`, `schema_get`, workspace tools (see the registry for exact exposure).
- **There is no approve/save tool on any MCP surface.** The registry states that approval needs a verified human session.

## Authentication and permissions
- OAuth access token per request (signature, issuer, audience = the `/mcp` address, expiry, `nexus:dashboards.read`), then a Clerk membership lookup that fails closed; identity never comes from tool arguments.
- *propose* tools additionally need the editor role.
- Consent is separate and human-only (set in the app under **Account → Claude connection**): T1 "Navigation and dashboard proposals", T2 "Names and columns of your uploaded files", T3 "Sending data files for your approval" (needs a live T2 grant). Without a grant a tool returns `consent_required`. Nothing here was changed or granted.
- Organization egress switches stay off; this task did not enable T3 or any external sharing.

## How proposals reach the phone
The app polls its backend on load, on pull/refresh and on the refresh buttons (no push notification service exists). A proposal made while the app is closed appears the next time the Library or Home loads. Proposals expire after 24 h; the review screen shows the time left and the app refuses an expired or changed (fingerprint mismatch) approval.

## Mobile-only actions (must stay mobile-only)
Approve/reject a source proposal; approve/reject a dashboard proposal; granting or revoking each consent level; delete a data source or dashboard; sign-in. The routes are `…/api/mobile/v1/source-proposals/*` and the dashboard-proposal routes, which refuse an assistant (OAuth) token. Claude Desktop only proposes.

## Failure behaviour
- **Computer offline / Claude Desktop closed:** nothing on the phone breaks. Pending proposals already made stay on the backend until they expire (24 h). The app shows "Cannot reach the backend." with Try again if the *backend* is unreachable; it does not know about Claude Desktop itself.
- **Backend PC offline:** Library shows "You are offline" with Try again; data-source and proposal cards show an offline notice. No spinner is left running (see tests).
- **Tunnel address changes:** the HTTPS origin is a build-time value (`NEXUS_API_ORIGIN`) and also the OAuth audience/resource, so a new address means: update the backend `resource` and the Clerk application, rebuild and reinstall the app, and re-add the connector URL in Claude Desktop. The app cannot follow an address change on its own.

## Remaining external blockers (not solvable inside this repo)
1. A stable public HTTPS address for `/mcp` and `/api/mobile` (Claude Desktop custom connectors are reached from Anthropic's cloud, so loopback is not enough). `PUBLIC-HTTPS-AND-CLAUDE-PLAN.md` lists the backend changes this needs; they were not made here.
2. The connector must be added to Claude Desktop by the user and signed in through the browser; not done or tested.
3. A real device run of the whole chain (no device used in this task).
4. CSV size: Claude sends the file's text inside the tool call, so files over 90,000 characters must be split or reduced.

## App gaps noted (not changed, to keep scope)
- After approving a dashboard the app says it was saved but does not offer an "Open" shortcut; the person finds it in the Library.
- There is no background notification when a proposal arrives (Activity notifications are shown as "not set up yet").
