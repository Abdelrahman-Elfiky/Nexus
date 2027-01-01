# Phase B planning: data privacy and egress (revision 2)

Status: **planning only.** Nothing in this document is implemented, approved or started. Phase B implementation has not begun, real provider activation is not approved, the Anthropic provider is not wired, and no key, request or network access was involved in producing or revising this plan. The current budget implementation is **not production-ready** (see `PHASE-A-CLOSURE.md`).

Conventions:
- **[VERIFIED]** I read the code at the file and line given and it behaves as stated. Lines are as of the inspection.
- **[PROPOSED]** future behavior that does not exist yet.
- **[UNVERIFIED]** a fact about a third party (provider retention, training use, privacy terms, data location, model behavior) that has not been checked. Nothing in this plan states such a fact as true.

This revision turns the owner's MVP decisions into a proposed policy. It separates four things that earlier text mixed together: **MVP decisions proposed** (section 1), **decisions still requiring explicit approval** (section 2), **technical blockers** (section 3), and **requirements that must pass security testing before the first real provider request** (section 14).

---

## 0. What changed in this revision

- Added the MVP policy (section 1), the approval list (section 2) and the blocker list (section 3) at the front.
- T1 narrowed from "navigation, status and static schema" to **status and navigation of registered destinations only**. `destination_list` is reduced to the minimum identity needed to resolve a request: **id and name** (sections 6, 8).
- Added the **explicit user confirmation** requirement for AI-issued destination opening, which current code does not provide (section 7).
- Added **MCP and every other path** that can send Nexus data to an external AI client (section 9). The previous version excluded MCP from scope.
- Made the **organization-admin authorization problem** an explicit implementation blocker (sections 3, 5).
- T2-T4 remain disabled and need separate review; document-write tools remain disabled.
- Clerk settings, roles and the default role are untouched.

---

## 1. MVP decisions proposed

These follow the owner's stated decisions. They are **proposed policy for the MVP**, not implemented and not approved for implementation.

| # | Proposed MVP policy |
|---|---|
| M1 | External provider data transmission is **OFF by default**, at every layer. |
| M2 | Capability is restricted to **T1: status and navigation to registered destinations**. Nothing else is offered to an external model. |
| M3 | Only the **minimum destination identity needed to resolve a navigation request** is sent: the destination **id and name**. Never descriptions, URLs, host, aliases (pending decision D3), groups, mode or other metadata. |
| M4 | **Explicit user confirmation** is required before any destination is opened by an AI-issued action. The model cannot confirm, skip or pre-approve. |
| M5 | Dashboard definitions, workspace contents, source schemas, query results, business values and actual dashboard data are **not available to the external model**. |
| M6 | **All document-write tools remain disabled.** |
| M7 | Credentials, API keys, session tokens, cookies and encryption secrets are **never transmitted**, enforced by construction and by an outbound block. |
| M8 | **Personal and sensitive data are blocked by default.** Nexus cannot detect personal data reliably, so the default is "not shared" until a human allows an item. |
| M9 | Consent is **explicit, revocable, and bound to** the verified user, organization, provider, capability tier and policy version. |
| M10 | **Global and organization kill switches fail closed.** |
| M11 | **Equivalent egress protections apply to every Nexus path** that sends Nexus data to an external AI provider, including the MCP integration where applicable (section 9). |
| M11a | **MCP document-write tools disabled (D8).** The four write tools are unavailable to MCP clients as well as chat until a separate per-action approval design is implemented and tested. Implementations and schemas stay. **Proposed; not implemented.** |
| M11b | **Every MCP client is a potential external recipient (D9).** Default OFF; no implicit consent from OAuth, login or prior connection; consent bound to user, organization, client/capability policy and policy version; checks on every request and result. **Proposed; not implemented.** |

Consequences of the MVP, stated plainly: organization-level enablement is **operator-only** (D1/D2, decided in B-5.3; section 5.3). No organization is enabled, no consent exists, and with every layer defaulting to off, the effective state is that nothing is transmitted to anyone.

---

## 2. Decisions still requiring explicit user approval

Nothing below is decided. Each item says what is open; where I have a recommendation it is labelled as such.

| ID | Open decision | Notes |
|---|---|---|
| D1 | Who has organization-level authority | **DECIDED (owner, B-5.3; design only):** **operator-only** for the MVP. Only the trusted Nexus operator may enable or disable external AI for an organization. No new Clerk role, no Clerk change. `editor`, `viewer` and ordinary membership are **not** organization-level authorization. Identifying an in-app organization administrator is deferred beyond the MVP. **Not implemented.** |
| D2 | How the operator enables an organization | **DECIDED in principle (B-5.3):** by a deliberate operator act outside the application. No user, MCP client, model or browser route may change the switch. The mechanism (a protected server-side file written by a local command is the proposal, section 5.5) is **not implemented**. |
| D3 | Whether **destination aliases** are part of the minimum identity | Aliases help resolve "open payroll" but are free text. MVP default proposed: **not sent**; names only. |
| D4 | The **default for existing destinations**: excluded from the model until the user allows each one (recommended, because personal data is blocked by default), or included after the user opts in with an exclude toggle | Affects usability and the personal-data default. |
| D5 | Whether `workspace_home` and `navigate_back` are offered in the MVP | Proposed: **not offered**; they are not needed to open a destination. If offered they must also require confirmation. |
| D6 | Whether the static `schema_get` is offered | Proposed: **not offered** in the MVP (it is not status or navigation). |
| D7 | **Confirmation design details**: how long a pending approval stays valid, and whether a user can pre-approve "for this conversation" (recommended: no, one approval per action) | Section 7. |
| D8 | **DECIDED (delegated to the safest recommendation; planning only):** all four document-write tools (`create_dashboard`, `update_dashboard`, `workspace_create`, `workspace_update`) must be disabled for MCP clients as well as Nexus chat | They stay unavailable until a separate, explicit, per-action approval design is implemented and security-tested. Implementations and schemas are **not deleted**. **Not implemented:** the current MCP runtime still exposes them (TB6, TB14). Disabling them is a runtime change that needs your explicit approval after the migration plan (section 9.1). |
| D9 | **DECIDED (delegated; planning only):** every MCP client is a potential external data recipient; MCP follows the same default-OFF egress policy as chat; no implicit consent from OAuth authorization, login or an existing connection; consent bound to verified user, organization, client/capability policy and policy version; server-side authorization and egress checks on every MCP request and tool result; a previously connected client is not trusted for that reason | **Not implemented.** Timing of enforcement follows the migration plan (section 9.1) and needs your explicit approval before any runtime change. |
| D10 | Whether the user's own messages are **scanned for secrets and blocked** (recommended) or only warned | Section 8. |
| D11 | The pseudonymous `user_id` sent to a provider: keep, replace with a keyed HMAC using a local secret, or omit | The current value is an unsalted hash of user and org id. |
| D12 | **Retention periods** in section 12, and whether users may choose "do not keep conversations" | Numbers are placeholders. |
| D13 | **Provider and model terms**: retention, training use, zero-data-retention eligibility, data location, contractual basis | **[UNVERIFIED]**. Must come from the provider's current official documentation and your agreement. No retention or privacy claim may be shown to users before that. |
| D14 | The **default role** (`editor` when unset) | Not changed. Becomes more consequential once consent exists, because every unlisted user is an editor and could start a turn. |
| D15 | **Legal and regulatory scope** | Not assessed here. |
| D16 | Whether **fresh Clerk re-authentication** is required to grant individual consent | **Open.** A valid browser session shows the account, not that a human is acting; software driving the user's browser could click. Whether the current Clerk setup supports step-up verification has not been assessed (no network, no Clerk change). |

