# MCP foundation for the Nexus mobile product

MCP is a **backend** capability. The Flutter app never speaks MCP, never talks to Claude Code and holds no MCP credential.

## 1. Request lifecycle (`POST/GET/DELETE /mcp`, Streamable HTTP, official `@modelcontextprotocol/server`)
1. Host and Origin checks (browsers are refused on /mcp).
2. OAuth access token verified: signature, issuer, audience = the /mcp address, expiry, read scope. Failure: 401 + RFC 9728 challenge
   (scopes announced: read + `user:org:read`; no write scope, because /mcp has no write tool).
3. Membership lookup (Clerk) through the bounded lookup: time limit, cancelled when the client leaves, per-person and global caps,
   fail closed (membership-wait.mjs). Role and ownership then come from the local store.
4. First sight of a person seeds their sample dashboard under the store lock; the membership question is asked BEFORE the lock
   (`createVerifiedCommit`), then local state is re-read inside it.
5. The body is read; authorization is made again after it (membership, disconnect, expiry).
6. Protocol: `initialize` / `tools/list` are served by the SDK; `tools/call` for a tool the consent guard does not offer finds no tool.
7. Before each tool runs: consent grant checked (bound to client and membership ID, tier, expiry, switches), tool authorization
   (scope, role, resource ownership), then the tool; the result is minimized to an allowlist, screened for secrets, and the grant is
   checked again before it is returned. Any change during the call (revocation, removal, disconnect) turns the answer into `consent_required`.
8. Client disconnect cancels the pending lookup and the request; a timeout ends the wait with a refusal and releases nothing.

## 2. The authoritative tool registry (`src/tool-registry.mjs`)
One declaration per tool: name, description, access (read / navigate / write), resource arguments, surfaces (`mcp`, `chat`), egress
classification (tier, kind, offered, confirmation) and the allowed result fields. Nothing else defines these.
- **Loading:** the module validates itself when imported (duplicate or malformed names, missing description, unsupported access or
  surface, unknown resource argument, bad classification, a write tool on any surface, an external tool that is not read-only T1 with
  a result allowlist, bad allowlists). Any problem throws, so the server does not start (fail closed).
- **Registration:** `buildServer` (tools.mjs) registers a tool only through one helper that reads the registry: no declaration, a
  duplicate, resource arguments that differ from the declaration, or a declaration without an implementation all throw.
  Implementations (handlers, input schemas) stay in tools.mjs, looked up by name.
- **Derived, value-identical to the previous code** (proved against `test/fixtures/tool-golden.json`): `NEEDS` (authz.mjs) from
  access -> scope; the internal bridge's `CHAT_TOOLS` (read tools then navigation tools on the `chat` surface); tool descriptions;
  the result filter (`minimizeResult`, content.mjs) from each tool's declared fields and types. Role rules are unchanged: navigate and write
  need the write scope AND the editor role (authz.mjs `allowed`). An undeclared tool is not in `NEEDS`: denied.
- **One exception, by an earlier security decision:** the egress classification table (`egress-policy.mjs`) must stay import-free and
  referenced only by named modules (guarded by `egress-policy.test.mjs`), so it cannot import the registry. It remains a mirror that
  `consent.mjs` verifies against the registry when it loads (`verifyClassification`): any difference stops startup. Making it derived would
  need a deliberate change to that guard.
- **Exposure:** `/mcp` offers a tool only if the consent guard says so (offered, unconfirmed) and the registry validation guarantees
  those are read-only T1 tools with allowlists (today `destination_list`: id, name; `nexus_status`: connected, bound, code). The internal
  bridge runs the `chat` surface only; the backend calls it in-process, re-authorizing at every call, with no MCP transport and no Claude Code.
- **Result minimization:** every external result passes `minimizeResult` (fields and types from the registry), the secret screen, and
  a second grant check; errors become short fixed codes. A tool with no `result` declaration can return nothing externally.
- **Adding a tool safely:** (1) add one registry entry (start with `surfaces: []`); (2) implement it with `tool("name", shape, run)` in
  tools.mjs; (3) keep ids as declared resource arguments so ownership is checked; (4) only then add a surface, with a result allowlist,
  and update the golden fixture knowingly; (5) run the suite. A write tool may never be put on a surface without a new, separately approved design.
- Consent is granted/revoked only by the person from a verified session (`/api/consent`); no tool or model output reaches it.

## 3. Mobile-to-backend contract
Phone -> Nexus backend (HTTPS in deployment) -> Clerk / providers. The phone holds a Clerk session token (secure storage) and the public
publishable key only. Endpoints the app uses: `/api/*` reads, `/api/consent` (+`/revoke`), `/api/conversations` (+ `messages`, `cancel`,
`events` stream, `binding`, `approvals`), `/api/destinations/<id>/view`. Every call is re-authorized server-side.
**Not yet built:** the session verifier accepts only the web origin as authorized party; a mobile verifier (pinned mobile client id,
same issuer/expiry/session checks) is the next backend milestone and needs its own approval.

## 4. Remaining risks and untested
Plain HTTP on loopback only (TLS needed before real use); no membership webhook (a removal is seen at the next lookup; /api writes still
ask Clerk while holding the store lock, bounded to ~3.5 s - see the M7 conflict report); real Clerk, real Claude clients and real providers untested;
the `isolation-lifecycle` concurrent-burst test is intermittently flaky (ECONNRESET, cause unknown); `requestMembershipTimeoutMs` is not read from config.json.
