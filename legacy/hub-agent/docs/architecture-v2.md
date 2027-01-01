# Nexus: definitive product architecture and roadmap (version 2)

**Status: product architecture and decisions D1–D4 approved (2026-12-16); this security and connectivity revision awaits approval.
Nothing here is implemented unless §12 says it exists.**
On approval it replaces `PROJECT_PLAN.md` §2, §4, §6 and the product descriptions listed in §17.

## 1. The product

Nexus is a universal, MCP-powered dashboard platform. You connect sources; Claude, through MCP, discovers what they offer
and composes dashboards; the Nexus app displays and manages them, one or several at once, from anywhere. Values flow from
source to your screen without passing through Claude. No customer, project or site is built into the product.

| Term | Meaning |
|---|---|
| Source | A configured connection, served by a connector |
| Dataset | A typed, queryable table or event stream a source offers |
| Dashboard | A declarative document over datasets |
| Workspace | A saved arrangement of dashboards |
| Principal | A paired device or an MCP client, each with its own grants |

**Meaning of "any dashboard":** anything expressible over a supported access method (API, webhook, database, file,
documented local service, another MCP server). A web-only dashboard is opened in the external browser. Nothing is
scraped or bypassed. Extensibility is not the same as having integrations: the first release has very few.

## 2. Components and responsibilities

```
 Claude Desktop ─┐ stdio
                 ├──▶ nexus-mcp (proxy) ──loopback──▶ ┌──────────────── NEXUS CORE ────────────────┐
 Claude Code ────┘                                    │ MCP service   app service   policy/approval │
                                                      │ dashboard & workspace store   query engine  │◀─▶ connectors ◀─▶ sources
                                                      │ secrets   events   audit                    │
                                                      └───────────────┬─────────────────────────────┘
                                                                      │ outbound, end-to-end encrypted
                                                      ├── direct LAN connection ──────────────▶ Nexus app
                                                                      └──▶ Hub (relay only) ──▶ Nexus app
```

