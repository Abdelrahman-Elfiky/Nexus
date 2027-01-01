# Real-world verification procedures (nothing here has been run by the assistant)

Connector URL (STABLE, Tailscale Funnel): https://your-node.your-tailnet.ts.net/mcp

### Claude Desktop migration (one time)
Settings > Connectors > Nexus: change/remove the old trycloudflare URL and add the stable /mcp URL above, then Connect / Sign in with your Nexus account. Your Nexus grant is keyed to Claude's client id, so it should still apply (nexus_status then shows the same workspace fingerprint only if the Clerk secret is unchanged; it is). Phone: install mobile\build\app\outputs\flutter-apk\app-debug.apk with `adb install -r` (same app id and debug signature, data kept), then sign in once.

## A. Existing customer: Disconnect -> Sign in -> nexus_status -> user_source_list
1. Claude Desktop > Settings > Connectors > Nexus (do NOT remove it) > Disconnect.
2. Same entry > Connect / Sign in; sign in with the NEXUS account in the browser.
3. New chat: "Run nexus_status." then "Run user_source_list." Nothing else; no dashboards, no proposals.
4. Evidence is read from backend\.state\backend.log: a `refused ... no bearer token` probe, then `tool {...nexus_status}` and `tool {...user_source_list}` with the SAME user and org as before (workspace consistency). A `refused`/`denied` line names the failing step. nexus_status must show authenticated:true and a stable workspace fingerprint (wsf_...) that is identical before and after the reconnect.
Pass only if all of that is seen. Anything else: send the exact on-screen error and the log lines.

## B. Real second customer (the one action that needs another person)
Needs: a second person with their own phone, their own Nexus sign-in, their own Claude Desktop account (a different Anthropic account, and any e-mail), and optionally their own Gmail in Claude.
1. They install the phone app (same APK), choose Sign up / Sign in with THEIR account. A workspace appears automatically (log: `workspace_ready ... created:true`).
2. In the phone app: Account > Claude connection > turn sharing on and press Allow for Claude.
3. In THEIR Claude Desktop add the connector URL above; sign in with THEIR Nexus account; run nexus_status. Expected: authenticated:true and a DIFFERENT workspace fingerprint from customer one.
4. They attach their own CSV and ask Claude for a dashboard. The proposal must appear ONLY in their phone; customer one sees nothing new. They approve on their phone.
5. Customer one runs nexus_status / user_source_list again: unchanged, and none of the second customer's data.
Do not use customer one's account as the second customer.

## Reading the evidence
`node scripts/verify-from-log.mjs` summarizes `backend\.state\backend.log` read-only (labels only, no ids): distinct customers and workspaces, calls per tool, refusals by reason, and probe-then-call sightings. Customer two is verified only if it shows a second customer label with a DIFFERENT workspace label.

## C. Phone app origin
UPDATE 2026-12-30: `mobile\build\app\outputs\flutter-apk\app-debug.apk` (built 10:58, application id app.nexus.nexus_mobile, Android Debug signature SHA-256 07e52c5a...a9e0) already embeds origin https://benefits-flows-pension-anything.trycloudflare.com, audience <origin>/api/mobile and the Clerk issuer. Whether the PHONE runs it is unverified (no USB; the 09:01Z log line `wrong audience` on /api/mobile/v1/me suggests it reached this origin with an old-audience token, so the app needs one fresh sign-in). If a rebuild is ever needed: it must be rebuilt with NEXUS_API_ORIGIN / audience <origin>/api/mobile, installed with `adb install -r` (same application id and signing key, data kept, never uninstall). Needs the phone on USB once for the install only.
