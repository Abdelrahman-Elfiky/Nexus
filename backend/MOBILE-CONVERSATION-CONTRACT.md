# Nexus mobile conversation contract (backend side)

Status: **prepared and tested with synthetic data; no provider is configured and no mobile client is changed.**
The mobile app talks only to the Nexus backend over HTTPS. Claude Code, MCP clients and direct phone-to-provider calls are not part of the
product. Every tool runs on the server, in-process, through the internal bridge (`src/bridge.mjs`), which takes its tools and permissions
from the tool registry (`src/tool-registry.mjs`, the `chat` surface) and re-authorizes the person on every call. There is no second tool
authorization system. The routes below already exist (`src/app.mjs`, `chatRoutes`); nothing new was invented.

## Authentication (the one open gap)
Every request carries `Authorization: Bearer <session token>`. Today the verifier (`createSessionVerifier`) accepts a Clerk **browser
session** token whose `azp` equals the web origin. OAuth access tokens (MCP) are refused on these routes (403/insufficient). A mobile session
verifier does not exist yet; it is the first backend milestone and needs its own approval. The contract below does not change when it lands.
Missing, malformed or expired token: `401 {"error":"invalid_token"}` with a `WWW-Authenticate: Bearer` challenge. The app must refresh the
session token and retry once; a second 401 means sign in again.

## Routes
| Purpose | Request | Success | Notes |
|---|---|---|---|
| Create | `POST /api/conversations` body `{"title"?: string<=60}` (body optional) | `201` conversation view | max 50 conversations per person: `409 {"error":"limit"}` |
| List | `GET /api/conversations` | `200 {provider, conversations:[{id,title,createdAt,updatedAt,...}]}` | own conversations only |
| Retrieve | `GET /api/conversations/{id}` | `200` conversation view | snapshot with full message list |
| Delete | `DELETE /api/conversations/{id}` | `200 {"ok":true}` | cancels an active turn first |
| Send | `POST /api/conversations/{id}/messages` body `{"text": string 1..8000}` | see below | `Content-Type: application/json` required (else `415`) |
| Live stream | `GET /api/conversations/{id}/events` | `200 application/x-ndjson` | see events |
| Cancel | `POST /api/conversations/{id}/cancel` | `200 {"cancelled": true\|false}` | `false` = nothing was running |
| Approve/decline an action | `POST /api/conversations/{id}/approvals` `{"approvalId","decision":"approve"\|"decline"}` | `200 {"ok":true}` / `409 not_pending` | browser session from the web origin only; **not available to mobile until a mobile approval design is approved** |
| Bind a browser tab | `PUT /api/conversations/{id}/binding` | `200` view | web-only concept; mobile does not use it |

Conversation view: `{id,title,createdAt,updatedAt,messages[],binding,turn:{active:boolean},provider:{configured,name,test}}`.
Message: `{id, role: "user"|"assistant"|"tool"|"system", text, status, ...}`; `status` values: user `saved|not_processed`; assistant
`streaming|complete|interrupted|cancelled|error`; tool `running|ok|error|unconfirmed`; system `notice` (with a fixed `code`). Text limits: user
8000, assistant 32000 characters, 200 messages per conversation.

### Send responses
- `202 {"processed":"pending","conversation":view}` — a turn started; follow the stream.
- `201 {"processed":false,"code":"consent_required"|"secret_detected"|"ai_not_configured","message","conversation":view}` — the message is kept in
  Nexus, marked `not_processed`, and **nothing was sent to any provider and no tool ran**.
- `400 {"error":"empty"|...}` bad text · `404 not_found` (not yours / not in your organization) · `403 forbidden` (role, e.g. viewer) ·
  `409 busy` (a reply is still being produced) · `409 limit` · `429 rate_limited` (20 messages/minute) · `503 store_unavailable`.

## Stream events (newline-delimited JSON, one object per line)
Order is guaranteed: `snapshot` first; after that only upserts by message `id` (a repeated event never duplicates a message).
| `type` | Payload | Meaning |
|---|---|---|
| `snapshot` | `conversation` view | state at connect/reconnect; the client replaces its copy |
| `message` | `message` | upsert by `id` (user, tool row, assistant growing text) |
| `turn` | `active: boolean` | a reply started / ended |
| `binding` | `binding` | web only |
| `ping` | — | keep-alive |
| `closed` | `reason`: `renew` \| `not_authorized` \| `deleted` | stream ended; `renew` = reconnect with a fresh token, `not_authorized` = stop |
Typical order for a tool turn (captured from the test run):
`snapshot > turn:true > message:user:saved > message:tool:running > message:tool:ok > message:assistant:streaming (xN) > message:assistant:complete > turn:false`.
Tool activity is the tool row only: tool **name**, status and a short outcome. Tool arguments and result data are not stored in the
conversation or sent to the client. The stream lasts at most 55 s or until token expiry, then closes with `renew`; reconnecting returns a
fresh snapshot. At most 8 concurrent streams per person (`429 too_many_streams`).

## Lifecycle and failure behavior
- **Expired session mid-stream:** stream closes (`renew`); the running turn is *not* cancelled while the page returns within the grace
  period; after it, the turn is stopped and runs nothing further.
- **Consent missing/revoked:** the person grants or revokes sharing only from their own verified session (`/api/consent`); no tool or model
  output can. Revoking aborts the provider request, runs no further tool, and returns nothing more to the provider.
- **Membership removed:** checked before each turn, after every tool, and every 20 s on the stream; the turn is aborted, the provider
  request is cancelled, the stream closes `not_authorized`, and every route returns 401/403/404 afterwards.
- **Cancel:** aborts the provider request and any pending tool; a tool that may already have acted is shown `unconfirmed` and is never replayed.
- **Provider failure:** the client gets a short stored notice/status only; provider text, keys, stack traces and URLs never reach the client.
- **Tool results to the provider:** cut to the registry's declared fields (today `destination_list`: `id`, `name`; `nexus_status`: `connected`,
  `bound`, `code`; `destination_open`: `status`,`destinationId`,`frame`,`contentVerified`), screened for secrets, and only while consent holds.
- **Error codes** are short fixed strings matching `^[a-z_]{1,40}$`. Tested table: no token 401 `invalid_token`; expired 401 `invalid_token`;
  other tenant 404 `not_found` (for read, send, cancel and stream); empty text 400 `empty`; bad id 404; wrong method 405; viewer 403 `forbidden`.

## Engine architecture assessment
Already satisfied (proved by tests, not rewritten): provider adapter isolation (`src/providers/*`, selected by `factory.mjs`; the turn
engine `src/turn.mjs` only sees `provider.send(ctx)`), internal bridge execution, registry-derived tool list, consent gating before every
round, membership re-check, cancellation, minimized results, safe errors, tenant isolation. Missing for the mobile product (not built here):
a mobile session verifier; a mobile-safe approval flow for actions needing confirmation (navigation is a browser concept); push/background
delivery (the stream is foreground-only); the real provider is not configured and needs separate approval.

## Where each guarantee is tested
`test/mobile-conversation.test.mjs` (this contract), `test/chat-tools.test.mjs`, `test/chat-security.test.mjs`, `test/chat.test.mjs`,
`test/consent.test.mjs`, `test/anthropic-*.test.mjs`, `test/tool-registry.test.mjs`, `test/mcp-equivalence.test.mjs`.