| Component | Owns | Must never |
|---|---|---|
| **Core** (user's Windows, macOS, Linux or cloud machine) | sources, credentials, definitions, layouts (authoritative), permissions, processing, events | require inbound internet access |
| **MCP server** (part of Core, reached by a thin proxy process) | translating MCP calls into Core operations | hold its own state, credentials or policy; offer file or shell access |
| **App** (Flutter) | rendering, interaction, device key, encrypted display cache | hold source files or source credentials |
| **Connectors** | talking to one kind of source | render, or talk to Claude or the app directly |
| **Hub** (self-hosted) | enrolment, device authentication, routing, short-lived ciphertext mailbox, push wake-up | read content, speak MCP, store dashboards |

The Hub stays a separate program used only for relaying. Local use connects the phone directly to the Core (§8).

**Persistence:** `node:sqlite` in the Core (already used by the Hub, no new dependency). PostgreSQL is not justified for a
single-owner service; the storage interface allows it later.

## 3. MCP design

**Server:** a real MCP server built on the official TypeScript SDK (`@modelcontextprotocol/server` 2.5.0 on the npm
registry today, about 7 MB unpacked, plus its `core` package and `zod`; total to be measured and approved before install).

**Transport:** stdio for Claude Desktop and Claude Code. `nexus-mcp` is spawned by each client and forwards to the one
running Core over loopback, so several clients see one consistent state. Streamable HTTP (loopback, later public with
OAuth 2.1) is designed for, not in release 1.

**Protocol revision:** the latest is 2026-07-28 (stateless, breaking). Which revision each Claude client speaks is not
verified; phase P3 checks it and relies on the SDK's negotiation. No state is kept in MCP sessions.

**Client facts (official docs, 2026-12-16):** Claude does not support resource subscriptions or sampling, so everything
works through tools; a server cannot wake Claude on Desktop. claude.ai connectors are called from Anthropic's cloud and
need a public HTTPS server, so they are out of release 1.

### Tools
| Tool | Effect | Needs |
|---|---|---|
| `source_list`, `source_describe` | names, datasets, field names and types, capabilities | metadata |
| `schema_get` | dashboard schema and widget catalogue | — |
| `dashboard_list`, `dashboard_get` | read definitions | read |
| `dashboard_create`, `dashboard_update` | validated definitions, with `baseRevision` | write |
| `dashboard_delete` | | approval |
| `workspace_list/get/create/update` | arrange panels, side by side, full screen preference | write |
| `dashboard_refresh` | ask the Core to refetch | refresh, rate limited |
| `status_get` | health and sanitised errors per source and dashboard | metadata |
| `action_list`, `action_request` | declared source operations | approval **on a paired device** |
| `source_propose` | pending connection you finish yourself; no credential fields exist | — |
| `data_query` | values or aggregates | explicit, time-limited grant (§10); otherwise `permission_required` |

Rules: strict input schemas (`additionalProperties:false`, length and count limits), `structuredContent` with output
schemas, stable error codes (`not_found`, `invalid`, `stale_revision`, `permission_required`, `approval_pending`,
`unavailable`), error text that never repeats source values, tool names and fields versioned additively.

```json
{ "name": "dashboard_create",
  "inputSchema": { "type": "object", "additionalProperties": false, "required": ["definition"],
    "properties": { "definition": { "$ref": "nexus://schema/nds-2" }, "dryRun": { "type": "boolean" } } } }
```
(Published schemas are inlined; clients need not resolve the reference.)

**Resources and templates (convenience only):** `nexus://schema/nds-2`, `nexus://sources/{sourceId}`,
`nexus://dashboards/{dashboardId}`, `nexus://workspaces/{workspaceId}`. **Notifications:** `list_changed` is emitted;
no feature depends on a client acting on it.

## 4. Universal connector design

```ts
interface Connector {
  manifest: { type: string; version: string; configSchema: JsonSchema; secretSlots: string[] };
  open(config, ctx: { secret(slot): Promise<string>; fetch: GuardedFetch; files: GuardedFiles }): Promise<Instance>;
}
interface Instance {
  describe(): Promise<Dataset[]>;                 // ids, fields, types, refresh hints
  query(q: Query, signal): Promise<Rows>;         // declarative, bounded, paged
  actions?(): ActionSpec[];  invoke?(id, params, idempotencyKey): Promise<Result>;
  subscribe?(dataset, emit): Unsubscribe;
  health(): Promise<Health>;  close(): Promise<void>;
}
```
**Lifecycle:** proposed → configured → tested → active ⇄ degraded → disabled → removed (removal deletes its secrets).
The Core, not the connector, does permission checks, redaction, limits, scheduling, retries with backoff and audit. A
connector reaches the network and files only through guarded helpers bound to its configured hosts and paths.

**Query engine:** select, filter, sort, group, aggregate, time range, limit, as structured data. No SQL or script text.
A dashboard may use datasets from several sources; each widget reads one dataset. Joining datasets across sources on a
declared key comes after release 1.

**Release 1:** `file` (JSON/CSV) and `http-json` connectors, built from today's `json-file` and `http-json`, plus a test
fake. **Later:** webhook, database (read-only account), MCP-client, product importers. Third-party connector code would run
with Core privileges, so release 1 loads built-ins only.

## 5. Dashboard schema (NDS 2) and renderer

```json
{ "nds": 2, "id": "d_signups", "revision": 3, "title": "Signups", "description": "Weekly",
  "data": { "byWeek": { "source": "src_a", "dataset": "signups", "select": ["week","count"],
                        "range": "$range", "limit": 200, "refresh": { "mode": "interval", "seconds": 300 } } },
  "controls": [ { "id": "range", "type": "dateRange", "default": "90d" } ],
  "widgets": [
    { "id": "total", "type": "metric", "data": "byWeek", "value": { "field": "count", "aggregate": "sum" } },
    { "id": "trend", "type": "chart", "chart": "line", "data": "byWeek", "x": "week", "y": ["count"],
      "onSelect": { "setControl": "range" } } ],
  "layout": { "wide": [["total","trend"]], "compact": [["total"],["trend"]] } }
```

* **Widgets:** metric, chart (line, bar, area, pie), table, list, status, progress, timeline, eventFeed, text, filter,
  dateRange, action. New types require an app release; unknown types render a labelled placeholder; an unknown schema
  major version renders "update the app".
* **Permissions:** a definition only *references* sources and actions. It never grants access; the Core checks the viewer's
  grants on every data request.
* **Safety:** one normative JSON Schema with shared TypeScript/Dart vectors, validated at Core and app. No HTML, script,
  CSS, expressions or remote images. Restricted Markdown. Links confirmed before opening. Limits on size, widgets, rows,
  points, nesting and refresh rate. Safe defaults: no refresh faster than 30 s, no actions unless declared.
* **Renderer:** a fixed Flutter widget registry keyed by `type`, adaptive to width, with loading, empty, stale, error and
  no-permission states for every widget.

**Existing versus generated:** *existing* dashboards are connected through a connector; Nexus exposes their data and,
where an API offers definitions, maps them approximately into NDS. *Generated* dashboards are composed by Claude or you.
Both end up as the same editable document.

## 6. Multiple dashboards simultaneously

A workspace is `{ panels: [{ panelId, dashboardId, grid: { compact, medium, wide }, controls }], revision }`, stored in the
Core and cached on devices. The same dashboard may appear twice with different controls.

* Wide screens: grid with drag, resize, full screen. Phones: stacked or paged panels, reorder, full screen.
* Any number of panels and workspaces (a configurable safety ceiling protects memory).
* One multiplexed subscription per visible panel; hidden panels pause; identical queries are fetched once by the Core.
* Errors are isolated per panel. Concurrent edits from phone and Claude are resolved by revision: stale writes are refused.

## 7. How the app talks to the Core

The app does **not** speak MCP. It uses the existing Nexus protocol (pairing, forward-secret sessions, sealed messages)
with new methods: `source.*`, `dashboard.*`, `workspace.*`, `data.subscribe|snapshot|patch`, `action.*`, `approval.*`,
`grant.*`, `event.list`. MCP and the app are two front doors to one registry, so a dashboard Claude creates appears on the
phone immediately. **Dashboard data is sent on live sessions only and is never written to the Hub mailbox.**

Source management in the app: list, test, disable, remove, grant and finish settings that are not secret. **Credentials are
entered only on the Core machine** (CLI, or a loopback-only setup page), because they must never reach the phone
(decision D2).

## 8. Local connectivity (D4)

| | Private Hub beside the Core | **Direct phone-to-Core (chosen)** |
|---|---|---|
| Moving parts | second Hub process, database, grants, mailbox | one listener inside the Core |
| Certificates | self-signed certificate, pinning; Node cannot create one without OpenSSL or a new dependency | none |
| Authentication and encryption | existing end-to-end protocol, plus TLS | existing end-to-end protocol |
| Code reuse | all of the Hub | protocol only; a small new listener to build and attack-test |
| Revocation | Core and Hub grants | Core only |

```
Phone ──WebSocket on the LAN, carrying the existing signed handshake and encrypted frames──▶ Core
```
* **Authentication and encryption** come from the Nexus protocol itself: keys pinned at pairing, mutual signed handshake,
  forward-secret frames, replay counters. TLS is not added. A LAN observer can see device ids, sizes and timing, never
  content; if that matters, pinned TLS can be added under the same interface later.
* The listener is off until enabled, accepts private-network addresses only, caps frame size and connection rate, and
  drops anything that is not from a paired device (or a pairing request while a code you opened is valid). It has no
  mailbox and does not forward between devices.
* **Pairing** works with no internet: the code carries the Core's LAN addresses, a single-use secret and its keys; you
  compare six digits. Revocation at the Core closes the connection at once.
* No internet, public server or domain is needed. Windows needs one inbound firewall rule for the *Private* network
  profile (admin, asked in P5). Claude itself still needs internet; dashboards over local sources keep working without it.
* If the Core's address changes, the app tries the last known addresses, then asks you to rescan. A router address
  reservation avoids this. Client-isolating Wi-Fi blocks direct connections. Android behaviour for non-TLS sockets from
  Dart is checked in P5.

**One transport interface.** `Transport { connect, send(envelope), onEnvelope, close, state }` with `DirectTransport` and
`RelayTransport`. Pairing, sessions, app methods, dashboards and MCP sit above it and do not know which is in use.

## 9. Remote connectivity (deployment deferred, D1)

```
Phone ──wss──▶ Hub on an internet-reachable server you control ◀──wss (outbound)── Core
         └────────────── end-to-end encrypted through the Hub ──────────────┘
```
No port forwarding and no public Core. Development and testing use a Hub process on this computer. **Use across
different networks does not exist until such a Hub is deployed**; we reassess at P8. It would need a small server, a
domain, a TLS certificate, persistent disk, a service manager, updates and backups, and closed enrolment (§10c). Push
also needs Firebase and, for iOS, Apple accounts. A device pairing is valid on both transports; the app tries direct
first, then the relay.

### Offline behaviour
| Message | When the other side is away | Expiry / acknowledgement |
|---|---|---|
| Data, refresh, queries | not queued | live; cached values are shown as stale with their time |
| Commands of any kind (actions, approvals, deletes, grants, edits) | **never queued in a Hub mailbox** | live session only, rules in §10a |
| Unsaved layout edits | kept in the app; re-submitted as a **new** command after you reconnect | `baseRevision`; you confirm if older than 24 h |
| Notifications (Core → app) | Hub mailbox, ciphertext | up to 7 days; acknowledged after decryption and replay check |
| Revocation | applied at the Core at once; Hub told on reconnect | revoked keys are refused even if the Hub still routes them |

If the Core is off or offline, its dashboards cannot refresh or be controlled, and the app says since when.

## 10. Privacy and security boundaries

| Party | Sees in plaintext | Sees only ciphertext / metadata |
|---|---|---|
| Source system | its own data and the Core's requests | — |
| **Core** (and anything running as its OS user) | everything: credentials, data, definitions | — |
| **App** | definitions, rendered values, event text; never source credentials or files | — |
| **Hub** (either instance) | device ids, keys, grants, IPs, timing, padded sizes, push tokens | all content |
| LAN and internet observers | addresses, timing, volume | all content (TLS plus E2E) |
| Push providers | a fixed content-free wake-up | — |
| **Claude client and Anthropic** | Anything sent to or returned by MCP that enters Claude's context: names, field names and types, definitions, error text, and **actual values whenever a tool returns them** | only what travels Core↔app and never enters an MCP call |

* Nothing returned to Claude is hidden from Anthropic. The protection is that by default no tool returns values, and that
  dashboard values travel Core → app over the encrypted channel, not through Claude, and never in plaintext through the Hub.
  A value you type or paste into a chat, a text widget Claude can read, or a file Claude reads with its own tools is outside that protection.
* **AI access per source:** `hidden`, `schema` (**default**), `aggregates` (minimum group size), `rows`. Raising it happens
  only in the app or CLI, expires, is shown, and is audited. No MCP tool can grant it.
* Names can be sensitive too (field names, dashboard titles). You can hide a source, a dataset or a field.
* Aggregates and filters can reveal individual values; that is why they need a grant.
* **Credentials:** Core secret store only (DPAPI on Windows; Keychain planned, not built, on macOS; Linux currently a
  `0600` file, with systemd credentials or a keyring planned). Never in MCP, Hub, app, definitions, logs or notifications.
* **Sensitive actions** need approval signed by a paired device, not the Claude client's own prompt.
* **Untrusted source content** may contain instructions aimed at Claude. New hosts, credentials, wider access and actions
  are impossible without you, whatever the model is told.
* Claude Code can read files on your computer through its own tools. Nexus cannot control that.

## 10a. Command expiry and replay protection

The Core decides; app-side checks are only a courtesy.

1. Every request carries, inside the authenticated encryption: `cmdId` (random 128 bits), `iat`, `exp`.
2. The Core rejects a request if a field is missing, `exp` has passed **by the Core's clock**, `iat` is more than 30 s in
   the future, or `exp − iat` exceeds the class limit: **60 s** for anything that changes state, 120 s for reads. The app
   takes the Core's time from the session handshake, so a wrong phone clock does not extend a lifetime.
3. **No request is accepted from the mailbox** (sealed message). Only pairing requests arrive that way, bounded by the code's expiry.
4. Expiry is checked again immediately before execution, after any waiting for locks or queues.
5. Executed `cmdId`s are stored until `exp` plus skew, across restarts: a duplicate returns the recorded result and does not run again.
6. **Sensitive actions** (changing an external system, deleting, widening access, enrolling a device) also need an explicit
   approval bound to `cmdId` and exact parameters, valid 120 s, single use. Approval of an expired command does nothing.
7. Expired commands are answered `expired`, audited, and never retried automatically; you issue them again.
8. The frozen task module's queued tasks do not resume automatically after a restart.

The Hub also purges expired mailbox items, as hygiene only.

**Tests:** injected clock; offline 2 min, 1 h and 8 days then reconnect; a client that lies about `exp`; missing fields;
duplicate id before and after restart; approval after expiry. In all of them the side effect must not occur.
Existing tests that expect a queued request to run after reconnection encode the forbidden behaviour and will be changed,
with that reason recorded.

## 10b. Local authorization and the Windows boundary

Three separate questions:

| | Mechanism |
|---|---|
| **Authentication** (who) | paired device key; per-client MCP token; **admin passphrase** typed at the Core (only a salted `scrypt` verifier is stored) |
| **Authorization** (what) | grants per principal, held by the Core. An MCP token can never reach admin, secret, grant, pairing or approval operations; those do not exist on its interface |
| **Approval** (this time) | signed by a paired device, or the admin passphrase on the Core. Never through MCP and never by a stored token |

* Today's control token, which can pair and approve by being read from a file, is removed. Read-only CLI commands may use
  a token; every change asks for the passphrase. Failed attempts are throttled.
* The home directory gets an explicit ACL (your account and SYSTEM). Secrets stay in DPAPI. Loopback API keeps the
  Host and Origin checks.

**Threat model for release 1 (Core running as your Windows user)**

| Attacker | Protected? |
|---|---|
| Web page in your browser | Yes (no token, Origin refused) |
| Another standard Windows user | Yes (ACL, DPAPI) |
| MCP client using only MCP | Yes: limited to its grants; cannot approve or grant |
| Program as your user that only reads files or calls the local API | Partly: it can act **as an MCP client** and use whatever that client was granted, including a values grant; it cannot approve or pair without the passphrase |
| **Program as your user that is actively malicious** (including an AI client with a shell that goes beyond MCP) | **No.** It can decrypt DPAPI secrets, edit Nexus files or the verifier, read memory, log the passphrase or drive the screen |
| Administrator or SYSTEM | No |

So with Claude Code on the same account, "Claude receives no values" is a property of the MCP path, not of the machine;
its own permission prompts are what stand between its shell and your files. Real isolation needs the Core under a
**separate Windows account** (one admin step, and source files must be shared with it). It is offered as a hardened mode
in P10, not release 1. Phone approval is no defence against malware that can rewrite the Core's state.

**Tests:** MCP token refused on every admin route; no tool can raise a grant; approval without a device signature or
passphrase refused; forged device approval refused; passphrase throttling; ACL inspected after setup. A second-user test
needs an administrator-created account and is manual.

## 10c. Hub enrolment (required before any public deployment)

Today any key can authenticate and grant routes among its own keys, which makes a public Hub an open relay.

1. **Closed by default, everywhere.** An unregistered key is refused.
2. The Hub operator creates a single-use, short-lived **enrolment code** on the Hub host. A Core redeems it, creating an
   **account** with that Core as owner.
3. **Devices** are registered by their Core only. During pairing, an unknown phone presenting a valid unexpired pairing
   ticket gets a provisional connection that can do one thing: send that pairing request and receive that Core's answer.
   It expires with the code. When you accept, the Core signs the registration.
4. **Routing** needs both ends registered in the same account **and** mutual grants. A phone used with two Cores is
   registered in each account separately; accounts never route to each other.
5. **Revocation:** the Core deregisters the device (connection closed, grants and mailbox deleted). The operator can
   revoke an account.
6. Existing Ed25519 challenge and replay nonces stay; rate limits and quotas per connection, IP, account, and on failed
   authentication and enrolment.

**Tests:** unknown key refused; no implicit registration by any message; provisional connection cannot send, grant or
read anything else; reused or expired code refused; cross-account send, presence and mailbox access refused; revoked
device refused after restart; throttling.

## 11. Security gaps and technical risks

Found by reading the code on 2026-12-16; none is fixed yet.

| # | Gap | Consequence | Fix, phase |
|---|---|---|---|
| G1 | Sealed requests run when the agent returns, up to 7 days old (`link.ts` `onSealed`); queued tasks also resume | **stale commands run** | §10a, P1S |
| G2 | The local control token pairs and approves, and is readable by any program of the same user | silent self-approval | §10b, P1S. Same-user malware remains |
| G3 | Replies fall back to the Hub mailbox if a session drops | dashboard values stored (encrypted) at the Hub | data replies are live-only, P5 |
| G4 | The Hub accepts any key | open relay if exposed | §10c, P1S |
| G5 | No direct LAN listener; pairing accepts only `wss` or loopback | no local mode today | §8, P5 |
| G6 | The agent has one hard-wired Hub connection | no transport choice | §8, P5 |
| G7 | Redaction (including high-entropy strings) would alter legitimate values | wrong numbers or ids on dashboards | per-field policy; keep redaction for logs, errors and MCP, P2 |
| G8 | Guarded fetch has no private-address or DNS-rebinding policy | server-side request forgery if a source address is hostile | P2 |
| G9 | No Keychain; Linux/macOS keys are files | weaker at-rest protection | P10 |
| G10 | Flutter app and Dart Hub client do not exist | largest remaining work | P6 |

Risks: MCP revision support in Claude clients; SDK 2.x maturity; pure-Dart crypto performance for frequent updates on
phones (measure in P6); direct listener is new attack surface; `node:sqlite` is still experimental in Node 22; Android background limits.

### Risks that remain after all planned work
1. Malicious software running as your Windows user, or as administrator (§10b).
2. Claude clients with their own file or shell access can read data outside Nexus.
3. Anything an MCP tool returns reaches Anthropic; names and definitions can themselves be sensitive.
4. A values grant to one MCP client is usable by any program that steals that client's token.
5. Source content can attempt prompt injection; only the sensitive steps are blocked structurally.
6. LAN and Hub observers see metadata; a Hub or network can delay or drop messages.
7. An unlocked, stolen phone acts with its grants until revoked.
8. macOS and Linux key storage weaker than Windows until P10; audit rollback to an older log and anchor is not detected.
9. No third-party security review; pure-Dart cryptography is not audited for constant-time behaviour.

## 12. Existing code

**Verified today:** `tools/test-all.ps1` exit 0: protocol 52, Hub 39, agent 150, Dart 24, analyzer clean. Claude SDK is
mocked and not installed. Queued-prompt encryption and audit truncation detection exist with tests (on macOS/Linux the key
is only a `0600` file; rollback of log plus anchor is not detected). The Keychain work is a written plan only. There is no
`apps/` directory, no MCP code, no commit and no remote. The protocol has no dashboard methods yet.

| Existing | Decision |
|---|---|
| `protocol-ts`, `nexus_protocol`, test vectors | **Reuse**, extend (methods, NDS 2, command envelope, direct transport) |
| `services/hub` | **Reuse**, add enrolment restriction |
| Agent: identity, link, pairing, sessions, replay, RPC router, roles, approvals, secrets, at-rest, audit, state, local API, logging, CLI | **Reuse as Core services**, generalise principals and rename; fix G1–G3, G6 |
| `connectors/` registry, transform, `json-file`, `http-json` | **Modify** into the connector framework |
| Path guard, redaction | **Reuse** for file connector, logs and MCP |
| NDS 1 types, `claude-overview` and `agent-status` dashboards | **Replace** with NDS 2 (`agent-status` becomes `status_get` and events) |
| Task manager, SDK and mock runners, profiles, Claude Code hooks and relay | **Freeze** as module `claude-activity`, disabled by default, no MCP tools, no permissions shared with dashboards |
| Declared-command execution | **Freeze**, disabled by default; propose removal after release 1 |
| Deployment files (Docker, systemd, launchd, Task Scheduler) | **Modify** later; untested |

Phase 4 items built before this correction (tool-permission hook, usage totals, permission list) belong to the frozen
module. All existing tests keep passing; frozen code keeps its tests. Nothing is removed in release 1.

## 13. Roadmap

**Release 1 (required): P1, P1S, P2–P8. Later: P9–P12. Optional: P13.** Every phase ends with all existing tests green, new tests,
documentation, and your review. Installs and config changes are asked first.

### P1 Contracts — release 1
* **Objective / components:** freeze the interfaces; protocol packages, docs.
* **Deliverables:** NDS 2 and workspace JSON Schema, query model, app method catalogue, connector interface, MCP tool schemas.
* **Depends on:** this approval. **Security:** hostile input rules, limits.
* **Automated:** ≥60 shared valid/hostile vectors accepted or rejected identically in TS and Dart; 10,000 fuzz inputs.
* **Manual:** you review example documents. **Accept:** both validators agree on all vectors.
* **Limits:** no runtime behaviour.

### P1S Security fixes to existing code — release 1, before any new feature
* **Objective / components:** close G1, G2, G4 in agent, Hub and protocol.
* **Deliverables:** §10a command envelope and checks, §10b passphrase and token split, §10c enrolment.
* **Depends on:** P1. **Security:** this is the phase.
* **Automated:** the test lists in §10a–10c; all existing tests (stale-execution expectations changed, with reason).
* **Manual:** a paired script offline over a long gap with an injected clock; an unknown key against a running Hub.
* **Accept:** no expired command runs, no unknown key is served, no stored token can approve or pair.
* **Limits:** same-user malware (§10b).

### P2 Core and connector framework — release 1
* **Objective / components:** agent becomes Core; store, query engine, `file` and `http-json` connectors.
* **Deliverables:** source lifecycle, CLI to add sources and enter secrets, grants, frozen module switched off.
* **Depends on:** P1. **Security:** G7, G8.
* **Automated:** connector contract suite; query correctness; SSRF, redirect and traversal tests; the P1S tests still pass.
* **Manual:** add a file and a local fake API from the CLI. **Accept:** new connector type added without touching renderer contract or MCP code (demonstrated by a test connector).
* **Limits:** built-in connectors only.

### P3 Genuine MCP server — release 1
* **Objective / components:** `nexus-mcp` stdio proxy, MCP service, principal per client.
* **Deliverables:** tools, resources, templates of §3. **Depends on:** P2; approval to install the SDK.
* **Security:** §10b token scope, AI access levels, sanitised errors.
* **Automated:** official SDK client end to end; MCP Inspector-style conformance where available; 3 concurrent clients; at `schema` level a canary value never appears in any MCP message.
* **Manual:** inspect one captured session. **Accept:** all tools pass, stale write refused, revoked client refused. No API key involved.
* **Limits:** stdio only.

### P4 Claude Desktop and Claude Code — release 1
* **Objective / deliverables:** setup command, documented configuration, verified transcripts.
* **Depends on:** P3; your approval to edit each client's MCP configuration; your Claude app and subscription.
* **Security:** show what the client will be able to see before enabling.
* **Automated:** configuration generator tests. **Manual:** in each client, discover a source, create, modify and arrange dashboards.
* **Accept:** both clients do so on this machine, protocol revision recorded. **Limits:** model behaviour varies; only Windows.

### P5 Connectivity — release 1
* **Objective / components:** direct and relayed paths behind one transport interface; protocol, Core.
* **Deliverables:** app methods, live data stream, direct LAN listener, `DirectTransport` and `RelayTransport`, two connections from the Core.
* **Depends on:** P1S, P2; approval for a firewall rule. **Security:** G3, G5, G6.
* **Automated:** relay attack suite re-run against both transports; listener fuzzing, unknown-peer, size and rate tests; Hub traffic and database hold no canary values; expiry, replay, revocation.
* **Manual:** scripted client from a second device on the LAN with the router's internet disconnected. **Accept:** works there, and through a local Hub.
* **Limits:** real cross-network use is not tested (D1).

### P6 Android app and renderer, one dashboard — release 1
* **Objective / components:** `apps/nexus_app`, Dart Hub client.
* **Deliverables:** pairing (QR), discovery, management, renderer for all widgets, full screen, states, cache, approvals.
* **Depends on:** P1, P5; an Android phone or emulator. **Security:** keys in Keystore, encrypted cache, no backup, links confirmed.
* **Automated:** Dart/TS interop against a real Hub; golden tests per widget at phone and wide widths; hostile documents.
* **Manual:** pair your phone on Wi-Fi. **Accept:** a dashboard Claude creates appears within 5 s with correct values; update latency and battery impact reported.
* **Limits:** Android only.

### P7 Workspaces — release 1
* **Objective / deliverables:** multi-panel grid, drag, resize, reorder, full screen, several saved workspaces, switching, MCP arrangement.
* **Depends on:** P6. **Security:** per-panel permission checks.
* **Automated:** layout and persistence tests, conflict handling, one failing source isolated. **Manual:** three different dashboards side by side; rearrange from Claude and by hand.
* **Accept:** 12 panels work, survive restart, frame times measured. **Limits:** phone layout is stacked or paged.

### P8 Events, notification basics, release check — release 1
* **Objective / deliverables:** event history; rules for refresh failure, new event, threshold, connector error, security event; in-app and local notifications while connected; "Core unreachable" state; self-hosting guide; **reassess D1**.
* **Depends on:** P7. **Security:** notification text built on the phone, generic on the lock screen by default.
* **Automated:** rule and de-duplication tests; no sensitive strings in wake-up payloads.
* **Manual:** phone on the same Wi-Fi without internet; Core powered off.
* **Accept:** the criteria in §14. **Limits:** no background push; cross-network use only if a Hub is approved.

### Later releases
| Phase | Scope, dependencies | Key tests and acceptance | Security / limits |
|---|---|---|---|
| **P9 Push and widgets** | FCM, APNs, Android AppWidget, iOS WidgetKit; your Firebase and Apple accounts | content-free payload tests; real-device delivery | widgets show only summaries you select; OS limits refresh; iOS needs a Mac |
| **P10 macOS and Linux/cloud Core** | Keychain, Linux secret storage, packaging, hardened separate-account mode on Windows | full suite on real macOS and Linux; CI (needs repository) | nothing called supported until run there |
| **P11 Windows, macOS, iOS apps** | Flutter desktop and iOS; VS Build Tools, Mac, Apple account | golden and integration tests per platform | drag and resize polish on desktop |
| **P12 More connectors and Hub operations** | webhook, database, MCP-client, joins; hardened deployment, backups | contract suite; load and abuse tests | webhooks need a public receiver |
| **P13 Optional** | claude.ai/mobile via public MCP with OAuth 2.1; MCP Apps view in Claude | authorization conformance | public exposure of the Core side; Hub must not terminate MCP |

Widget and notification data contracts are designed in P1 and P8 so P9 needs no schema change.

## 14. First release acceptance criteria

1. On Windows, Core and a real MCP server run; Claude Desktop and Claude Code each discover sources and create, edit and arrange dashboards.
2. Two generic connectors work; a third test connector needed no renderer or MCP change.
3. A versioned schema validates identically in TypeScript and Dart; hostile documents are rejected.
4. The Android app shows one dashboard and at least three different ones together; rearrange, resize where the screen allows, full screen, save, restore, switch.
5. Canary test: with default permissions no source value or credential appears in any MCP message, Hub database or traffic, log or notification.
6. The phone pairs and works on the same network with no internet and no public server; revocation takes effect immediately.
7. The same app and Core work through a Hub process run locally (relay path), with enrolment closed. **Use across different networks is not claimed** unless D1 is reopened and tested.
8. Expired, replayed, duplicate and revoked commands never execute, including after a long offline period.
9. No stored token can approve, grant or pair; MCP cannot widen its own permissions.
10. Credentials are entered only on the Core computer; the app never receives one.
11. The old task module is disabled by default and adds no permission to MCP or dashboards.
12. Events and notifications work while the app is connected.
13. A fresh setup follows the documentation; every untested platform is labelled.

## 15. Decisions (approved 2026-12-16)

| | Decision |
|---|---|
| **D1** | No server or domain purchase, no public deployment. Develop and test locally; reassess at P8 |
| **D2** | Passwords, API keys and credentials are entered and managed on the Core computer only. The app manages connection metadata and permissions and never receives a secret |
| **D3** | Task-control code is kept as a frozen, optional module, disabled by default, adding nothing to MCP or dashboard permissions |
| **D4** | Secure local connectivity is in release 1 and works without internet |

Asked at the time: installing the MCP SDK, editing Claude client configuration, the firewall rule, an Android phone for
testing. New in this revision, for your approval: the direct connection without TLS (§8), the admin passphrase (§10b),
and separate-account hardening deferred to P10 (§10b).

## 16. Settled by your direction
Flutter and TypeScript stay; default AI access is `schema`; web-only dashboards open in the browser; first clients are
Claude Desktop and Claude Code; no claude.ai conversation access or undocumented method is used.

## 17. Documentation changes proposed on approval (not yet applied)

| File | Change |
|---|---|
| `README.md` | Opening text becomes §1; status: "architecture v2 approved; dashboards, MCP server and app not yet built" |
| `PROJECT_PLAN.md` | Product definition, §2, §4, §6 replaced by this document; old phases kept as history; D2 (API keys, hooks) marked as applying only to the frozen module |
| `docs/security.md` | New boundaries of §10, gaps of §11 |
| `docs/protocol.md`, `docs/hub-protocol.md` | Dashboard methods, command expiry, direct transport, enrolment |
| `docs/notifications.md` | Events become dashboard and connector events, not agent tasks |
| `docs/agent.md`, `docs/claude-integration.md` | Retitled as the frozen module; Claude connects through MCP |
| `docs/macos-keychain.md` | Unchanged |

Exact draft text for the main files: [`proposed-doc-updates.md`](proposed-doc-updates.md).