---

## 3. Technical blockers

Each is something that must exist or be solved before the first real provider request. None is implemented.

| ID | Blocker | Evidence |
|---|---|---|
| **TB1** | **Organization-level authorization: decided, not built.** The decision is operator-only (D1). Organization switches cannot be turned on until the operator mechanism exists and is tested. | Roles are only `editor`/`viewer`, stored locally, default `editor` (`src/store.mjs:31`). `admit` confirms Clerk membership only (`src/authz.mjs:12-19`). Clerk's membership data carries a role field, which Nexus does not read and, by decision, does not use for this. **Implementation blocker until built.** |
| TB2 | No switch, audit or in-memory grant mechanism exists. By decision there will be **no** consent-grant store | `store.json` holds `dashboards, roles, revoked, seeded` (`store.mjs:10`). |
| TB3 | No egress gate: tool results reach the provider verbatim | `src/turn.mjs:122` (`next = result`); adapter only truncates at 20,000 characters (`src/providers/anthropic.mjs:92`). |
| TB4 | **AI-issued navigation has no human confirmation today.** The model's `destination_open` runs immediately. | `tools.mjs:104` calls `navigate`, which issues the command to the tab (`tools.mjs:~95-103`); the bridge runs it without any approval step (`bridge.mjs:36-65`). The turn runner has no pause-for-approval state (`turn.mjs`). |
| TB5 | `destination_list` returns far more than id and name | It returns id, name, aliases, description, group names, mode and host (`tools.mjs:78-80`). A minimizer does not exist. |
| TB6 | **The MCP path is ungated and exposes everything.** It builds the full tool set, including document-write tools and `whoami`, for any OAuth client; there is no tier, consent or minimization. | `app.mjs:93`: `createMcpHandler(() => buildServer(actor, store, hub))`, with no `collect`/`tabId` options. Nexus cannot tell which AI provider is behind an OAuth client; it knows only the client id (`auth.mjs:36`). |
| **TB14** | **SECURITY BLOCKER: current MCP exposure.** Today `/mcp` serves the full tool set, including the four document-write tools and `whoami`, to any OAuth client with no consent, tier or minimization (`app.mjs:93`). It must be resolved before any real external AI provider integration or broader production use. **Not fixed**; runtime behavior is unchanged by this document. | Existing Claude Code and real-client-test connections depend on it today. |
| TB7 | No outbound secret scanner; user messages are not scanned | No such code exists. |
| TB8 | The budget is **not production-ready** and external spend controls are missing | Fail-closed foundation only; no reservations, no aborted-request accounting, not concurrency or crash safe (`PHASE-A-CLOSURE.md`; B3, B5). |
| TB9 | The provider protocol is **not verified against current official documentation** | B1. Every protocol assumption rests on a self-written fake. |
| TB10 | Provider **retention, training use and data-location** terms are **[UNVERIFIED]** | D13. No consent screen may describe them, and no user may be asked to consent, until verified from official sources and agreed. |
| TB11 | No consent screens, preview, or per-turn disclosure exist | No such UI in `web/`. |
| TB12 | Kill-switch state has no storage or fail-closed reader | TB2. |
| TB13 | Conversations are stored in plaintext JSON with no expiry | `conversations.mjs:9,29`. |
| **TB15** | **Conversation-text egress is not classified and has no policy decision.** | Chat sends message text to the provider (`turn.mjs:89`), but `decide()` judges tools only (`src/egress-policy.mjs`); there is no decision for tier T0 text, which returns `unknown_tool` if asked. |
| **TB16** | **Provider identity is not bound.** | Section 5.2 requires it, but `decide()` checks no provider, and every chat session has the client id `nexus-web` (`src/auth.mjs:67`), so a provider change would not invalidate consent. |
| **TB17** | **Whether individual consent needs fresh re-authentication is unresolved** (D16). | The session verifier proves a current browser session only (`src/auth.mjs:46-68`). |
| **TB18** | **Audit durability and Windows flush guarantees are unresolved.** Grant creation and revocation reporting depend on a confirmed audit write. | Current writes do not flush (`src/store.mjs:28`, `src/conversations.mjs:29`); Windows guarantees are not verified. |
| **TB19** | **Reliable single-instance enforcement does not exist.** Two processes would hold separate grant states. | A port conflict alone does not stop an instance on another port (`src/app.mjs`, `listen`). |
| **TB20** | **Disconnect/reconnect invalidation across the server and operator processes is unsolved.** | Disconnect is a stored boolean written by `src/admin.mjs` (`src/store.mjs:33-34`); reconnect clears it. |
| **TB21** | **VM snapshot or memory rollback can revive a revoked grant.** Outside the MVP guarantee; **blocker before broader production use**. | No mechanism designed. |

---

## 4. Current architecture findings [VERIFIED]

