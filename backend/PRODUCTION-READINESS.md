# Nexus: production readiness (2026-12-29 audit)

Local audit only. No live service, credential, Clerk setting, tunnel, consent grant or sharing switch was changed. **Nexus is not production-ready.**
Status labels: FIXED AND TESTED, IMPLEMENTED NOT EXTERNALLY VERIFIED, BLOCKED BY EXTERNAL CONFIGURATION, NOT IMPLEMENTED, RELEASE BLOCKER.

## Fixed in this pass
| Status | Item | Where |
|---|---|---|
| FIXED AND TESTED | Expired pending proposals kept their CSV text (single-source proposals forever; bundles until someone next proposed). Now `Store.sweepProposals` deletes the text as soon as a proposal can no longer be approved, removes the record `keepDecidedMs` later, and runs at start-up and every 10 minutes. | `src/store.mjs`, `src/server.mjs`, `test/proposal-retention.test.mjs` |
| FIXED AND TESTED | Approving a source proposal whose text was already removed threw a TypeError; it now answers `expired`. | `src/store.mjs` |
| FIXED AND TESTED | `propose_dashboard` refusals carried no reason to the assistant. Only `invalid_dashboard` now carries a validated path and message. | `src/content.mjs`, `src/tools.mjs`, `test/mcp-error-detail.test.mjs` |
| FIXED AND TESTED | Bundle source-name collisions: reuse only on exact table identity, never overwrite. | `src/user-sources.mjs`, `test/bundle-source-reuse.test.mjs` |

## Release blockers
1. ~~Customers cannot enable their own sharing.~~ **FIXED AND TESTED (2026-12-29):** `GET /api/mobile/v1/sharing`, `POST .../sharing/enable|disable`. Off by default; enabling needs a verified phone session, the editor role, being the workspace's OWNER (`store.workspaceOf(user) === org`), and the exact acknowledgement the app sends after showing the explanation; it is a standing authorization (no expiry); disabling is enforced on the next MCP call; enable, disable and refused attempts are audited (`org_enable_standing`, `org_disable`, `sharing_denied`, with user and workspace). The operator's global switch remains the platform kill switch. Roles: Nexus has only viewer/editor per workspace, and every provisioned customer is an editor of their own workspace, so ownership is the added least-privilege rule. Tests: `test/workspace-sharing.test.mjs`, `test/connections_test.dart`.
2. **Android release build is signed with the debug key** (`android/app/build.gradle.kts`) and the release manifest has **no INTERNET permission**, so a release build cannot reach the backend. A release keystore, `key.properties`, the permission and a production API origin are needed.
3. **No iOS project exists** (`mobile\ios` is absent). The sign-in vault, browser and redirect ports are Android-only (`MainActivity.kt`); iOS needs a Keychain vault, `ASWebAuthenticationSession`, URL scheme and bundle id.
4. **Development origin.** The app and backend use a Cloudflare Quick Tunnel whose URL changes on restart. Production needs a stable HTTPS hostname.
5. **No account deletion** (store policy for both stores) and no privacy policy / data-safety disclosures.
6. **Claude connector registration.** Dynamic client registration is off; each customer connecting Claude relies on the one Clerk OAuth app and the account-level connector URL. Whether Claude's per-customer connector flow works against this Clerk instance has not been verified with a second real account.

## Production deployment requirements
- Stable HTTPS origin (named Cloudflare Tunnel or a reverse proxy with a real certificate). Set `NEXUS_PUBLIC_ORIGIN` to it; token audiences (`<origin>/mcp`, `<origin>/api/mobile`) and the Clerk OAuth redirect `app.nexus.mobile://oauth2redirect` follow from it. Rebuild the app with that origin (`NEXUS_API_ORIGIN`).
- Production Clerk instance (the current one is a development instance), with secrets in the host's secret store, not in files in the repository.
- Process supervision (service manager) with restart on failure; one server process per data directory (the store lock enforces it).
- Health check: `GET /.well-known/oauth-protected-resource/mcp` returns 200 (there is no dedicated `/health`).
- Backups: copy `data/` (`store.json`, `sources/`, `consent-grants.json`, `egress-switches.json`) while the server is idle or after a lock; the server already makes a pre-provisioning copy under `data/backups`. Restore by replacing the folder with the server stopped.
- Rollback: keep the previous release folder; the store format only adds optional keys.
- Logs go to stdout and contain ids and event names only; ship them to a log service and keep retention short.
- Dependency note: `npm audit --omit=dev` reports 3 low-severity findings (hono AWS Lambda adapter path confusion, via the MCP SDK); the adapter is not used here. Update with the MCP SDK when a release is available.

## Not externally verified
Clerk sign-up/sign-in with a second real account, Claude Desktop connecting with a second account, iOS anything, Google Play / App Store review.


