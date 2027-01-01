# Claude Connectors Directory: submission package for Nexus (NOT SUBMITTED)

Nothing here has been submitted. Portal: `https://claude.ai/directory/manage` -> Submit new -> MCP connector (any paid plan; Team/Enterprise: an Owner or a member with the "Directory" permission). Field list and limits are from Anthropic's submission, review-criteria and authentication pages as read on 2026-12-31. Items marked **OWNER** must come from you: they are legal, company or brand decisions that this repository must not invent.

## 1. Connection
| Field | Value |
|---|---|
| Connector URL | `https://your-node.your-tailnet.ts.net/mcp` (stable public origin; Tailscale Funnel; node key expires 2027-06-28, the supervisor warns 30 days ahead) |
| Transport | Streamable HTTP (remote MCP) |
| Reachability | Port 443 from the public internet; no WAF or IP allowlist in the path |

## 2. Listing
| Field | Value | Limit |
|---|---|---|
| Server name | Nexus | 100 chars |
| One-liner | Turn your CSV files into dashboards you approve on your phone. | 200 |
| Description | Nexus turns your own CSV files into dashboards. Attach files in a Claude conversation and ask for a dashboard: Claude proposes it through Nexus. Nothing is created or published until you review and approve it in the Nexus mobile app. Claude can only propose; it cannot approve, publish, or delete. Your Nexus account is separate from your Claude account, and each customer's workspace is isolated from every other customer's. | 2,000 |
| Categories | Data analytics / dashboards, productivity (pick 1-5 that the portal offers) | 1-5 |
| Documentation URL | `https://your-node.your-tailnet.ts.net/connect` (static page: what it is, install link, steps) | required |
| Privacy policy URL | **OWNER** (needs real legal text; see section 7) | required |
| Support contact | **OWNER** (an email address or page you choose) | required |
| Icon | **OWNER** to approve or replace. Placeholder assets in `listing-assets/`: `nexus-icon.svg`, `nexus-icon-512.png`, `nexus-icon-128.png` (white "N" on dark blue). Anthropic's docs state NO icon format, size or background (verified again 2027-01-01), so the portal's upload form is the only authority; the PNG and SVG cover both likely cases | required |
| Permanent URL slug | **OWNER** (locked after publication; suggest `nexus`) | |
| Company name, website, contact | **OWNER** | |

## 3. Tools (auto-synced by the portal; titles and hints are already set)
Only these six are offered to Claude over MCP, and only after the customer has turned sharing on and allowed the connection. Names are under 64 characters; no catch-all tool.

| Tool | Title | Kind | Hints | Purpose |
|---|---|---|---|---|
| `nexus_status` | Connection status | read | readOnly | Reports the authenticated connection and whether phone approval is required |
| `schema_get` | Get the dashboard format | read | readOnly | The public JSON schema of dashboards (document format only) |
| `destination_list` | List destinations | read | readOnly | Lists the customer's registered destinations |
| `user_source_list` | List my data sources | read | readOnly | Lists the customer's uploaded files: id, name, row count, columns; no values |
| `propose_dashboard` | Propose a dashboard for approval | propose | readOnly=false, destructive=false | Leaves a PENDING proposal (optionally with the attached CSV files); creates nothing until the customer approves on the phone |
| `propose_source` | Propose a data source for approval | propose | readOnly=false, destructive=false | Leaves a PENDING CSV for the customer to review and approve on the phone |

Write tools that change documents in place (`create_dashboard`, `update_dashboard`, `workspace_*`) exist in code but are not offered over MCP (marked destructive if they ever are). Regenerate this table with `node -e` over `TOOL_REGISTRY` filtered to `surfaces.includes("mcp")` if tools change.

## 4. Authentication
| Item | Nexus |
|---|---|
| Type | `oauth_cimd` (Client ID Metadata Document). Dynamic client registration is **not** enabled (verified: no `registration_endpoint`) |
| Authorization server | Clerk (`https://example-app-0000.clerk.accounts.dev`); it advertises `client_id_metadata_document_supported: true`, `none` as a token auth method, and PKCE `S256` |
| Discovery | `POST /mcp` without a token returns `401` with `WWW-Authenticate: Bearer ... resource_metadata="https://your-node.your-tailnet.ts.net/.well-known/oauth-protected-resource/mcp"`; the document's `resource` equals the MCP URL exactly |
| Scope | `nexus:dashboards.read` |
| Callback | Claude's hosted callback `https://claude.ai/api/mcp/auth_callback` (no Nexus action needed) |
| Identity | The customer signs in to **their own Nexus account** (Clerk); identity is the verified Clerk subject, never an email. Nexus and Claude identities are independent |
| Anthropic-held credentials | Not used |

## 5. Data handling (facts from the code; wording for the portal is the OWNER's)
- What Claude can receive, by consent tier, is limited to an allowlist of fields; results are cut to it and checked for secrets before returning.
- Claude can only propose. Approval, rejection and publishing exist only in the customer's authenticated Nexus mobile app. No web or Claude approval path exists.
- Customers are isolated per workspace; a customer disconnecting Claude does not affect any other customer.
- Data is stored on infrastructure the operator controls (a single Windows PC today; SQLite store). Third parties: Clerk (identity), Anthropic (Claude), Tailscale (public network path).
- Account deletion exists (see `ACCOUNT-DELETION-DESIGN.md`).