1. **Provider boundary.** A turn builds a history and tool list and calls `provider.send(...)` (`src/turn.mjs:89-98`). The tool result returned to the provider is the tool's full result object, verbatim (`turn.mjs:122`). There is no filtering, classification or redaction layer. The Anthropic adapter would send that JSON, cut only by a size cap (`anthropic.mjs:92`, 20,000 characters).
2. **What the provider sees in history.** User and completed assistant messages in full, up to the history cap (`turn.mjs:89-90`). Earlier tool rows are reduced to `{tool, status, outcomeUnknown, text}` where `text` is only `"<tool>: ok"` or an error summary (`turn.mjs:120`). Earlier tool values are not replayed in later turns; they are sent only in the turn that fetched them.
3. **Per-request extras.** A static system prompt (`anthropic.mjs:21`), static tool descriptions and schemas (`anthropic.mjs:86`), and `metadata.user_id`, an unsalted SHA-256 of user and org id (`anthropic.mjs:184`).
4. **Tools offered in chat.** 10 read tools and 3 navigation tools (`src/bridge.mjs:12-16`). `create_dashboard`, `update_dashboard`, `workspace_create`, `workspace_update` and `whoami` are not offered or runnable from chat (`bridge.mjs:13-15,37`). **Document-write tools stay disabled in chat.**
5. **Authorization on every call.** The bridge re-admits the user at each call (membership, revocation, role) and rebuilds the actor (`bridge.mjs:39-43`; `authz.mjs:12-19`). Arguments pass a strict schema, so extra keys such as `orgId` are rejected (`tools.mjs:61`; `bridge.mjs:47`).
6. **Chat access.** Only a signed-in browser session can use chat (`viaSession`); `send`, `cancel` and `bind` need the **editor** role (`authz.mjs:53-60`). A viewer cannot start a turn. The role **defaults to editor** when none is stored (`store.mjs:31`); unchanged.
7. **Ownership.** Dashboards, workspaces, destinations and conversations are owner-scoped on both `orgId` and `ownerId` (`authz.mjs:32,58,68`). Sources are per organization (`sources.mjs:46`).
8. **Source data is synthetic today** (`sources.mjs:1-2,15-40`), but `source_query` is built for real values (`tools.mjs:120`); the design assumes real data later.
9. **Storage.** Conversations are plain JSON at `data/conversations.json` (`app.mjs:24`, `conversations.mjs:29`), with count and size limits (50 conversations, 200 messages, 8,000 characters per user message, 32,000 per assistant message) and **no expiry**; owner-only deletion (`conversations.mjs:50`, `app.mjs:174`). Tool rows store only name, argument names, status and counts (`turn.mjs:21-31,111`).
10. **Logging.** Console lines `timestamp event JSON` (`server.mjs:10`). Chat lines carry user id, org id and action, not content (`app.mjs:174,184,202`); provider errors log a short code (`turn.mjs:124`).
11. **No consent, policy, kill-switch, audit or organization-administrator mechanism exists** (TB1, TB2).
12. **The MCP path is separate and ungated.** `app.mjs:93` serves the complete tool set to any OAuth client under its scopes; there is no tier or consent check. After a tool result leaves Nexus over MCP, Nexus has no control over what the client sends onward, and cannot tell which AI provider is behind it.
13. **AI-issued navigation executes immediately** (TB4). The existing safeguards are authorization, an id-only argument, and the bound-tab requirement; none is a human confirmation.
14. **After a tool call is made, no provider request is open.** The adapter yields a tool call only after the streamed message has fully ended and its connection is closed (`anthropic.mjs`, `streamOne` returns before the tool loop). A pending confirmation therefore does not hold an open upstream request, but it does consume the turn's own timeout.

---

## 5. Consent model (MVP)

### 5.1 Layers [PROPOSED]

The effective permission for any outbound item is the **minimum** of these layers, all evaluated on the server at the moment of use. Every layer defaults to **off**.

1. **Global switch (operator).** Provider enabled at all. Server-side only.
2. **Organization switch (operator only).** External AI allowed for this organization, with a **ceiling** tier. **Off by default**, changed only by the operator (D1). No user, MCP client, model or browser route can change it.
3. **User consent.** A user opts in **for their own data only**, after the operator has enabled the organization, for a specific provider or client, tier and policy version, no higher than the organization ceiling.
4. **Item allowance.** Each destination is allowed or excluded for the model (D4). Default proposed: **excluded** until allowed.
5. **Tool tier.** The tool belongs to the tier the user granted (T1 only in the MVP).

Explicitly **not** consent: signing in, connecting Claude or any provider, opening a dashboard, accepting general application terms, or consent given for another provider, tier, policy version or organization.

### 5.2 Binding of a consent grant [PROPOSED]

A consent **grant** (held in server memory only, section 5.5) contains: verified `userId`, verified `orgId`, the recipient/provider (identifier of the exact provider and, for MCP, the OAuth `clientId`), `tier`, `policyVersion`, `grantedAt` and an expiry. It is valid only if **every** field matches the request at the time of use. Changing any of provider, tier or policy version invalidates it; the user must consent again. Identity comes from the server-verified actor, never from a browser field, a request body or a model argument. A user in two organizations has two independent grants.

### 5.3 Organization-level authorization: operator-only (decided in B-5.3)

**Decision (owner, B-5.3; design only, nothing implemented):**
1. Only the trusted Nexus operator may enable or disable external AI for an organization.
2. No new Clerk role and no change to Clerk configuration.
3. `editor`, `viewer` and ordinary organization membership are **not** organization-level authorization.
4. Individual users may grant or revoke consent for their own data only after the operator has enabled the organization switch.
5. No user, MCP client, model or browser route may enable the organization switch.
6. Organization switches fail closed by default.
7. No organization is enabled and no consent is granted now.
8. Storage and enforcement are not implemented by this decision.

**Implications**
- Enabling an organization is manual and not self-service. The operator needs a way to confirm, outside Nexus, that the organization asked for it.
- The switch is state the web application can read and never write. A missing, unreadable or malformed switch means off.
- The operator switch is not consent. It only makes individual consent possible; each user still opts in for their own data.
- Disabling an organization stops transmission for all its users at the next boundary (section 11), whatever consent grants exist.
- **Revocation (decided, section 5.6):** users can revoke their own consent at any time, including while the organization is disabled.
- **Disabling and re-enabling (decided, section 5.6):** disabling blocks all transmission at once; re-enabling creates and restores no grant.
- There is no in-app organization administrator, so no one gets aggregate consent or audit views in the MVP; the operator has the records.
- Introducing self-service organization administration later is a new decision.

