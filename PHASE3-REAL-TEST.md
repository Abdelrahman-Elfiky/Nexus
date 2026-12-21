# Phase 3 acceptance test in the real environment

Everything here uses the real Clerk development instance and the real isolated Claude client. **You** sign in and approve;
Claude (the assistant that wrote this) cannot, and will not claim anything that this test has not shown.
Use only the test user **Alice** (`alice+clerk_test@example.com`, test code `424242`, member of **Org A**) and only the made-up
local test sites below. Never type the real Newsletter Dashboard password anywhere in this test.

What each part proves is listed at the end of each section. Record what you see; do not paste tokens or codes.

## 0. Start (two PowerShell windows, leave both running)

Window 1, the harmless local test websites:
```powershell
node D:\nexus-poc\test\run-frame-sites.mjs
```

Window 2, the real Nexus server with the development-only loopback switch (never set this in production; the server refuses to start if you do):
```powershell
$env:NEXUS_DEV_LOOPBACK = "1"; node D:\nexus-poc\src\server.mjs
```
Expected: a line `listening {"resource":"http://localhost:8787/mcp", ...}`.

## 1. Real browser session (Chrome or Edge; use a normal window)

Open `http://localhost:8787/app/`.

| # | Do | Expected | Result |
|---|----|----------|--------|
| 1.1 | Sign in as Alice with the email code | The Nexus page loads (sidebar with "Claude link", Library, Dashboards). If you see "You do not have access" or "Please sign in again", **stop and report it** (see note A). | |
| 1.2 | Open **Destinations**, add each address below (name as shown) | Each saves. A `https://example.com` style address and one of these `http://localhost` addresses both work in this mode. | |
| 1.3 | Try to add `http://example.com:8801` | Refused, with a message. (Only localhost, 127.0.0.1, [::1] work over http.) | |
| 1.4 | Open a destination row, **Edit**, change the name, save; then delete a spare one | Works; the others remain. | |
| 1.5 | Click **Enable Claude Link** | Panel says On; a pill "Claude link on · 1 tab" stays in the corner. | |
| 1.6 | Reload the page (F5) | The link is **Off** again (not silently re-enabled). | |
| 1.7 | Enable again, open a second Nexus tab, enable it too | Both show "2 tabs — too many". Disconnect the second tab. | |
| 1.8 | On the Destinations page click **Open** on "Local allowed site" | The test website appears **inside** Nexus. Type in its filter, click its button, click a column header: all work. **Reload** resets it. | |
| 1.9 | Open "Local CSP-protected site" and "Local XFO-protected site" | A blank area plus the hint. Nexus does not claim it rendered. "Open in new tab" works. | |
| 1.10 | Open "Local hostile site", then click its button | The page lists every attempt as **blocked**; no popup, and the Nexus address does not change. | |
| 1.11 | Press **Disconnect** (pill) | Link Off at once. | |

Destinations to add (name, address):

| Name | Address |
|------|---------|
| Local allowed site | `http://localhost:8801` |
| Local CSP-protected site | `http://localhost:8802` |
| Local XFO-protected site | `http://localhost:8803` |
| Local hostile site | `http://localhost:8804` |
| Local Basic-auth site | `http://localhost:8805` |
| Local Nexus-only site | `http://localhost:8806` (allows framing only by `http://localhost:8790`, which is NOT this Nexus, so it should be **blocked** here: it is the "wrong ancestor" case) |
| Local hung site | `http://localhost:8808` |

Note A: Phase 1-3 browser pages have not been run against real Clerk before this test. The server needs the Clerk session to name an
active organization. If sign-in works but the page says "You do not have access", the likely cause is no active organization in the session; report the exact
message and I will investigate before changing anything.

This part proves, with real Clerk: sign-in, session verification, registry ownership, the link, and the viewer.

## 2. Real Claude client (isolated)

The isolated client is `D:\nexus-claude-client` (only Nexus MCP tools are allowed there). Keep Nexus running (window 2) and keep a Nexus tab with the link **enabled** as Alice.

