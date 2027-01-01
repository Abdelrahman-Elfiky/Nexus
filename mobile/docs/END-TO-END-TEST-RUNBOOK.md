# Laptop-to-phone end-to-end test: dependency map and runbook

Status on 2026-12-28 (verified against files and running processes, not old reports): **backend not running, no tunnel running, the old Quick Tunnel address no longer answers, phone not connected to adb.** Nothing below that needs those has been run live.

## Dependency map
```
Claude Desktop (laptop)  --HTTPS + OAuth-->  <public origin>/mcp  --tunnel-->  Nexus backend (127.0.0.1:8787, backend, data\store.json)
Nexus phone app          --HTTPS-->          <public origin>/api/mobile/v1/*  --tunnel-->  same backend
Clerk development instance: signs people in (phone: native Clerk session or OAuth; Claude: OAuth authorization server for /mcp). Backend checks every token + a Clerk membership lookup.
```
- Same backend, same store: a source Claude proposes is visible to the same person's phone because both resolve to the same user + organization. Identity never comes from tool arguments.
- **Native phone sign-in** uses the fixed audience `nexus-mobile-native-v1` (backend `config.json`): it does not depend on the tunnel address. **OAuth sign-in (Google through the browser) and the Claude connector** use audiences derived from the public origin (`<origin>/api/mobile`, `<origin>`/mcp) and so change when the address changes.
- Build-time values in the phone app: `NEXUS_API_ORIGIN`, `NEXUS_OAUTH_AUDIENCE`, `NEXUS_OAUTH_ISSUER`, `NEXUS_OAUTH_CLIENT_ID`. Backend run-time value: `NEXUS_PUBLIC_ORIGIN` (environment only).

## The Claude Desktop contract (read from the code, `src/tool-registry.mjs`, `src/tools.mjs`, `src/store.mjs`)
| Tool | Needs | Notes |
|------|-------|-------|
| `nexus_status` | T1 | connectivity check |
| `destination_list` | T1 | names of destinations |
| `schema_get` | T1 | static dashboard document schema (no data) |
| `propose_source { name 1–60 chars, csv 1–90,000 chars }` | **T3** (needs T2 and T1) | pending record only; refused (never cut) when over the limit, ragged, binary, duplicate header, unterminated quote; max 5 pending; 24 h life |
| `user_source_list` | T2 | ids (`u_…`), names, row counts, column names and types, never values |
| `propose_dashboard { definition }` | T1 | pending record only; the review resolves the data source for its owner |
No tool approves, saves or deletes. Approve/reject are phone-only routes that refuse an assistant token.

**CSV size reality:** the MCP argument limit is 90,000 characters (about 1,500–3,000 typical rows), much lower than the 2 MB / 50,000-row limit of the phone upload. A bigger file is refused by Nexus; it is never truncated. Supported alternatives: split the file into several files of at most 90,000 characters (5 can wait at once), or add the file in the Nexus app itself (Account → Your data sources → Upload a CSV file, up to 2 MB). Do not let Claude sample, summarise or replace the data without telling you.

## Paste into the Claude Desktop project instructions (or the first message)
> You are connected to Nexus. When I attach CSV files: read them; call `schema_get` and `user_source_list`; for each file call `propose_source` with the file's text exactly as it is (never shortened, sampled, summarised or invented). If Nexus refuses a file, tell me the reason and the limit (90,000 characters) and offer only: splitting the file, or me uploading it in the Nexus app. After each proposal say clearly that I must review and approve it in the Nexus phone app, and stop. Do not claim a source exists until `user_source_list` shows it. When it does, build a dashboard document only from its real column names and types and call `propose_dashboard`; then tell me to approve it in the phone app. You cannot approve or save anything.

## One-time consent (done by the person, in the app; this work granted nothing)
Account → Claude connection → allow, in order: "Navigation and dashboard proposals" (T1), "Names and columns of your uploaded files" (T2), "Sending data files for your approval" (T3). Organization external sharing must be on for that organization by its owner; this work did not change it.

## Runbook for the real test (every step needs you; none was run)
1. `.\scripts\start-public-test.ps1` starts the tunnel and the backend and prints the new origin, checks `…/.well-known/oauth-protected-resource/mcp` (expect 200) and unauthenticated `/mcp` (expect 401).
2. `.\scripts\build-phone-apk.ps1 -Origin https://<printed origin>` builds the phone app for that origin and compares signing certificates with the installed app; add `-Install` only when the certificates match and the phone is connected (in-place `install -r`, data kept).
3. Claude Desktop → Settings → Connectors: add or update the Nexus connector URL to `https://<printed origin>/mcp` and sign in in the browser. (Connectors live in the account; there is no supported file or CLI to do this for you.)
4. Phone: open Nexus; if it shows signed out (OAuth audience changed), sign in once; grant consents above.
5. Attach a CSV (≤ 90,000 characters) in Claude Desktop, ask for a dashboard; approve the source, then the dashboard, in the phone app; open it from the Library.
If the address changes again (tunnel restarted): repeat 1–4. A named tunnel on a domain you own would remove this; it needs a Cloudflare account and domain that this work does not have.

## What is verified, and how
- Backend: full suite `node --test test/*.test.mjs` = 590 tests, 589 pass; the one failure is a pre-existing intermittent `fetch failed` in `isolation-lifecycle` (passes in isolation 2 of 3 runs), unrelated to these files. New `test/desktop-workflow.test.mjs` (4 tests): the whole chain, anonymous/junk 401, malformed/binary/oversized refusal, expiry. These are **backend integration tests** with a fake identity provider and a temporary store.
- Mobile: widget and unit tests with fake backends (proposal lists, review, approve/reject, offline, themes, no overflow). Not end to end.
- **Not done:** real Clerk sign-in, live public HTTPS, real Claude Desktop, physical phone.
