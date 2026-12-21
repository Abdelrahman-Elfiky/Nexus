# Nexus proof of concept: Clerk + Remote MCP (Stage A, local only)

Clerk is the authorization server. This folder holds only the **resource server** (MCP + read API), a scripted
OAuth client and tests. It is throwaway code, not the Nexus product.

| Path | What |
|---|---|
| `src/auth.mjs` | authentication: Clerk SDK verification, plus our own issuer and audience checks |
| `src/authz.mjs` | authorization: scopes, organization membership, ownership, role, disconnect |
| `src/tools.mjs` | MCP tools `whoami`, `list_dashboards`, `get_dashboard`, `create_dashboard`, `update_dashboard` |
| `src/app.mjs`, `server.mjs` | HTTP on loopback: metadata, `/mcp`, `GET /api/dashboards[/id]` |
| `vendor/` | copies of Nexus's built dashboard validator and schema (the originals are untouched) |
| `src/oauth-client.mjs` | lifecycle tests against real Clerk |
| `test/` | offline tests (own signing key), Claude Code handshake, `dryrun/` stand-in rehearsal |

Run offline checks: `npm test` · `node test/claude-handshake.mjs` · `node test/dryrun/dryrun.mjs`
Type check (uses the compiler already in the Nexus project, read-only):
`node D:\Nexus\node_modules\typescript\bin\tsc -p D:\nexus-poc\tsconfig.json`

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
