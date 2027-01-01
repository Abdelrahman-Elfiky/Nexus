# Nexus proof of concept: Clerk + Remote MCP (Stage A, local only)

Clerk is the authorization server. This folder holds only the **resource server** (MCP + read API), a scripted
OAuth client and tests. It is throwaway code, not the Nexus product.

| Path | What |
|---|---|
| `src/auth.mjs` | authentication: Clerk SDK verification, plus our own issuer and audience checks |
| `src/authz.mjs` | authorization: scopes, organization membership, ownership, role, disconnect |
| `src/tools.mjs` | MCP tools `whoami`, `list_dashboards`, `get_dashboard`, `create_dashboard`, `update_dashboard` |
| `src/app.mjs`, `server.mjs` | HTTP on loopback: metadata, `/mcp`, `GET /api/dashboards[/id]` |
| `vendor/` | nine files copied from Nexus (committed) and the Clerk browser package (restored by script) |
| `src/oauth-client.mjs` | lifecycle tests against real Clerk |
| `test/` | offline tests (own signing key), Claude Code handshake, `dryrun/` stand-in rehearsal |
| `SECURITY-ISOLATION.md` | two-tenant isolation tests: what is verified, what is not |

Write access must be recorded: a person with no role record is a viewer. Run `node src/admin.mjs list` for the ids, then
`node src/admin.mjs editor <userId> <orgId>`. The command prints `done` or `NOT APPLIED`; see [STORE-CONCURRENCY.md](STORE-CONCURRENCY.md).

## Setup from a clean checkout
Steps 1 to 4 and the tests were run from a fresh clone on Windows with Node 22.14. Real Clerk sign-in was not.

**Needs:** Node.js 22.14 or newer with npm. The credential and Clerk setup scripts for real sign-in also need Windows (DPAPI).

| Step | Command (from this folder) | Network |
|---|---|---|
| 1. Install packages at the locked versions | `npm ci` | **yes** |
| 2. Restore the Clerk browser package | `node scripts/setup-clerk.mjs` | **yes**, unless the verified archive is already present |
| 3. Confirm Clerk is installed and unchanged | `node scripts/setup-clerk.mjs --check` | no |
| 4. Confirm the Nexus files are unchanged | `cd vendor`, then `sha256sum -c SHA256SUMS` (Git Bash) | no |
| Optional: check the archive against npm's signature | `node scripts/verify-pack.mjs` | **yes** (`--offline`: pinned checksum only, no network) |

- **Committed Nexus files:** the backend cannot start without them. Where they came from, their licence, and why
  their source revision is unknown (`legacy\hub-agent` had no commits) are in `vendor/PROVENANCE.md`.
- **Clerk:** `@clerk/clerk-js` 6.50.5 is deliberately not in Git or `package.json`. The script downloads that exact
  version, refuses anything that does not match the SHA-512 pinned in `scripts/clerk-pin.mjs`, and only then unpacks
  it into `vendor/clerk-js-6.50.5/`. It exits with a non-zero code on failure and will not overwrite differing files
  without `--replace`. The server still serves only the files allowed in `src/static.mjs`.
- `config.json` holds public development values.
- `scripts/sync-vendor.mjs` is not part of setup: it replaces the committed Nexus files.

### Local folders and secrets
None of these is in Git. They hold runtime state or secrets and are ignored.

| Folder | Holds | Created by |
|---|---|---|
| `.state/`, `.state-test-launcher/` | temporary test and launcher files | the tests and scripts themselves; nothing to do by hand |
| `data/` | the local store and server state | the server, when it runs |
| `secrets/` | the DPAPI-protected Clerk secret | `scripts/set-secret.ps1`, run by you |

**Real local backend.** It needs your own Clerk **development** secret key. Follow `CLERK-SETUP.md`, then run
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\set-secret.ps1` and paste the key at the hidden prompt.
The key is not in Git because anyone holding it can act on your Clerk instance; the protected file is also tied to one
Windows user. A clean clone therefore **cannot start** `src/server.mjs`: with no secret it exits before listening, and
there is no default or fallback value.

**Automated tests** need no real credentials. They sign tokens with a key generated per run, fake the membership
lookup, and write any synthetic secret only into a temporary copy under `.state/`. They are Windows-only where DPAPI is
used.

Run offline checks: `npm test` · `node test/claude-handshake.mjs` · `node test/dryrun/dryrun.mjs`
Type check (uses the compiler already in the Nexus project, read-only):
`node legacy\hub-agent\node_modules\typescript\bin\tsc -p backend\tsconfig.json`

Preflight (public data only): `node src/preflight.mjs`

Next: `CLERK-SETUP.md`, then `REAL-CLIENT-TEST.md`. Afterwards: `CLEANUP.md`.

## Credentials: where they are and what protects them
| Item | Location | Protection |
|---|---|---|
| Clerk secret key | `secrets\clerk-secret.dpapi` | Windows DPAPI |
| Script refresh tokens | memory only; revoked when the script ends normally | |
| One access token for the expiry test | `.state\expiry.dpapi` | Windows DPAPI |
| Claude Code MCP tokens, and your Claude login if you `/login` | `.claude-profile\.credentials.json` | **plain text**; folder permissions only |
| Publishable key, client ID | `config.json` | not secret |

**Folder permissions and DPAPI do not protect against programs running as your Windows user, or administrators.**
They can read the plain-text file and can ask DPAPI to decrypt the others.
