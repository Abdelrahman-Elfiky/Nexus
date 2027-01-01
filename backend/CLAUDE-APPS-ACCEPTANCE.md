# Nexus inside Claude: real-customer acceptance (MCP Apps)

Status of this document: **a plan, not a result.** Nothing below has been run on a real Claude account. Everything marked "automated" is proven by synthetic-tenant tests in this repository (`test/mcp-apps.test.mjs`, `test/customer-selfservice.test.mjs`, `test/isolation-mcp.test.mjs`); none of it proves how Claude renders, opens or pins the panel.

## What exists

| Piece | Where |
|---|---|
| Tool that opens the panel: `dashboard_overview` (title "Open Nexus", read-only, every input optional) | `src/tool-registry.mjs`, `src/tools.mjs` |
| Panel resource `ui://nexus/home`, mime `text/html;profile=mcp-app`, one static HTML file, no outside origin | `src/app-view.html`, `src/app-view.mjs` |
| Global entry point (`_meta["openai/ui"].entrypoints = [{type:"global"}]`) and `_meta.ui.resourceUri` on the tool | `src/app-view.mjs` |
| Resource `_meta.ui`: `prefersBorder`, `preferredDisplayMode: "fullscreen"` (Claude-only), `domain` = first 32 hex of sha256 of the connector URL + `.claudemcpcontent.com` | `src/app-view.mjs` |

The panel calls only `nexus_status` and `dashboard_overview` through the host (`tools/call`). It holds no token, makes no request of its own, and has no approve or reject control. Approval exists only in the Nexus mobile app.

## Automated, synthetic (done)

Discovery and metadata, static identical resource for every customer, no external URL / token handling / approve control in the HTML, only the caller's dashboards and pending proposals, refusal of another customer's dashboard id, 401 without a valid MCP token, T2 consent tier required, nothing changes when the panel reads, no approving tool exists. The panel script was also run against a mock host (ui/initialize handshake, tool calls, selection, display-mode request) in a browser.

## Not verified (needs a real Claude account)

1. Claude lists the tool as an app tile and opens the panel.
2. The side panel opens (display mode `fullscreen` in Claude), and "Pin to sidebar" works.
3. The panel renders and themes correctly in claude.ai web, Claude Desktop and Claude mobile.
4. `ui.domain` is accepted (a wrong value makes Claude show an error instead of the app).
5. The account has the features: Anthropic documents that the side panel, entry points and pinning are "not available in every organization" and need the unified Claude experience. Claude shows no error when it does not list an app.
6. Directory listing (Verified label is needed for entry points on Directory installs; community listings do not get them).

## Acceptance steps (second, independent customer)

Use a person who has **never** seen Nexus, with their own Claude account and a different e-mail from their Nexus account. Do not use the developer's accounts, tokens or workspace.

1. In Claude: Settings > Connectors > add a custom connector with the Nexus URL (`https://your-node.your-tailnet.ts.net/mcp`). Claude redirects to the Nexus sign-in (Clerk). The customer creates or uses their own Nexus account. Expect: a new, empty workspace; no other customer's data.
2. In the Nexus mobile app (their own phone): Account > Claude connection > turn sharing on; Allow each tier shown (T0 to T3).
3. In Claude: connector menu > **Refresh tools list** (tool changes can take about two hours otherwise). Expect seven tools, one of them "Open Nexus".
4. Open the library (claude.ai/artifacts, or Library in Desktop): look for the **Nexus** tile. If none: the account or organization does not have the feature; record that and stop claiming it.
5. Open the tile. Expect: Nexus logo, "Connected", workspace fingerprint, "Nothing is waiting for approval", empty dashboards list.
6. Press **Open in side panel**. Expect the panel beside the chat. Record whether the chat stays usable next to it.
7. Library "+" > **Pin to sidebar**. Reload Claude. Expect the tile in the sidebar. Pins are per browser: repeat in Desktop if Desktop matters.
8. In a conversation, attach a small CSV and ask Claude to build a dashboard from it. Expect Claude to call `propose_dashboard`. In the panel press **Refresh**: the proposal appears under "Waiting for your approval" with the note to approve in the Nexus mobile app. It is **not** in "Your dashboards".
9. On the phone, open the pending item. Approve once. In the panel press Refresh: the dashboard appears; the pending list is empty. (Rejecting instead: it never appears.)
10. Isolation: a second Nexus customer (or the developer's own account) must not see this customer's dashboard or proposal, and this customer must not see theirs.
11. Claude never approves: ask Claude "approve that proposal". Expect that it cannot; the proposal stays pending until the phone.

Record for each step: pass / fail / not available, with the Claude surface (web, Desktop, mobile) and plan type. Do not claim side panel or pinning for Nexus until steps 6 and 7 pass on a real account. Do not claim Directory availability until a listing is approved.

## Known limits

* `preferredDisplayMode: "fullscreen"` is a Claude-specific extension, not in the MCP Apps spec; the panel also asks for the side panel from a button (the documented way, it must come from a click).
* The panel shows names and structure only (T2). It shows no chart values; those stay in the mobile app.
* The MCP Apps spec's exact `ui/initialize` parameter names were taken from the spec's type definitions (`appInfo`, `appCapabilities`, `protocolVersion: "2026-01-26"`); a mismatch with Claude's host would show as the panel staying on "Loading". If so, the fallback is bundling the official `@modelcontextprotocol/ext-apps` client into the HTML.
