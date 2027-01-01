# Submission-ready content (copy each block into the portal, in this order)

Portal: https://claude.ai/directory/manage -> Submit new -> MCP connector. Placeholders: `[OWNER EMAIL]`, and the country (Egypt, provisional: confirm), the legal acknowledgements are yours. Verified ready: icon 512x512 PNG (`listing-assets/nexus-icon-512.png`), description 467/2000 chars, one-liner 62/200, name 5/100.

## 1. Connection
- Server URL: `https://your-node.your-tailnet.ts.net/mcp`
- "Users connect to different URLs": leave off (one URL for every customer).

## 2. Tools (synced automatically; current text, rewritten 2027-01-01 to be factual)
- **nexus_status**: Returns the state of this authenticated Nexus connection: authenticated (true for any call that reaches this tool); workspace (a short non-reversible fingerprint of the customer's workspace, never an id); phoneApprovalRequired and approval (dashboard and data proposals only take effect after the customer approves them in the Nexus mobile app, never in Claude). The fields connected, bound and code describe only the optional legacy browser link (browserLinkConnected and browserLinkCode repeat the same values plainly): a Nexus browser tab with the Claude link enabled. Phone-only customers normally have no such tab, so connected=false and no_active_session describe that tab, not this connection. documentVisible is the browser's page-visibility state as that tab last reported it, lastReportedSecondsAgo seconds ago; false means the browser has hidden the page, and true does not prove a person is looking at it.
- **schema_get**: The JSON schema of dashboard and workspace documents, including the widget types. Static and public: it describes the document format only, never a data source.
- **destination_list**: Lists the customer's registered destinations (websites and dashboards that open inside Nexus). Read-only.
- **user_source_list**: Lists the data files (CSV uploads) the customer has added in Nexus: for each its id, name, row count, and column names and types. No cell values are returned. The id is what a dashboard data binding uses as its source (dataset "data"). Read-only.
- **propose_dashboard**: Creates a pending dashboard proposal for the customer. Nothing is created until the customer reviews and approves the proposal in the Nexus mobile app; Claude cannot approve, reject or publish it. Inputs: definition, a complete dashboard document matching the Nexus dashboard schema; files (optional), CSV files attached in the conversation, each with a ref label (for example file-mailings), a name and the exact CSV text, which data bindings in the definition can use as their source by ref so the customer approves the dashboard and its data together, once. Sending files requires the customer's separate permission to send data files. The server assigns id and revision. A data-source reference that Nexus cannot resolve is refused when the customer reviews the proposal. Returns a proposal id and the status pending_approval.
- **propose_source**: Creates a pending proposal to add a CSV data file for the customer. Nothing is saved until the customer reviews the file's columns and rows and approves it in the Nexus mobile app; Claude cannot approve it. Inputs: name, and csv, the file text exactly as it is with a header row (about 90,000 characters at most; a larger file is refused, not truncated). After approval the file appears in the customer's data-source list. Returns a proposal id and the status pending_approval.

## 3. Listing
- **Server name:** `Nexus`
- **One-liner:** `Turn your CSV files into dashboards you approve on your phone.`
- **Description:**
```
Nexus turns your own CSV files into dashboards. Attach files in a Claude conversation and ask for a dashboard: Claude proposes it through Nexus. Nothing is created or published until you review and approve it in the Nexus mobile app. Claude can only propose; it cannot approve, publish, or delete. Your Nexus account is separate from your Claude account (they can use different e-mail addresses), and each customer's workspace is isolated from every other customer's.
```
- **Categories (1-5, pick what the portal offers):** Data & analytics; Productivity; Business intelligence (if offered)
- **Documentation URL:** `https://your-node.your-tailnet.ts.net/connect`
- **Privacy policy URL:** `https://your-node.your-tailnet.ts.net/privacy` (the page is built and returns 404 until every `[OWNER ...]` marker in `legal/privacy-policy.md` is replaced; then it goes live with no restart). Use this URL only after it returns 200.
- **Support** (required by the portal): `[OWNER EMAIL]` or a support URL
- **Icon:** upload `listing-assets/nexus-icon-512.png`
- **URL slug:** `nexus` (permanent once published)

## 4. Use cases
- **Primary use cases:** Create a dashboard from CSV files attached in a Claude conversation; add a CSV as a data source; check which data sources exist.
- **What users need before connecting:** A Nexus account (sign up in the Nexus mobile app) and the Nexus app on their phone to approve proposals.
- **Reads / writes / both:** Both. Reads the list of the user's data sources (names, row counts, column names and types, no values). Writes only pending proposals that the user approves or rejects in the Nexus mobile app.

## 5. Company
- **Company name:** `Nexus`
- **Website:** `https://your-node.your-tailnet.ts.net/connect`
- **Primary contact:** `[OWNER EMAIL]`
(If the portal refuses an individual here, tell me its message.)

## 6. Authentication
- **Requirement:** Required (OAuth).
- **Method:** OAuth with Client ID Metadata Document (CIMD) and PKCE S256; dynamic client registration is not enabled. Choose the portal's "CIMD / no pre-registered credentials" option.
- **Authorization server:** `https://example-app-0000.clerk.accounts.dev` (Clerk)
- **Scope:** `nexus:dashboards.read`
- **Protected-resource metadata:** `https://your-node.your-tailnet.ts.net/.well-known/oauth-protected-resource/mcp` (`resource` equals the MCP URL)
- **Callback:** `https://claude.ai/api/mcp/auth_callback`
- Users sign in to their own Nexus account; it does not need to match their Claude e-mail.

## 7. Data handling
- **API type:** Our own API (not proxied, not third-party).
- **Personal health data:** OWNER DECISION: choose "Other / depends on configuration" (recommended; see `HEALTH-DATA-ASSESSMENT.md`). Do not answer No.
- **Sponsored content:** No.

## 8. Test & launch
Confirm you ran every tool (Claude Desktop test: `CLAUDE-DESKTOP-ACCEPTANCE.md`, or MCP Inspector). Put no credentials in the portal.

## 9. Compliance (yours to read and tick; all seven required)
Directory guidelines; first-party API usage; financial transactions; AI media generation; prompt injection; conversation data collection; public documentation. Nexus facts for your reading: no financial transactions, no media generation; it returns user-supplied data only through a consent-gated allowlist; the public documentation is the `/connect` page.

## 10. Review and submit
Press Submit. After the automatic scan approves it (Community by default) press Publish on the listing page.

## Portal findings (2027-01-01, real portal)
- Steps are: Source, Content, Listing, Test & launch, Data handling, Compliance, Review and submit (no separate Company step; company and contact are inside Compliance).
- Source: the Nexus custom connector already existed in the account; the portal detected "Client ID Metadata Document" for it (real confirmation that Claude sees the CIMD metadata). Choose Always required + CIMD.
- Icon: the portal says "The directory and Claude show the favicon from your server's URL; we recommend leaving it at that. A custom icon replaces it in the directory listing only." It takes an icon URL, not an upload. The public address now serves `/favicon.ico` and `/brand/nexus-icon-512.png` (previously none: Claude's connector list showed a generic grid icon for Nexus).
- Slug field is optional; "nexus" entered. Categories entered: Productivity, Data & Analytics.
- Author name/URL optional; entered Nexus and the /connect URL. Company name/website likewise.