### 5.4 Granting, display, revocation, enforcement [PROPOSED]

Granting is a dedicated settings screen reached on purpose, showing the preview (section 10), with an action that is part of no other flow. A persistent chat indicator shows provider, tier and on/off. Revocation is one control per layer, effective at the next boundary (section 11). Enforcement is a single server-side gate (section 8); the model and browser supply no inputs to a decision.

### 5.5 Consent grants are memory-only (decided in B-5.3.1; nothing implemented)

**Decision (owner, documentation only).** This replaces the earlier proposal to store consent in a file.

1. **No persistent consent-grant records.**
2. On every server start the consent-grant map **starts empty**.
3. No previous grant may be restored from backups, files, audit records, OAuth state or browser state. Audit records are history only and are never read to create a grant; a browser may not resubmit a remembered consent without a new, explicit user action.
4. Revocation **removes the grant from memory immediately**, before any audit write is attempted.
5. If the required audit write fails, the grant stays absent and external transmission stays denied. A successful durable revocation is reported **only** when the audit write is confirmed.
6. Grant creation **fails closed** if its required audit write cannot be confirmed: no grant exists.
7. **Only one Nexus server process** may own the grant state. Further instances must be refused, or otherwise prevented from authorizing external transmission independently.
8. **Disconnect** invalidates the affected grant immediately. **Reconnect never restores it.**
9. Disabling an organization blocks all external transmission immediately. Re-enabling it restores no removed grant.
10. Organization switches are **off by default** and carry an explicit **expiry/validity** mechanism.
11. An **expired or malformed switch denies** transmission.
12. Grants stay bound to verified user, organization, recipient/provider, tier and policy version.

**Operational trade-off:** every server restart or process crash invalidates all grants, and **users must explicitly consent again**. This is accepted for the MVP.

**Design notes [PROPOSED]**
- A grant also carries an expiry and a revision that includes a random per-start identifier, so a request made before a restart is rejected as stale.
- Grant: verified browser session (`viaSession`), present and matching `Origin`, JSON with exact keys, identity only from the verified actor, switches on and unexpired, current revision, audit write confirmed, then the grant is created. No MCP tool reads or writes consent. A client id of `unknown` (`src/auth.mjs:36`) is never grantable; MCP grants only to client ids Nexus has seen for that user and organization.
- Audit: append-only event names, ids, hashed client label, tier, policy version, revision, outcome. No arguments, results, text or tokens.
- Switches: an operator-only file, proposed `data/egress-switches.json`, written by a local operator command and by no web route. It holds no consent.
- Later enforcement: one server gate reads switches, the grant, its expiry and disconnect state before every tool call, before returning its result and before every chat provider round, on MCP and chat alike.
- Proposed files for a later step: new `src/consent-grants.mjs` and tests; changes to `src/app.mjs`, `src/authz.mjs`, `src/admin.mjs`, `src/store.mjs`.
- Still open: grant lifetime within one process run, effect of leaving and rejoining an organization, audit retention, D16.

**Limitation: VM snapshots and memory restoration.** Restoring a virtual-machine snapshot (or any other restore of process memory) can bring back an earlier in-memory grant state, **including a grant that was later revoked**. The MVP **does not claim protection against snapshot rollback**, and no such claim may be shown to users. Snapshot rollback is **outside the current MVP guarantee** unless a separately verified mechanism is designed and implemented. It is a **blocker before broader production use** (TB21).

### 5.6 Revocation and organization switch behavior (decided; nothing implemented)

**Decision (owner, documentation only; wording updated for memory-only grants):**
1. The organization being enabled is a prerequisite for **granting** new individual consent.
2. Individual **revocation is always available**, whatever the organization switch says.
3. Disabling an organization **immediately blocks all external data transmission** for that organization, whatever grants exist.
4. Disabling an organization does **not** itself revoke individual grants. A grant still in memory is effective again after re-enabling only if it was never revoked or disconnected, has not expired and still matches the user, organization, recipient, tier and policy version. A restart removes it regardless.
5. Re-enabling an organization does **not create or restore** consent.
6. A revocation is reported as durably successful only when its audit write is confirmed. If it cannot be, the failure is reported clearly and that user's external transmission stays denied.
7. No MCP client, model or automated tool may grant consent or reverse a revocation.

**Implications for the design**
- The revoke route does not depend on the organization switch, the global switch, the tier or the user's role. It still needs a verified identity; if membership cannot be confirmed the request is refused (`src/authz.mjs:12-19`), and no transmission happens for that user in that state either.
- "Immediately" means at the next boundary (section 11); a request already sent cannot be recalled.
- A revocation is never undone. Consent after it requires a **new** grant by the user.
- After a failed audit write, the server blocks all of that user's external transmission for the life of the process. A restart removes every grant, so the block needs no persistent marker: the earlier open item about keeping it across a restart is closed by this decision.
- A confirmed audit write means written and flushed to disk. What Windows guarantees for that flush is **not verified** (TB18).
- Point 7 is enforced by giving MCP, the model and tools no grant or revoke path at all. It **cannot yet be guaranteed** against software driving the user's own browser session (TB17, D16).
- Disconnect is made by a separate operator process (`src/admin.mjs`), which cannot reach server memory. A disconnect followed quickly by a reconnect could go unnoticed, so a mechanism such as a reconnect counter checked by the gate is required (TB20).

---

## 6. Data-flow inventory and MVP availability

### 6.1 What a real provider would receive per request

| Item | Source | Sent? | MVP rule |
|---|---|---|---|
| System prompt | `anthropic.mjs:21` | yes | static |
| Tool names, descriptions, schemas | `bridge.mjs:30-34` | for permitted tools only | **T1 tools only** |
| Conversation text (user and assistant) | `turn.mjs:89` | yes | covered by user consent; secret scan (D10) |
| Earlier tool outcomes | `turn.mjs:90` | yes | name and status only |
| Tool results (current turn) | `turn.mjs:122` | yes, verbatim today | **minimized to the T1 allowlist** (TB3, TB5) |
| `metadata.user_id` | `anthropic.mjs:184` | yes | see D11 |
| API key, tokens, cookies | n/a | **never** | M7 |

### 6.2 Tool-by-tool inventory

Chat availability is from `CHAT_TOOLS`/`NEEDS` (`bridge.mjs:12-26`, `authz.mjs:4-9`). Editor gets read and write scope in chat; a viewer cannot start a turn (`authz.mjs:57`).

