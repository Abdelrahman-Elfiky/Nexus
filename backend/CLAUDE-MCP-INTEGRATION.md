# Connecting Claude to Nexus over MCP (preparation; nothing here connects to a real Claude)

## Architecture (recommended)
Claude Code connects **directly** to `http://localhost:8787/mcp` over Streamable HTTP. No stdio adapter. Sign-in is the OAuth
flow Nexus announces (RFC 9728 metadata at `/.well-known/oauth-protected-resource/mcp` -> Clerk development instance as the
authorization server). Claude Code stores its own tokens; Nexus configuration files never hold one.
Template: `integration/claude-code.mcp.template.json` (placeholder `<NEXUS_MCP_URL>` only).
Claude Desktop is not the first client: its custom connectors are reached from Anthropic's cloud (needs a public HTTPS address) and
its local config file launches stdio programs. Either would mean a new component or exposing the server. (Stated from general
knowledge of those clients; not verified in this session.)

## Identification and authorization
Every request: OAuth access token verified (signature, issuer, audience = the /mcp address, expiry, `nexus:dashboards.read`),
then a bounded Clerk membership lookup for the token's organization (fail closed), then role/ownership from the local store.
Identity never comes from tool arguments (strict schemas).

## Consent (human-controlled)
Granted and revoked only by the person, from a verified browser session on Nexus's own origin (`/api/consent`, `/revoke`). No
MCP tool or model output can reach it. Grants are bound to the membership ID, expire, are ended by removal, disconnect,
revocation or a switch turning off, and a late/timeout lookup can only end a grant. Without a grant every tool returns
`consent_required`.

## What Claude can do
Two read-only tools: `destination_list` (id, name, aliases, description, group names, mode, host) and `nexus_status`
(connected + code). Results are minimized and screened for secrets. No write tool is registered on /mcp.

## What would leave Nexus
Only what a granted tool returns, to the client's model provider (Anthropic) through the user's Claude session. Stays on the
server: the store, credentials (Clerk secret in the OS-protected secret store), dashboards, destination URLs beyond host,
conversations, audit data. Organization egress switches are separate and untouched by this work.

## Remaining risks
Plain-HTTP loopback address (fine locally, not for remote use: needs TLS first). Scopes announced include
`nexus:dashboards.write` although /mcp has no write tools. Membership removal is seen at the next lookup (no webhook).
The Claude Code profile in `.claude-profile` stores real account tokens in plain text if used (see REAL-CLIENT-TEST.md).