## Update 2026-12-29 (second audit pass)
Detailed documents: ACCOUNT-DELETION-DESIGN.md, PRIVACY-DATA-INVENTORY.md, PRODUCTION-NETWORKING-MIGRATION.md (backend repo); docs/IOS-READINESS.md, docs/ANDROID-RELEASE.md (app repo).
- **Release signing and INTERNET:** IMPLEMENTED, release refusal tested (no keystore exists; the signed path is unverified).
- **Account deletion:** NOT IMPLEMENTED. Release blocker (both stores require it). Design done. Also: no retention limit for conversations or backups (`data/backups` never pruned and holds full store copies).
- **Privacy policy and in-app link:** NOT PRESENT. Release blocker. Inventory done; wording needs the owner and legal review.
- **iOS:** NOT IMPLEMENTED, build verification BLOCKED (no macOS/Xcode). Channel contract is now pinned by test/platform_channel_contract_test.dart.
- **Production networking:** NOT DONE. New finding: src/secret.mjs refuses any Clerk key that is not sk_test_, so production cannot start until that guard is changed deliberately.
- **store-race flake:** root cause found. Under CPU saturation one write can be REFUSED (fail-closed lock/rename timeout): 299 of 300 acknowledged, none lost. The test wrongly demanded 300/300. It now asserts the safety property and allows only the known refusal kinds. No product defect.
- **npm audit:** the 3 low findings (hono) are fixed by moving the pinned override 4.13.24 → 4.13.26 (patch release); audit reports 0; full backend suite passes.


## Update 2026-12-29 (b) — account deletion and self-service Claude connectivity
- Account deletion: **IMPLEMENTED, LOCALLY TESTED** (backend + phone). Not verified with a real account. Clerk identity deletion is **not wired by default** and was never called: deletions end in `awaiting_identity` until the operator enables `NEXUS_CLERK_ACCOUNT_DELETION=enabled` against a production instance. Details: `ACCOUNT-DELETION-DESIGN.md`.
- Backup retention (30 days) will start pruning `data/backups/` when a restarted server runs its sweep — copy the two real 2026-12-24 backups first if wanted.
- Self-service Claude connectivity: Nexus's side **IMPLEMENTED, LOCALLY TESTED** with two synthetic customers; the customer still adds the connector in Claude by hand; production Clerk CIMD/DCR, a stable HTTPS origin and a real second-account end-to-end are **EXTERNALLY DEPENDENT / NOT VERIFIED**. See `CLAUDE-SELF-SERVICE.md`. **Not production-ready.**

## Capacity and storage audit (2026-12-31)
**Architecture:** one Node process owns `data/store.json` (whole-file JSON; every `read()` parses the file, every `change()` re-writes it under a lock), `data/consent-grants.json`, `data/conversations.json` and `data/sources/`. One PC, one process (`instance-lock`). CSV bodies live in `data/sources/`, not in the store.

**Measured** (synthetic stores in a temp folder, 5 dashboards per customer, this PC): 10 customers 0.2 MB, read 1 ms, write 11 ms; 100 customers 1.7 MB, read 7 ms, write 30 ms; 1,000 customers 17 MB, read 62 ms, write 203 ms; 5,000 customers 85 MB, read 386 ms, write 1.1 s. Writes are serialized, and one request does several reads. Practical ceiling today: comfortable to a few hundred customers, noticeably slow around 1,000, not suitable for thousands. Not unlimited.

**Other limits:** availability equals this PC (power, sleep, Windows Update, home internet) and the Tailscale Funnel bandwidth/node-key limits; a single process with no failover; backups are copies on the same disk.

**Safe migration plan (not executed):** (1) add a storage interface in front of `Store` with the current JSON as one implementation; (2) add a SQLite implementation (`node:sqlite` is already in use) with one table per collection keyed as today (`user|org`); (3) copy-forward migration run offline from a backup copy, verified by a full read-back comparison and by the existing suite run against both implementations; (4) switch by config, keep the JSON file untouched as the rollback; (5) only then consider moving the CSV files. Until then: do not market it as unlimited.

**The 50 cap** (`consent.mjs`, `seen`): the most distinct Claude client ids remembered per person in memory, so an authenticated caller cannot grow memory without bound by inventing client ids. Claude Desktop and claude.ai present one client id, so normal onboarding never gets near it. Kept as is.


## Storage migration (implemented)

- **What exists now:** `src/store-sqlite.mjs` (SQLite backing: one row per record, owner index, WAL + `synchronous=FULL`, integrity check on open, copy-on-write drafts so a change writes only the rows it touched, in one transaction; reads come from a frozen in-memory copy refreshed only when another process commits), `src/store-migrate.mjs` + `scripts/store-migrate.mjs` (verified backup, build-verify-rename-marker migration, verified rollback, `status`/`verify`), engine chosen by `data/store-backend.json`. `Store`'s API is unchanged; the JSON engine is still the default until the marker exists.
- **Measured (same synthetic shape as the earlier JSON numbers):** 1,000 customers: read 0.017 ms (JSON 62 ms), a point change about 10 ms (JSON 203 ms). Writes no longer grow with the number of customers.
- **Tests:** `test/store-sqlite.test.mjs` (11): migration equality and byte-identical backup, repeatability, kill mid-migration, failed verification refuses to switch, rollback round trip, startup switch, copy-on-write semantics, two processes writing at once, kill -9 during writes then integrity check, damaged file refused, owner-index isolation + speed.
- **Still true:** one PC and one process; the cross-process file lock is kept. Power, sleep, internet, Tailscale Funnel limits and the 2027-06-28 node key expiry are unchanged. SQLite makes the data safer on a crash; it does not make the PC available. Backups are on the same disk. `node:sqlite` is experimental in Node 22 (prints a warning); pin the Node version.

**Node and `node:sqlite` risk (explicit):** the SQLite engine uses Node's built-in `node:sqlite`, which is *experimental* in Node 22 (it prints an ExperimentalWarning and its API may change in later majors). Nexus is therefore pinned to Node 22 (`engines` ">=22.14.0 <23", `.node-version` 22.14.0, the version all tests ran on). Do not upgrade Node without re-running the full suite on both engines. The JSON engine remains the rollback path and needs no SQLite. No third-party native module is used (zero cost, nothing to compile).