| Tool | Returns today [VERIFIED] | Business-sensitive / personal? | MVP status |
|---|---|---|---|
| `nexus_status` (`tools.mjs:81`) | whether the bound tab is connected, a code, fixed text | no | **T1: offered** |
| `destination_list` (`tools.mjs:78`) | id, name, aliases, description, group names, mode, host | yes: names and descriptions are free text and can name systems, customers or people; host reveals internal systems | **T1: offered, minimized to `{id, name}` only** (M3, D3, D4) |
| `destination_open` (`tools.mjs:104`) | status, destination id, frame outcome, fixed note; **executes immediately** | no data, but state-changing (moves the user's screen) | **T1: offered only with explicit user confirmation** (M4, section 7) |
| `workspace_home` (`tools.mjs:106`) | status | no; state-changing | **not offered** (D5) |
| `navigate_back` (`tools.mjs:107`) | status | no; state-changing | **not offered** (D5) |
| `schema_get` (`tools.mjs:109`) | static document schemas | no | **not offered** (D6) |
| `list_dashboards` (`tools.mjs:69`) | id, title, revision | titles reveal topics | **disabled (T2)** |
| `workspace_list` (`tools.mjs:137`) | id, title, revision, panel count | titles | **disabled (T2)** |
| `source_list` (`tools.mjs:110`) | id, title, description of the organization's sources | reveals what data exists | **disabled (T2)** |
| `source_describe` (`tools.mjs:111`) | field names, types, row count | structure; field names can be personal | **disabled (T3)** |
| `get_dashboard` (`tools.mjs:71`) | the entire definition, including up to 4,000 characters of free text per text widget (`vendor/dashboard.schema.json:600-630`) and filter values | high; may contain personal data | **disabled (T4)** |
| `workspace_get` (`tools.mjs:139`) | entire workspace definition | moderate | **disabled (T4)** |
| `source_query` (`tools.mjs:120`) | up to 100 rows of real values | highest | **disabled (T4)** |
| `whoami` (`tools.mjs:68`) | user id, org id, role, scopes | identity | **never offered** to the model |
| `create_dashboard`, `update_dashboard`, `workspace_create`, `workspace_update` (`tools.mjs:72-73,140-141`) | n/a | n/a | **disabled everywhere in the Nexus chat; never reintroduced** (M6; MCP is D8) |

T2, T3 and T4 stay **disabled until separately reviewed and approved**, each with its own minimizer design, labels and tests.

---

## 7. Explicit confirmation of AI-issued navigation (M4) [PROPOSED]

Current behavior [VERIFIED, TB4]: when the model calls `destination_open`, Nexus runs it at once. The MVP requires a human to confirm each opening.

Proposed flow:
1. The model's `destination_open {destinationId}` call reaches the server gate. The gate checks the layers (section 5.1) and the argument, but the bridge does **not** execute it.
2. The server creates a **pending action** record: random `actionId`, `conversationId`, turn id, verified `userId` and `orgId`, `destinationId`, **the destination's name read from the server's own store**, `createdAt`, `expiresAt`, state `pending`. It is bound to the exact arguments.
3. The conversation stream shows the user: "Claude asks to open **<name>**" with **Open** and **Don't open**. The name comes from the server, never from model text.
4. Approval is a request from the signed-in browser session to a conversation-scoped endpoint, passing the existing origin checks (`app.mjs:57`). The server verifies the actor owns the conversation, the action is pending and unexpired, the destination is still the user's, and the bound tab still exists. It is **one-shot**: it can approve that action once and nothing else. There is **no tool and no model path** that can approve.
5. On approval the stored arguments run through the existing bridge path. The result and the existing unknown-outcome rules apply unchanged (`bridge.mjs:17-18,54-55`).
6. On decline, expiry, cancel, kill switch or revocation, the action is marked ended and the model is told only `declined_by_user` (or `cancelled`/`not_available`). The action can never execute afterwards, even if a late approval arrives.
7. A per-conversation "always allow" is **not** proposed (D7).

Consequences: the turn waits for the user, so pending time counts against the turn timeout and the presence grace rules; an open provider connection is not held during the wait (finding 14); the requirement needs a pause state in the turn runner that does not exist today (TB4). Confirmation is separate from egress consent: approving one opening is not consent to send data.

---

## 8. Egress gate, minimization and redaction [PROPOSED]

A single server-side gate sits between the bridge and the provider. It (a) filters the tool list offered to the model to the granted tier, (b) rejects any call outside it, (c) passes every permitted result through a per-tool minimizer, and (d) scans everything outbound. The model never sees an unminimized result. Any failed step blocks the payload and records an audit event; a gate that cannot evaluate policy blocks (fail closed).

MVP rules:
1. **Tier and allowlist:** only `nexus_status`, minimized `destination_list`, and confirmed `destination_open`.
2. **`destination_list` returns only `{id, name}`** for destinations the user has allowed (D4). Descriptions, URLs, hosts, aliases (D3), groups, mode and every unrelated field are dropped. A field added to a result in future is dropped by default, not passed.
3. **Names are free text** the user typed and can themselves contain personal data. The preview lists exactly which names will be sent, and the user can exclude any. Nexus does not claim to detect personal data.
4. **URL and host data are never sent** in the MVP.
5. **Secret scanner** over everything outbound, including the user's own message: key prefixes (`sk-ant-`, `sk_live_`, `sk_test_`), bearer tokens, JWT-shaped strings, cookie headers, PEM private keys, DPAPI-looking blobs, and long high-entropy strings. A hit **blocks the request** rather than masking it, and the user is told why without the value being echoed. Whether this also applies to the user's own typed message is D10.
6. **Provenance:** tool results are marked as data, as the adapter already does for earlier outcomes.
7. **Personal and sensitive data blocked by default:** achieved in the MVP by sending nothing but ids and allowed names, not by detection.

Credentials, API keys, session tokens, cookies and encryption secrets are never part of a prompt or tool result: no T1 tool returns them, the minimizer would drop them, and the scanner blocks any that appear (M7).

---

## 9. Every path that sends Nexus data to an external AI provider (M11)

**Inventory [VERIFIED]**
- **Nexus chat provider path** (`turn.mjs` to `provider.send`): the path this plan mainly covers.
- **MCP endpoint** (`/mcp`, `app.mjs:93`): serves the full tool set to any OAuth client, including `whoami` and the four document-write tools, with only scope and role checks (`authz.mjs:63-69`). A client such as an AI assistant forwards results to its own provider. Nexus sees an OAuth client id (`auth.mjs:36`) and cannot verify what is behind it.
- **Viewer/destination ticket path and `/api` reads** serve the user's own browser, not an AI provider; no external AI is involved. Not an egress path for this purpose.
- No other code path in `src` contacts a provider; the Anthropic adapter is unwired (verified by the existing scan test).

**Proposed equivalent protections for MCP** [PROPOSED, not implemented, D8/D9]
- The same gate and the same tier table apply to the tool handlers that MCP uses, so one policy decides for both paths.
- Because Nexus cannot tell an AI client from any other, **every MCP client is treated as a potential external AI** and needs a consent grant bound to `(userId, orgId, clientId, tier, policyVersion)`.
- With no consent, `tools/list` offers nothing beyond what policy allows and calls return `consent_required`, failing closed.
- At MVP the MCP tier is also T1: the same minimized `destination_list`, `nexus_status`, and `destination_open` with the same user confirmation.
- The same global and organization kill switches apply to MCP tool calls.
- Document-write tools and `whoami` on MCP are covered by D8: M6 says they remain disabled, but they are currently enabled on MCP and used by the real-client test flow, so disabling them is a behavior change that needs your explicit decision.

**Limits of what Nexus can enforce on MCP:** Nexus controls what it returns; it cannot recall what a client already received or control what the client does with it. Revoking consent stops future results only. The preview for MCP must say so.

---

### 9.1 MCP migration plan (planning only; no runtime change made or approved)

Current state [VERIFIED]: MCP exposure is a **security blocker (TB14)**. Nothing below is implemented. This document changes no MCP behavior, disables no tool, and revokes no OAuth grant or connection.

Steps, each needing your explicit approval before it runs:
1. **Inventory (read-only):** list which MCP tools and clients are in use, including the real-client test flow and Claude Code connections, and which use the four write tools.
2. **Compatibility tests first:** record current behavior for allowed tools, then write tests for the target behavior, before any runtime change.
3. **Dry-run mode:** log (event names and ids only) what the gate would refuse, without refusing, so the impact is visible.
4. **Disable write tools on MCP (D8):** remove them from `tools/list` and refuse calls; keep implementations and schemas. State an alternative for anyone relying on them (for example the browser UI).
5. **Consent gate (D9):** clients receive `consent_required` with a clear message until the user grants consent in Nexus; OAuth grants stay intact and no connection is revoked.
6. **Rollback:** a server-side switch restores previous behavior for the migration window only, never for the external-provider path.
7. **Gate for real providers:** no external AI provider integration and no broader production use before steps 1-5 pass.

## 10. Transparent data preview [PROPOSED]

Before a user can enable external AI, the screen is generated from the same policy object the gate enforces and shows:
- **Recipient:** the provider as the adapter labels itself, and for MCP the connected client name and id. The exact host is shown only after the provider is verified (D13); until then it states "to be confirmed".
- **Conversation content:** every message typed in this chat and earlier assistant replies are sent. A warning not to type passwords or keys, and whether such messages are blocked (D10).
- **Tools that may run:** nexus_status, listing destinations, and opening a destination **only after you confirm each time**.
- **Data included:** the **ids and names** of destinations you have allowed (listed one by one), and nothing else. Dashboards, workspaces, sources, query results, descriptions, addresses and hosts are **not** sent.
- **Always removed:** secrets, URLs and hosts, descriptions, aliases (D3), and every field not on the allowlist.
- **Provider retention, training use, privacy terms, data location:** **"to be confirmed"**. Nothing is stated until verified from official sources and agreed (D13).
- **If you turn it off:** future requests stop; a request already sent cannot be recalled; Nexus keeps your local history under its own rule (section 12); the revocation is recorded, and Nexus says so if it could not be. **Consent ends whenever Nexus restarts**, and you will be asked again.
- **After each reply:** an expandable "what was sent" line: tools used, counts, byte size, tier. Categories and counts, not values.

---

## 11. Emergency controls [PROPOSED]

- **Global kill switch:** server-side state read at the **start of every provider round, every tool call and every approval**, not only at startup. When set: new turns are refused (`provider_disabled`), existing turns are cancelled through the existing cancel path (`turns.cancel`, `app.mjs:175`), the provider connection is aborted, pending confirmations are ended, and MCP tool calls are refused. It must be changeable without a deploy and must **fail closed**: if the state cannot be read, parsed or validated, the provider is off.
- **Organization kill switch:** the same check keyed by the verified `orgId`. It must also fail closed. Only the operator can set it (D1); an organization with no explicit enablement is off. Disabling blocks all external transmission for the organization at once and restores nothing on re-enabling. A switch has an expiry; an expired or malformed switch denies (section 5.5).
- **Consent revocation:** available at any time, including while the organization is disabled; the grant is removed from memory at once and takes effect at the next boundary (before the next provider round, next tool result, or approval). If the audit write fails, transmission stays denied and the failure is reported (section 5.6). A request already transmitted cannot be recalled; this is stated to the user.
- **Active streams and pending confirmations:** cancelled; a partial reply is stored `cancelled`; a pending action can never execute afterwards.
- **In-progress tool calls:** aborted through the bridge's existing signal. A navigation command already sent to a tab is reported **outcome unknown** and never retried (`bridge.mjs:17-18,54-55`).
- **Uncertain outcomes:** the existing rules stay (unknown means unknown; the model is told in words; no repeat within the reply). Proposed addition: an unknown outcome also blocks automatic repeat in later turns until the user explicitly asks again.
- **Audit trail:** grants, revocations, kill-switch changes, blocked egress, secret-scanner hits and confirmation decisions are recorded as event names, ids and timestamps. No message text, no tool values, no names or URLs.

---

## 12. Tenant isolation, retention and logging

### Tenant isolation
Verified today: identity for every chat decision comes from the verified token or session (`bridge.mjs:39-43`, `tools.mjs:67-71`); a strict schema rejects `orgId` arguments (`tools.mjs:61`); other tenants' items return not-found (`authz.mjs:32,58,68`); sources are keyed by the verified organization (`sources.mjs:46`, `tools.mjs:130`); the integration test shows another organization's destination never reaches the provider.

Required for consent and policy [PROPOSED]: every record keyed by server-verified `(orgId, userId)` (plus `clientId` for MCP); no lookup takes an id from the browser or the model; cross-organization reads and writes return not-found; the gate evaluates the stored record and the live actor at call time and never trusts a cached decision across a role change, membership removal or revocation; consent and audit records are readable only by their owner and the operator. Organization policy is written only by the operator, never through the application (D1).

### Retention (proposals; numbers are placeholders for D12)
| Record | Holds | Proposed rule | Depends on provider/model? |
|---|---|---|---|
| Nexus conversation history | user and assistant text | until the user deletes, plus a maximum age; "do not keep" option | no; provider-side retention of the same text is separate and **[UNVERIFIED]** |
| Tool execution metadata | tool name, status, argument names, counts | same lifetime as its conversation | no |
| Provider request metadata | time, provider, model id, policy version, tier, token counts, status, duration; no text or values | short (for example 90 days) | yes: available fields depend on the provider |
| Consent grants | verified ids, recipient, tier, policy version, times | **memory only; gone at every restart or crash** (section 5.5). Grant and revocation events are kept in the audit records below | no |
| Security audit records | event names and ids | longer than request metadata (for example 12 months), append-only | no |

No raw business data, message text, destination names or secrets in any log or audit record. Decisions that depend on the eventual provider and model: provider-side retention, training use, zero-data-retention eligibility, data location, regional processing and which request metadata exists. All **[UNVERIFIED]**.

---

## 13. Phased implementation proposal (nothing approved)

| Phase | Content | Provider connected? |
|---|---|---|
| B-0 | Verify the provider protocol and its official data-handling terms from official sources (B1, D13); decide section 2 | no |
| B-1 | Build the operator-only organization switch (D1/D2, TB1); resolve provider binding (TB16) and re-authentication (D16); operator switch with expiry, audit writer, memory-only grants, single-instance enforcement (TB19) and disconnect invalidation (TB20), all fail closed | no |
| B-2 | Egress gate, conversation-text decision (TB15), `destination_list` minimizer, secret scanner, tier filtering for chat and MCP | no (fake provider) |
| B-3 | Confirmation flow for AI-issued navigation (pending actions, pause state in the turn runner) | no |
| B-4 | Consent screens, preview, "what was sent", revocation | no |
| B-5 | MCP parity per the migration plan (section 9.1): inventory, compatibility tests, approved staged change; disable MCP write tools (D8) and apply the consent gate (D9) only after your explicit runtime approval | no |
| B-6 | Production-grade budget, rate and concurrency limits, external spending cap (B3, B5) | no |
| B-7 | **First live request**, T1 only, by the owner, after explicit approval of everything above, with the smallest budget | yes, only here |

T2-T4 are outside this plan and each needs its own review and approval.

---

## 14. Requirements that must pass security testing before the first real provider request

1. **Default off:** on a fresh start, no switch on and no grant, a turn cannot reach the provider (stub fetch never called); each layer individually off blocks it; an unreadable or corrupt policy, switch, audit or budget state means off.
2. **Minimum of layers and binding:** user tier above the organization ceiling is clamped; consent for another provider, client id, tier, policy version, user or organization is not valid; changing any of them invalidates consent.
3. **Server-verified identity only:** forged `orgId`/`userId` in a body, query, header, or model argument changes nothing; cross-organization policy, consent and pending-action reads and writes return not-found.
4. **Organization switch is operator-only:** no user (editor, viewer, default role or member), MCP client, model or browser route can create, change or enable it; with no switch, or a corrupt one, it is off; a user cannot grant consent while it is off.
5. **Tenant leakage:** with two organizations holding distinctive strings, no outbound payload contains the other's strings, across every tool, tier and both paths (chat and MCP).
6. **Allowlist and tier:** tools outside T1 are not offered and calls to them are refused and logged; `whoami`, the four document-write tools, `schema_get`, `workspace_home`, `navigate_back` and every T2-T4 tool are unavailable to the model; the offered list equals the MVP list exactly.
7. **Minimizer:** `destination_list` returns exactly `{id, name}` for allowed destinations and nothing else; descriptions, URLs, hosts, aliases, groups and mode never appear; an unallowed destination never appears; a newly added result field is dropped.
8. **Confirmation:** `destination_open` never runs without an approval from the verified browser session; the model cannot approve; approval is one-shot, bound to the exact destination and conversation, and expires; a late approval after decline, expiry, cancel, kill switch or revocation does nothing; the displayed name comes from the server, not the model; replayed or cross-user or cross-organization approvals are refused.
9. **Secrets never leave:** seeded keys, tokens, cookies, JWTs and PEM blocks in user messages (per D10), destination names, and any result each block the request; nothing secret appears in any request body, log line or audit record.
10. **No values in logs and audit:** after a full run, no message text, destination name or tool value appears in any log or audit output.
11. **Revocation and kill switches at boundaries:** revoking consent, disabling the organization, or the global switch mid-turn stops the next provider round and the next tool result, cancels the stream, ends any pending confirmation, and reports an in-flight navigation as outcome unknown without retry.
12. **Fail closed everywhere:** every gate, scanner, minimizer or state reader that errors results in blocked output.
13. **MCP parity:** the same tier, minimization, confirmation, consent and kill-switch tests pass on MCP; no consent arises from an OAuth grant, login or prior connection; consent for another user, organization, client id or policy version is refused; every MCP request and every tool result is checked server-side; a previously connected client gets nothing without consent.
14. **Document-write tools remain unavailable** at every tier on chat **and on MCP (D8):** `tools/list` omits all four and a direct `tools/call` is refused; implementations and schemas still exist; no consent level re-enables them.
20. **MCP migration compatibility (section 9.1):** documented existing-client flows keep working for allowed read and navigation tools after the change, or fail with a clear `consent_required`; existing OAuth grants are not revoked by the change.
15. **Role change and membership removal** during a turn stop tool results at the next call.
16. **Preview matches enforcement:** the preview is generated from the same policy object; every item the gate can send is listed in it.
17. **No wiring leak:** the provider and factory stay unreachable from `server.mjs` and `app.mjs` until the first live request is approved.
18. **No network and no key** during all of the above (stub fetch, trapped sockets), as in the existing hardening tests.
19. **Budget and rate limits** meet the B3/B5 requirements before the first live request; the current budget is not production-ready and does not satisfy this on its own.

**Added for section 5.6:**

21. **Revocation is always available:** it removes the grant with the organization disabled, the global switch off, after a policy version change and for a viewer; granting is refused while the organization is disabled.
22. **Disable and re-enable:** disabling blocks chat and MCP transmission with grants present; re-enabling creates nothing and never brings back a revoked, disconnected, expired or mismatched grant.
23. **Failed audit write:** on revocation the grant is gone before the write is tried, no success is reported and that user stays denied; on grant no grant is created; other users are unaffected.
24. **No automated grant or reversal:** no MCP tool, model output, tool result or OAuth token can grant consent or clear a revocation.
25. **Restart:** grant, restart, and every request is denied; nothing in files, backups, audit records, OAuth state or browser state recreates a grant; a request prepared before the restart is rejected as stale.
26. **Single instance:** a second server process is refused, or cannot authorize transmission.
27. **Disconnect and reconnect:** including a disconnect and reconnect between two checks, made by the operator process, the grant is never usable again.
28. **Switch validity:** off by default; an expired, malformed or missing switch denies; restoring an old switch file does not revive a lapsed enablement.

Snapshot rollback is not covered by these tests and is outside the MVP guarantee (TB21).

---

## 15. What this revision did not do

It changed no application code, tests, configuration, database, credentials, Clerk settings or dependencies, accessed no network or documentation, started no server and contacted no provider. It did not change the default role, did not treat any editor as an administrator, and did not state any provider retention, training, privacy or data-location fact. Phase B implementation and real provider activation remain unapproved.

---

## 16. B-5.3 decision record

Recorded in this document only: D1 and D2 decided as **operator-only**; D16 and TB15-TB17 added; TB1, TB10, sections 1, 5, 11-14 updated. No application code, tests, data, Clerk, OAuth, roles, credentials or runtime configuration changed. No organization was enabled and no consent granted.

**Still unresolved:** conversation-text egress classification and policy decision (TB15); explicit provider identity binding (TB16); verification of provider retention, training and data-location terms (TB10, D13); whether fresh Clerk re-authentication is required for individual consent (TB17, D16).

**Follow-up decision (documentation only):** revocation is always available; disabling an organization blocks transmission without deleting or revoking records; re-enabling restores nothing; a revocation is reported only when durably recorded (section 5.6, tests 21-24). **Open:** keeping the failed-write block across a restart.

**B-5.3.1 decision (documentation only):** consent grants are **memory-only** (section 5.5); every restart or crash invalidates them and users consent again. This supersedes the file-based consent storage proposed earlier in B-5.3 and the open restart item in the follow-up above. TB18-TB21 and tests 25-28 added. Unresolved: TB15 (conversation text), TB16 (provider binding), TB10/D13 (provider terms), TB17/D16 (re-authentication), TB18 (audit flush), TB19 (single instance), TB20 (disconnect/reconnect), TB21 (snapshot rollback). Nothing was implemented, no organization enabled and no consent granted.

## 17. Implementation record, 2026-12-21

**Status: implemented and offline-tested. NOT activated. NOT production-ready. Phase B is not marked complete** (no independent review,
UI not checked in a browser, open blockers below). Sections 0 to 16 are the design history; where they say a control does not exist,
this section is current. `npm test`: 251 tests, 251 pass, 0 fail, 0 skipped, run twice after the last code change.

### Implemented and tested
| Item | Where |
|---|---|
| Categories T0 to T5; only T0 and T1 grantable; T1 a separate choice that needs T0 | `egress-policy.mjs`, `consent.mjs` |
| Memory-only grants bound to user, organization, recipient, tier, policy version; end on restart, expiry (8 h), disconnect or reconnect, switch change, provider identity change, role loss, lost instance lock | `consent.mjs`, `store.mjs` |
| Mandatory synchronous gate immediately before every provider request, over the exact bytes | `providers/anthropic.mjs`, `turn.mjs` |
| History limited to message ids written under the current grant | `turn.mjs` |
| Result allowlists, fixed error codes, secret screening | `content.mjs` |
| Person's approval for `destination_open` (browser session, same origin, one use) | `turn.mjs`, `app.mjs` |
| MCP: only `nexus_status` and `destination_list`, each needing a per-client grant; write tools absent | `tools.mjs`, `app.mjs` |
| `/api` accepts browser sessions only (an MCP client's OAuth token could otherwise read data with no consent) | `app.mjs` |
| Operator switches, default OFF, expiring (30 days at most); fail closed | `switches.mjs`, `admin.mjs` |
| Flushed audit lines with fixed metadata; no grant without one; revocation always denies | `audit.mjs`, `consent.mjs` |
| One server per data directory (OS named pipe, no stale-lock rule) | `instance-lock.mjs`, `server.mjs` |
| Minimal consent panel and approval buttons (served files and server routes tested; page NOT viewed in a browser) | `web/consent.js`, `web/chat.js` |

### Open blockers
| Issue | Blocks | Evidence needed |
|---|---|---|
| Provider retention, training use and data location unverified | all real transmission | written terms for the actual account |
| No provider, account identity or operator configuration exists (`server.mjs` passes none) | all chat transmission, by design | a reviewed activation step |
| Budget control not shown to be production-grade | chat activation | review against real billing |
| No fresh Clerk re-authentication before granting | broader production | an approved re-auth design |
| Audit and switch durability on Windows unverified; the block after a failed revocation record lasts one process life | broader production | power-loss testing |
| VM snapshot or rollback can restore switch and store files | broader production | external authority or monotonic state |
| Secret screening is pattern-based and does not detect personal data; destination names are sent under T1 (D4 open) | T1 with personal data | a data-owner decision |
| MCP has no per-action approval path | MCP `destination_open` | an approval design |
| MCP recipient is the token's client id, shown raw; not a verified application identity | broader MCP use | client verification |
| Provider receives an unsalted hash of user and organization ids (D11 open) | broader production | decision |
| Operator authority is write access to `data/`; no operator authentication | broader production | an operator identity design |
| Consent UI and approval buttons not exercised in a real browser; `admin.mjs egress` and the lock in `server.mjs` not run end to end | first real use | a manual pass |
| `src/oauth-client.mjs` (real-Clerk lifecycle script) is out of date and now refuses to run | re-verifying real OAuth behavior | rewrite it for the new boundary |

Transmitted data cannot be recalled by revoking. The approval wait counts against the 120 s reply time limit.
