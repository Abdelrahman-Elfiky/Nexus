# Account deletion: audit and design (NOT IMPLEMENTED)

Status: design only. Nothing here deletes data; no deletion code exists today. Both Apple (App Store Review Guideline 5.1.1(v)) and Google Play
(user data / account deletion policy) require an in-app way to delete an account that was created in the app, and Google Play also requires a web
address where deletion can be requested. Verify the current wording of both policies before submitting.

## 1. What exists today (verified in code)
- Account creation: automatic. First sign-in provisions a personal Clerk organization (`src/workspaces.mjs`, `store.adoptWorkspace`), recording
  `workspaces[user] = org` and the editor role.
- Sign-out: `POST /api/mobile/v1/logout` revokes the access token (`jti`) and the Clerk session (`sid:<id>`, 7 days) in the store. It does not delete anything.
- Deletion/export: none. `grep` finds no delete, purge, forget or export function for a user.

## 2. Where one person's data lives
| Location | Contents | Keyed by | On deletion |
|---|---|---|---|
| `data/store.json` `dashboards`, `destinations`, `groups`, `workspaces` (layouts) | dashboard definitions | `ownerId` | delete |
| `store.json` `userSources` + `data/sources/<id>.json` | uploaded CSV names, columns, ROWS | `ownerId` | delete both (the rows file is the largest personal-data item) |
| `store.json` `proposals`, `sourceProposals` | pending/decided proposals; source proposals hold CSV text | `ownerId` | delete (already swept after 24 h / 7 d) |
| `store.json` `workspaces[user]`, `roles["user|org"]`, `seeded["user|org"]`, `revoked["user|client"]`, `connectionEpochs` | membership and connection state | user | delete |
| `store.json` `revokedTokens` (`jti`, `sid:`) | token ids until they expire | token | KEEP until expiry (security: a deleted user's token must stay dead) |
| `data/conversations.json` | in-app assistant conversations | user | delete. NOTE: no retention limit exists today |
| `data/consent-grants.json` | what each connected Claude client may do | user, org, client | delete |
| `data/egress-switches.json` | the workspace's sharing switch | org | delete the personal org's entry |
| `data/consent-audit.jsonl` | append-only security events: event, user, org, client, tier, policy version | user | DECISION NEEDED: keep minimal metadata for a fixed period, replacing the user id with a one-way hash; never rewrite history silently |
| `data/backups/store-before-provisioning-*.json` | FULL copies of the store, made at provisioning | all users | a deleted user's data survives here. Needs a retention rule (prune after N days) before launch |
| Server logs (stdout) | user ids in events such as `mobile_signout` | user | keep short, rotate; never log content |
| Clerk (external) | user, personal organization, sessions, OAuth tokens, email | Clerk ids | delete through Clerk's backend API (needs the Clerk secret key, see §5) |
| Phone | tokens in Android Keystore vault; in-memory state | device | clear vault slots on deletion |

## 3. Workflow
1. **Where**: Account screen → "Delete account". Signed-in phone session only (`viaSession`), never an MCP token.
2. **Recent sign-in required**: refuse unless the token was issued within ~5 minutes (re-authenticate through the existing OAuth flow with `prompt=login`).
3. **Explain** exactly what is deleted (dashboards, uploaded files and rows, conversations, connections, the workspace, the sign-in account) and what is
   kept (minimal security audit metadata, for the stated period).
4. **Confirm** twice: acknowledgement constant (like `claude-access-v1`) plus the person typing a confirmation word.
5. **Who**: the person deleting their own account; the personal-workspace owner. A user who is only a member of someone else's organization is
   REMOVED from it, which does not delete that organization or its data.
6. **Server steps** (`POST /api/mobile/v1/account/deletion`), each idempotent and resumable:
   1. Audit `account_deletion_requested` (fail closed: no audit line, no deletion).
   2. Immediately and atomically: switch the workspace sharing OFF, revoke every grant, revoke the current token and session, and write a
      tombstone `deletions[user]`. Every admission check (`readAs`, MCP admission) must refuse a tombstoned user. This is the point of no return for access.
   3. Optional grace period (recommended 7 days, cancel by signing in again); the tombstone blocks Claude access during it.
   4. A job removes the rows of §2 in the order: grants → proposals → sources (rows files first, then records) → dashboards/destinations/layouts →
      conversations → workspace/roles → switch entry. Each step under the store lock; a crash leaves a tombstone, and a re-run finishes.
   5. Delete the Clerk user (and personal organization) through Clerk's backend API.
   6. Audit `account_deleted` with the hashed id only.
7. **Phone**: after the server accepts, clear the vault and all in-memory state, show a confirmation, return to sign-in.
8. **Web address** (Google Play): a public page explaining how to delete in the app and how to ask for deletion if the app is no longer installed.

## 4. Safeguards and tests required before implementing
- Authorization: ownership of the personal workspace re-derived server-side (`store.workspaceOf`), never from client input; a test that A cannot delete B.
- Tombstone enforcement across every route family (browser, mobile, MCP) and existing MCP sessions: a test per family.
- Idempotency and crash safety: kill the job between each step and prove a re-run completes.
- Verify nothing of the user remains by scanning every file in §2 for the user id and org id after deletion.
- Isolation: a second tenant's data is byte-identical before and after.
- Never run against live data in tests; temporary stores only.

## 5. Blockers and decisions (need the owner)
- The backend refuses any non-development Clerk key (`src/secret.mjs` requires `sk_test_`); production deletion in Clerk needs a production secret key and a change to that guard.
- Retention period for audit metadata and backups, and the grace period: product/legal decisions.
- Whether Clerk deletion is automatic or performed by the operator after the grace period.


## Implementation status (2026-12-29)

**IMPLEMENTED, LOCALLY TESTED** (`src/account-deletion.mjs`, `test/account-deletion.test.mjs`, Flutter `test/account_deletion_test.dart`). NOT verified with a real account; the live Clerk deletion has never run.

- **API** (verified phone session of the account owner only; the account is always the caller's own, derived from the token and store, never from the request): `GET /api/mobile/v1/account/deletion`, `POST .../deletion/prepare` (single-use 5-minute confirmation bound to user+session, returns counts), `POST .../deletion` (`confirmationId`, `phrase: "DELETE"`, `acknowledge: "delete-account-v1"`), `POST .../deletion/cancel`.
- **Tombstone**: written first, durably, before anything else (audit event must succeed or the request fails with 503). From then on `admit()` refuses the user on every surface (mobile, browser, MCP, re-admission inside commits); only status, cancel and sign-out remain. The requesting token and its session are revoked; sharing is switched off and consent grants are removed immediately. New workspace provisioning for the user is refused.
- **Grace period**: 7 days (`GRACE_MS`). Cancel is possible only while pending and before the deadline; cancelling does **not** restore sharing or grants.
- **Purge** (after the deadline, resumable, each step recorded): conversations → source CSV files → store records (dashboards, destinations, groups, sources, proposals incl. CSV text, workspace layouts, roles, seeded/revoked/epoch keys) → copies (every `data/backups/*` file is scrubbed of the user's records, unparseable or unscrubbable copies naming the user are deleted, `*.set-aside-*` files containing the ids are deleted) → audit log pseudonymization (user/org ids replaced by one-way labels; history kept). A final scan of every managed file must find no trace, otherwise the deletion stays "purging" and retries. Other people's records and a workspace that still has other members are never removed.
- **Backup retention**: bound = 30 days (`BACKUP_MAX_AGE_MS`); the sweep (at start-up and every 10 minutes) prunes older backup files for everybody. **Note for the operator:** the two existing real backups (dated 2026-12-24) will be pruned about 2027-01-23 once a restarted server runs the sweep. Copy them elsewhere first if they are wanted. Backups outside `data/` (disk images, OS snapshots, cloud snapshots) are outside this mechanism and need their own retention.
- **Clerk boundary**: `identity` provider interface (`deleteOrganization`, `deleteUser`). Default `noIdentityProvider` always answers `not_configured`, so after the data purge the state is **`awaiting_identity`** — never "completed" and never faked. `clerkIdentityProvider` exists but is wired only when the operator sets `NEXUS_CLERK_ACCOUNT_DELETION=enabled` (never in tests, never done here). The organization is deleted only if the user is its sole member; failures are retried with backoff (5 min doubling to 6 h); status holds only codes (`clerk_500`), no secrets or PII. When the provider confirms, the record collapses to `{status:"completed"}` with no raw ids.
- **Known limitation**: the confirmation proves a live verified phone session plus the typed phrase; it is not a fresh re-authentication (Clerk `auth_time` / forced re-sign-in is not implemented).
- **Phone**: Account → Delete account: explanation with counts, typed DELETE, local sign-in cleared immediately on success, signing in again during the grace period shows the date and a Cancel button; `awaiting_identity` is shown as "not finished".