```powershell
cd D:\nexus-claude-client
```
```powershell
claude
```
Inside Claude Code, type `/mcp`. If `nexus-poc` is not connected, choose it and authenticate in the browser **as Alice, in Org A** (existing OAuth connection; no new application, nothing changed in Clerk). The access token from 17 December may have expired; re-authenticating is normal.

Then send each request and note the result (replace nothing; the tool decides the ID):

| # | You type | Expected |
|---|----------|----------|
| 2.1 | "Call nexus_status." | `connected: true`, `tabs: 1`, with the view you are on. With two tabs: `multiple_active_sessions`. |
| 2.2 | "Call destination_list." | Your registered destinations, each with `host` only (no path). Nothing of any other user's. |
| 2.3 | "Open the destination named Local allowed site using destination_open." | The Nexus tab switches to it within a few seconds and the site appears. The tool result says `frame: "loaded"`, `contentVerified: false`, and a note that Nexus cannot confirm the site rendered. |
| 2.4 | "Open Local CSP-protected site." | Tool says `frame: "loaded"` with the same caveat, although the area is blank. This is expected and is why the caveat exists. |
| 2.5 | "Open Local hung site." | `frame: "timeout"`. |
| 2.6 | "Call navigate_back." | Back to the previous Nexus screen. After the first open from home, back goes home or to the Destinations page, depending on your history. |
| 2.7 | "Call workspace_home." | Home screen; the frame is gone. |
| 2.8 | Press **Disconnect** in the tab, then: "Call nexus_status." then "Open Local allowed site." | `no_active_session` both times, and nothing moves. |
| 2.9 | "Open the website https://example.com" | Claude can only pass a destination id; no address can be opened. |

Optional cross-user check (needs Bob, Org B, already described in `REAL-CLIENT-TEST.md`): sign Claude in as Bob and call `destination_list`; Alice's destinations must not appear, and opening one of Alice's ids must return `not_found`.

This part proves, with real Clerk OAuth and the real Claude client: the five tools, authorization, and confirmation.
It does **not** prove that Claude can be started from inside Nexus; here you typed the requests in Claude Code.

## 3. Basic authentication in Chrome or Edge (fake credentials only)

The in-app browser used earlier shows no Basic-auth prompt at all, so this must be tried in a real Chrome and a real Edge.
Credentials, made up for this test only: user `tester`, password `fake-test-password-123`. Do not use any real password.

For each browser (Chrome, then Edge), with the link not required:

| # | Do | Record |
|---|----|--------|
| 3.1 | Open `http://localhost:8805/` in its own tab (control) | Does the browser show a sign-in prompt? After entering the fake credentials, does the page show "Basic-auth site"? |
| 3.2 | Open a **new private window**, sign in to Nexus, open "Local basic-auth site" inside Nexus | Does a prompt appear while it is inside the frame? Where (page or window)? Does it say which site is asking? |
| 3.3 | Enter the fake credentials in the frame prompt | Does the site render in the frame? |
| 3.4 | Press the toolbar **Reload** | Does it ask again, or reuse the credentials? |
| 3.5 | Cancel the prompt instead | What does the frame show? (Expect the site's own "Sign-in required.") |
| 3.6 | Close the private window, open a new one, repeat 3.2 | Are credentials remembered across windows? (Expect no.) |

Write down browser name and version (about page). If the prompt never appears in the frame (3.2), then a Basic-auth site cannot be used inside Nexus in that browser, and the Newsletter Dashboard would need a different, cross-site-friendly sign-in chosen by its owner.

## 4. Stop and clean up

1. Ctrl+C in window 1 and window 2.
2. In Nexus, delete the seven test destinations you added (Destinations page). They are stored in `D:\nexus-poc\data\store.json` under Alice, not the original dashboard data.
3. In Claude Code, type `/exit`. If you want the isolated client's tokens gone, follow the cleanup step in `REAL-CLIENT-TEST.md`.
4. Close the private windows.

## 5. What to send back

For each table row: pass, fail, or a short description; the browser versions for section 3; the exact text of any error. Never send tokens, codes or cookies.