## 6. Test and launch
- The portal asks you to confirm every tool was exercised as a custom connector. Add Nexus via the install link, connect with a **test Nexus account**, and run each of the six tools. No credentials go into the portal.
- If a Verified review is requested, a reviewer will email for test access: prepare a sandbox Nexus account with sample CSVs and phone approval available. Do not use a real customer's account.
- Automated checks already passing: `scripts/check-connector-url.mjs` (public endpoint, discovery, 401 challenge), `scripts/check-claude-readiness.mjs` (`selfService: true`, `mode: cimd`), the official MCP client end-to-end tests, and the annotation tests.

## 7. Before you submit (OWNER decisions)
1. **Privacy policy.** `PRIVACY-DATA-INVENTORY.md` is the factual base, but it is partly out of date: account deletion now exists, and traffic now crosses Tailscale Funnel (not a Cloudflare Quick Tunnel). Have the policy written and legally reviewed; retention values marked DECISION there still need your choice.
2. **Support contact and company details.**
3. **Icon** and name wording; a display-name change after publication needs re-review.
4. **Availability.** The connector runs on one PC. Decide whether that is acceptable for a public listing: a down machine is a down connector (the portal shows a health badge).
5. **Compliance acknowledgements.** The portal has seven required policy acknowledgements; read the directory terms yourself before ticking them.
6. After approval, press **Publish** in the portal (Owner or "Directory" permission). Escalations: `mcp-review@anthropic.com`.

## 8. Status 2027-01-01
- Inputs you must supply are listed in `MY-INPUT-REQUIRED.md`.
- Privacy policy: draft in `PRIVACY-POLICY-DRAFT.md`, every owner field marked `[OWNER: ...]`; not published. `PRIVACY-DATA-INVENTORY.md` section 7 is updated for account deletion, Tailscale Funnel and SQLite.
- Portal: not opened or submitted. The portal is behind your signed-in account and its Settings/Customize surfaces cannot be driven by Claude in Chrome; the seven acknowledgement topics (directory guidelines, first-party API usage, financial transactions, AI media generation, prompt injection, conversation data collection, public documentation) must be read and ticked by you.
- Company step needs: company name and website, plus a primary contact for review updates.

## 9. Individual developer submission (verified in Anthropic's docs 2027-01-01)
- Allowed: "Anyone on a paid Claude plan can submit through the portal"; Pro/Max/Ultra submit from their own account, no role check. Free cannot.
- Portal steps (in order): Connection, Tools, Listing, Use cases, Company (company name and website plus a primary contact; whether an individual may enter their own name is NOT stated), Authentication, Data handling, Test & launch, Compliance (seven acknowledgements, all required), Review and submit. The docs do not mark fields mandatory vs optional; fill all.
- Data handling answers for Nexus: API is our own (not proxied); no personal health data; no sponsored content.
- Use-case answers: reads the customer's data-source list and writes only pending proposals that the customer approves on the phone; the customer needs a Nexus account and the Nexus mobile app before connecting.
- Not stated by the docs: support-contact format (e-mail vs URL), icon size/format, whether a remote connector strictly requires a privacy policy URL (it is a listing field and checklist item: provide one).
- Publish: after the automatic scan the listing is "Community" by default; press Publish in the portal. "Verified" is a separate request (paid plan + proven domain; the `ts.net` name belongs to Tailscale, so Verified likely needs your own domain).

## 10. Before-approval experience (verified, not guessed)
Only these routes exist for an unlisted connector: the install link (prefills name and URL; the user confirms), manual URL entry, and for Team/Enterprise an Owner adding it org-wide via `claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=Nexus&connectorUrl=<encoded>`. The docs say custom connectors appear "Labeled as custom" and are "never suggested"; a logo/named card is directory-only; no custom-connector icon parameter is documented. So a Gmail/Clerk-like card is NOT available before directory approval.

## 11. Real Claude Desktop acceptance test (you perform; about 10 minutes)
Use Claude Desktop signed in to any paid Claude account, and a second person's phone/Nexus account (or a fresh Nexus sign-up with a different e-mail).
1. Open the `/connect` page link on the public address and click "Add Nexus to Claude". PASS if the Add custom connector dialog opens with name "Nexus" and URL ending `/mcp`. Confirm it.
2. PASS if Nexus is listed in Customize -> Connectors (note exactly how it is labeled and whether any icon shows: record "custom label / no icon / icon").
3. Press Connect. PASS if a Nexus (Clerk) sign-in opens, asks for the Nexus account (not the Claude e-mail), and returns to Claude as connected. Use a Nexus e-mail different from the Claude e-mail.
4. In a chat open "+" -> Connectors. PASS if Nexus can be toggled on and the six tools appear (Connection status, Get the dashboard format, List destinations, List my data sources, Propose a dashboard for approval, Propose a data source for approval), each with no permission error.
5. Attach a small CSV and ask for a dashboard. PASS if Claude calls the propose tool and says it is waiting for approval; the proposal appears in that Nexus account's phone app and nowhere else; approve it on the phone.
6. Isolation: sign the first account in on another phone; PASS if it sees none of the second account's proposal or data. Disconnect Nexus in Claude for one account; PASS if the other still works.
Report back only the PASS/FAIL line per step and the label/icon note from step 2.
