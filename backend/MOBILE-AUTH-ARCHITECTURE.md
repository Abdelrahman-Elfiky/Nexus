# Nexus mobile authentication architecture, REVISION 3 (security review; design only)

Status: **ARCHITECTURE DECISIONS APPROVED (see R3.0). Implementation is NOT approved**: it needs a separate approval after the plan in `MOBILE-AUTH-IMPLEMENTATION-PLAN.md`. No source, configuration, Clerk setting or dependency was changed. Where revision 3 contradicts revision 2 or revision 1 below, **revision 3 wins**. Labels: **[CODE]** read from this repository, **[EVIDENCE]** from the two Clerk runs, **[VERIFY]** not demonstrated, **[DECISION]** needs your approval.

## R3.0 APPROVED architecture decisions (recorded from the owner's approval message; they override any "decision/optional/recommended" wording below)
**Approved. Architecture only; implementation not approved.**
1. **Refresh:** strict single-use rotation in release 1; **no retry grace period**; reuse of **any of the last 16** replaced refresh credentials immediately revokes the session; the mobile client **must serialize refresh** and never run concurrent refreshes for one session; **no encrypted retry escrow** in release 1 (R3.2.6 stays a non-implemented note).
2. **Routing:** `/api/mobile/v1/*` is the dedicated mobile prefix. **Legacy unsigned-`typ` verifier selection is to be replaced by a fixed route-to-verifier mapping** (this supersedes R3.4.1 rule 4 and finding F5's "left unchanged"). Existing legitimate browser and MCP behavior is preserved wherever possible. **Regression tests for every existing route are written and green BEFORE any authentication behavior changes.** Cross-surface credentials fail closed. The one intended behavior change: a non-browser-session credential on a web `/api/*` route (today a valid OAuth token gets 403 because the selection sends it to the OAuth verifier) becomes **401 `invalid_token`**; the affected assertions (for example `test/isolation-api.test.mjs` line 103, `s.oauth(A)` expecting 403) are changed deliberately and listed in the plan, not silently.
3. **Initial limits** (security limits, not eternal promises; any change needs review and tests): access credential 10 min; idle expiry 14 d; absolute expiry 30 d; pending enrollment session 5 min; maximum Clerk enrollment token age 300 s; maximum 5 active mobile sessions per user; maximum 5 enrollments per user per hour.
4. **Deployment:** single host only; explicit single-host acknowledgment (`mobile.singleHostAcknowledged`); witness file outside the backup set; mandatory restore procedure with epoch-floor advancement; **fail closed** if floor or witness is missing or inconsistent; **no multi-host deployment** until a shared transactional store is implemented and independently tested.
5. **Device binding:** the stolen-refresh-credential-while-owner-offline risk (F8) is accepted **only for controlled development and testing**. **Device binding is a mandatory requirement before any public production release**: a per-installation cryptographic key with proof of possession, so a refresh credential alone cannot operate a session. Storing a device id does **not** count as binding. Independent per-device revocation and a device/session management interface remain required from release 1.
6. **Clerk verification priority (none done; do not create another OAuth application without asking the owner first):** (1) does userinfo return a subject matching the verified token subject; (2) does each new authorization yield a fresh token and `jti`; (3) explicit refresh-grant revocation; (4) userinfo scopes, rate limits and failure behavior; (5) real Android App Links and iOS Universal Links.
7. **Carried unchanged:** consent separate per client; no write or navigation tools for mobile; egress and sharing stay disabled; no Claude/Anthropic connection.
Revisions 1 and 2 below are preserved as historical material.

Agreed principle (unchanged): *Clerk proves identity; Nexus owns and revokes mobile sessions.* Device-specific revocation is **in the first release**: every session is one device, listed and revocable independently. Device *binding* is deferred; session isolation and independent revocation are not.

## R3.1 Summary of findings
| # | Finding | Severity | Resolution in revision 3 |
|---|---|---|---|
| F1 | Revision 2's 15-second retry exception hands **valid new credentials to anyone presenting the replaced refresh credential**, and its `childUsed==false` guard is controlled by the attacker (they can simply act first). It cannot satisfy "an attacker cannot obtain a credential through the retry". | High | **Removed. Strict rotation with immediate reuse detection.** A safe retry (client-keyed response escrow) is specified in R3.2.6 as a *later option*, not part of release 1. |
| F2 | Revision 2 stored the burned `jti` in a separate collection; "consume then create" must be one atomic step, and per-IP rate limits held in memory do not hold across processes. | High | One file, one locked write for jti + session; limits derived from persisted records (R3.3). |
| F3 | A Clerk token valid for 24 h would be enrollable for 24 h. | Medium | Enrollment requires `iat` within 5 minutes plus single-use `jti`. |
| F4 | Revision 2 let mobile reuse the web `/api/*` paths and choose a verifier by credential shape. That is verifier selection from an unverified field. | High | **Fixed route-to-verifier table; mobile lives under its own path prefix** (R3.4). |
| F5 | The existing `/api/*` dispatch already selects the verifier from the **unverified `typ` header** [CODE `app.mjs:79`]. It is harmless today (the OAuth result is refused by `viaSession !== true`) but violates the rule you set. | Medium (pre-existing) | Left unchanged for legacy web paths to preserve behavior; **not extended**; optional hardening is a decision (R3.7). |
| F6 | The file store fsyncs the file before the rename but I found **no directory fsync** after the rename [CODE `file-lock.mjs`]. After a power loss a revocation write could be rolled back, resurrecting a session. | High for mobile | Mobile session file requires directory fsync plus the rollback witness (R3.5). |
| F7 | "Epoch floor" in revision 2 was only a restore-runbook step; a restore that skips it is silent. | High | Floor plus **rollback witness** and fail-closed start (R3.5). |
| F8 | A stolen refresh credential used while the owner's device is offline/destroyed gives the thief a session until absolute expiry (30 days); strict rotation cannot detect it because the legitimate holder never reappears. | Medium (residual) | Stated limitation; bounded by absolute lifetime and user-visible session list; strongest argument for later device binding (R3.2.5). |

## R3.2 Area 1: refresh-token rotation and retry

### R3.2.1 Why a retry exception is hard
A client that lost a refresh *response* (the server rotated, the phone never heard) holds R1, which the server now considers replaced. Honoring R1 again means a **bearer of R1 receives credentials**. A thief with R1 is indistinguishable from the phone unless something the thief lacks is also required. Nexus has no device identity (Clerk supplies none; no device binding in release 1). So any retry that depends only on R1 is an attack surface; "the child was never used" does not help, because the thief can retry first.

### R3.2.2 Can the same response be replayed without storing plaintext?
Three ways, each rejected for release 1:
1. **Store the response plaintext:** stores live credentials. Rejected.
2. **Store it encrypted under a server key:** needs a server master key (a new long-lived secret, rotation, backup, key-loss behavior); whoever holds the store and key reads every pending credential. Rejected.
3. **Derive the child deterministically (HMAC of a server key + session id + generation):** retry recomputes the same credentials with nothing stored, but still needs the server key, and still gives a thief with R1 the credentials. Rejected.
4. **Client-keyed escrow (the only design that passes the attacker test):** the app generates a random 128-bit `retryKey` per refresh attempt and sends it with R1. The server stores only `hash(retryKey)` and `AES-256-GCM(HKDF(retryKey), newCredentials)` for at most 30 seconds. A retry must present the same R1 **and** the same `retryKey`; only then is the ciphertext decrypted and returned. The server keeps no key. A thief with R1 but without the in-memory `retryKey` is treated as reuse and the session is revoked. This does require temporary encrypted storage (answering your question: **yes, escrow is needed for any same-response retry; no, it is not needed for strict rotation**). Residual: an attacker who captured R1 **and** the in-flight `retryKey` (live process memory) has already compromised the device; accepted.
**Recommendation [DECISION]: ship strict rotation in release 1.** Escrow only improves recovery from lost responses (the user re-signs in once), it adds cryptographic code to the credential path, and it can be added later without a data migration because the state machine below already has the hook (`pendingRetry`). Revisit if the audit counter `mobile_reuse_detected` shows frequent false positives.

### R3.2.3 Strict rotation state machine
Credential formats (random parts 256-bit, shown once):
- access: `nxa_<sessionId>_<secret>`; refresh: `nxr_<sessionId>_<generation>_<secret>`. `sessionId` is a 128-bit public id, so lookup is direct. The prefix is a **format check inside the one verifier that owns it**, never a selector between verifiers.

Stored per session (hashes only): `accessHash`, `refreshHash` (current), `generation`, `retiredHashes[]` (hashes of the **last 16** replaced refresh credentials, with their generation). No plaintext, no key.

| State | Event | Guard (all under one locked read-modify-write) | Next state / effect |
|---|---|---|---|
| none | enroll | R3.3 passes | ACTIVE, generation 1, `pendingActivation` until first API call or 5 min |
| ACTIVE | API call, valid access, not expired | membership unchanged, session not expired | ACTIVE (`lastSeen` updated at minute resolution) |
| ACTIVE | refresh with current `refreshHash` | not idle/absolute expired; membership id unchanged | ACTIVE, generation+1; new access and refresh; old refresh hash appended to `retiredHashes` (cap 16); old access dead immediately |
| ACTIVE | refresh whose hash matches a **retired** hash | none | **REVOKED(reuse)**; 401 `session_revoked`; audit `mobile_reuse_detected` |
| ACTIVE | refresh with unknown secret for an existing session id, or generation older than the retired window | none | 401, **no state change**, failure counted (rate limit); cannot be proof of reuse, so it cannot revoke (prevents anyone who merely learned a public session id from killing a session) |
| any | revoke (user, web, admin, membership change) | caller owns the session | REVOKED(reason); epoch++ |
| ACTIVE | idle 14 d / absolute 30 d / pending 5 min elapsed | evaluated at use | refusal `session_expired`; record kept until prune |
| REVOKED/EXPIRED | any credential | | 401; never reactivated; re-enrollment creates a **new** session |

Atomicity: every transition is one `store.change()`-style locked write (tmp file, fsync, rename, directory fsync). A crash leaves either the old or the new file, never a mix.

### R3.2.4 Concurrent refresh
Two refreshes with the same current credential are serialized by the lock: the first rotates; the second now matches a retired hash and **revokes the session**. This is the strict outcome and is also what a thief racing the app produces. Consequence for the client contract: the app **must single-flight refresh across all its processes** (one refresh owner; in-process mutex plus an OS-level lock where Android runs the app in several processes), and must never send a second refresh while one is in flight. A duplicate legitimate refresh costs the user one sign-in; this is the accepted price of strictness.

### R3.2.5 Attack scenarios
| Attack | Result |
|---|---|
| Thief copies R1, refreshes first, owner later presents R1 | owner's request matches retired R1: **session revoked**, thief's R2/access die; user re-signs in. Exposure = time until the owner next refreshes (access lifetime ≤ 10 min if the app is in use). |
| Thief copies R1, refreshes first, **owner never returns** (device destroyed/offline) | **not detectable**; thief keeps rotating until absolute expiry (30 d). Mitigations: user sees the session in the device list (last seen, created) and can revoke; absolute cap; notification event; device binding is the real fix (deferred). Stated as a residual risk. |
| Thief presents R1 after the owner already rotated | matches retired: session revoked (safe direction). |
| Thief guesses a refresh secret | 256-bit; rate-limited; unknown secret changes nothing. |
| Retry exception abuse | none exists in release 1. |
| Lost response (server rotated, phone did not receive) | phone retries R1: session revoked, user signs in again. Accepted cost, called out in the client contract; escrow (R3.2.2.4) is the later remedy. |
| Crash after the write, before the response | same as lost response. Crash before the write: nothing changed, retry succeeds normally. |

### R3.2.6 Hook for the later escrow option (not release 1)
A `pendingRetry {retryKeyHash, ciphertext, expiresAt(30 s)}` field on the session; cleared at expiry, at first use of the child, and on any revoke. Without it the field is absent and the table above is complete.

## R3.3 Area 2: enrollment (Clerk token to Nexus session)

### R3.3.1 Verified inputs and binding
The enrolled session is bound to **verified facts only**: `userId` = verified `sub`; `clientId` = verified `client_id`, which must be in `mobile.clientIds`; `orgId` and `membershipId` = **live lookup**, and the token's `org_id` claim must equal the looked-up organization (mismatch refuses); `scopes` = token scopes intersected with `mobile.scopes`, and the enrollment scope must be present. The device is the **new session record**: `sessionId` is generated server-side; `deviceLabel` is display text only. Nothing in the body is trusted for identity, and Clerk is assumed to supply no device or grant id.

### R3.3.2 Preconditions, in order (any failure creates nothing, burns nothing)
1. Route is `POST /api/mobile/enroll` only; credential must parse as a JWT; **enrollment verifier** (own instance, own settings): pinned issuer, signature, `exp`/`nbf`/`iat` present and sane, audience exactly `mobile.enrollAudience`, client in allowlist, required scope, `jti` present.
2. **Token age: `iat` within the last 300 s** (60 s skew). A stolen but older token is useless even though Clerk honors it for 24 h.
3. Online **userinfo** call with the token, bounded (3 s): 200 required, and its subject must equal the verified `sub` [VERIFY: userinfo returns a subject]; 401 means revoked grant, refuse; timeout, 5xx or network error refuse as **503 unavailable**. There is no fallback to "skip the check".
4. Live **membership** lookup with the existing bounded timeout; not a member refuses (403); lookup failure or timeout refuses (503). Never cached across enrollments.
These network steps run **before** any lock (the store lock is never held across a network call for enrollment).

### R3.3.3 The atomic step
One synchronous locked write on the mobile session file performs all of: (a) `jti` not present in `enrollJti` (else refuse, 409 `already_used`); (b) per-user cap of **5 active sessions** (else refuse); (c) per-user enrollment rate from persisted `createdAt` values (at most 5 in the last hour, counted from records, so it holds across processes; revoked sessions still count); (d) insert `jti` with expiry; (e) insert the session. The file is written once (tmp, fsync, rename, directory fsync). Two concurrent enrollments with the same token both pass the network steps, then serialize on the lock: the second sees the `jti` and is refused. `jti` records live in the **same file** as sessions so (a), (d), (e) cannot be separated.

### R3.3.4 Crash analysis
| Crash point | Result |
|---|---|
| before the write | nothing consumed; the app may retry the same token (still unused, still fresh). |
| during the write | atomic rename: old file intact; same as above. |
| after the write, before the response | `jti` consumed and a session exists that **no one holds credentials for**. The app must obtain a new Clerk token (sign in again) to enroll. The orphan is `pendingActivation`: it expires 5 minutes after creation unless authenticated once, and appears (as pending) in the user's device list until pruned. No credential was ever released, so it grants nothing. |
No state can exist in which the `jti` is burned but no session record exists, and none in which a session exists with an unburned `jti`.

### R3.3.5 Stolen Clerk token
A thief needs the token within 5 minutes of its issue and before the victim's own enrollment (the legitimate app enrolls within seconds of receiving it). Even then the token enrolls **at most one** session (`jti`), the 5-session and 5-per-hour caps bound abuse by someone who can repeatedly obtain tokens, the new session is visible in the device list and audit log, and the user can revoke it. A thief who can complete the Clerk sign-in themselves has compromised the Clerk account, which is outside this design.

### R3.3.6 Fail-closed summary
Verifier failure: 401. Token too old: 401. userinfo 401: 401 `grant_revoked`. userinfo or membership unreachable/timeout/5xx: 503. Not a member: 403. Store unavailable or corrupt: 503. Cap or rate exceeded: 429/403. Every refusal returns fixed codes, creates no state, and (apart from the success path) burns no `jti`.

## R3.4 Area 3: verifier routing and surface isolation

### R3.4.1 Rules
1. The **path** alone selects the surface and its verifier(s), before the `Authorization` header is read. Unknown paths return 404 first (as today).
2. New routes never inspect the unverified JWT header or any claim to choose a verifier. A verifier handed the wrong credential type fails; it does not delegate.
3. Mobile has its own prefix, **`/api/mobile/**`**, served by the mobile verifier only; the conversation and consent handlers are shared **code** (an alias mapping `/api/mobile/v1/conversations*` to the same handlers), not shared **paths**. Web `/api/*` keeps accepting browser sessions only.
4. The legacy web `/api/*` dispatch (selection of `verifySession` vs `verify` from the unsigned `typ`) is **unchanged** to preserve existing behavior and tests; both results end in `viaSession === true` or a refusal, so it grants nothing to mobile or MCP credentials (F5).
5. Mobile and enrollment requests that carry an `Origin` header are refused (native apps send none; this blocks browser-initiated use, as `/mcp` already does).
6. `viaSession` is set only by the web session verifier. A new `channel: "app"` is set only by the mobile verifier. Neither is ever derived from a request field.
7. Client identity: web `nexus-web` (fixed, with `azp`); mobile = the client id **stored on the session record**, re-checked against `mobile.clientIds` every request; MCP = verified `client_id`, which must not be in the reserved set {`mobile.clientIds`, `nexus-web`}. Claude Code (its client id is a URL, `https://claude.ai/oauth/claude-code-client-metadata`) and other dynamic MCP clients are unaffected because the MCP guard is a **denylist of reserved ids**, not an allowlist; a golden regression test pins this.

### R3.4.2 Complete authentication matrix
"Today" is read from `src/app.mjs` [CODE]. "Release 1" is the proposal. "Refused" shows the status for a credential of another surface.

| Route (method) | Today | Release 1 credential | Verifier | Client rule | Mobile can call? | Other surfaces' credentials |
|---|---|---|---|---|---|---|
| Static web assets (`GET`, non-`/api`, non-`/mcp`) | none (public, `serveWeb`) | none | n/a | n/a | n/a | n/a |
| `GET /view/<ticket>` | viewer ticket, no bearer | unchanged | ticket check | ticket bound to `clientId` and epoch | **no** (tickets issued only to web sessions) | n/a |
| `GET /.well-known/oauth-protected-resource[/mcp]` | public | unchanged | none | n/a | n/a | n/a |
| `GET/POST /mcp` | OAuth `at+jwt`, aud = MCP resource | unchanged **plus** reserved-id guard | existing MCP verifier | not in {`mobile.clientIds`, `nexus-web`} | no | opaque `nxa_/nxr_`: 401; mobile-client JWT: 401 (guard) |
| `/api/destinations*`, `/api/groups*` | browser session; OAuth gets 403 | unchanged | session verifier (legacy selection) | `nexus-web`, `azp` = origin | no (403/401) | mobile opaque: 401; OAuth JWT: 403 as today |
| `POST /api/destinations/:id/view` (ticket issue) | browser session | unchanged | session | `nexus-web` | no | same |
| `/api/conversations*` (list, create, messages, cancel, events SSE, delete) | browser session | unchanged | session | `nexus-web` | **no, web path** | mobile opaque: 401 |
| `/api/conversations/:id/approvals` | browser session + `Origin` | unchanged, web only | session | `nexus-web` | **never** | any other: refused |
| `/api/consent*` (grant/revoke/describe) | browser session | unchanged | session | `nexus-web` | no (web path) | mobile opaque: 401 |
| `/api/session*` (events, state, disconnect, commands/ack) | browser session | unchanged, web only | session (`allowedSession`) | `nexus-web` | **never** | refused |
| other `GET /api/*` (read state, dashboards) | browser session | unchanged | session | `nexus-web` | no | refused |
| **`/api/mobile/v1/conversations*`** (same operations, same handlers) | n/a | **mobile access credential** | mobile-session verifier | stored client id ∈ `mobile.clientIds` | yes (read and conversation only) | JWT of any kind: 401 |
| **`/api/mobile/v1/consent*`** | n/a | mobile access credential | mobile-session verifier | own client id only (`nexus-mobile`) | yes, **own consent only**; never writes web consent | JWT: 401 |
| **`POST /api/mobile/enroll`** | n/a | Clerk access-token JWT | enrollment verifier | exactly one of `mobile.clientIds`; aud = `mobile.enrollAudience` | n/a (bootstrap) | MCP-aud JWT: 401 (aud); MCP-client JWT with enroll aud: 401 (client); opaque: 401; browser session JWT: 401 (aud, azp) |
| **`POST /api/mobile/refresh`** | n/a | `nxr_` refresh credential | refresh handler (own format check) | from record | yes | access credential, JWTs: 401 |
| **`POST /api/mobile/logout`**, `GET /api/mobile/v1/sessions`, `DELETE /api/mobile/v1/sessions/:id`, `POST …/sessions/revoke-all` | n/a | mobile access credential | mobile-session verifier | from record | yes, **own user's** sessions only | JWTs: 401 |
| **`GET /api/devices`, `DELETE /api/devices/:id`, `POST /api/devices/revoke-all`** (web management of phones) | n/a | browser session | session verifier | `nexus-web` | no | mobile opaque: 401 |
| Operator `disconnect` (local admin command) | `store.setRevoked` | extended to revoke sessions | n/a (local) | n/a | n/a | n/a |
Isolation results, each a test: a mobile credential cannot reach `/mcp` or any web `/api` route; an MCP token cannot reach any `/api/mobile/**` route except being presented to `enroll`, where audience and client checks refuse it; a browser session cannot call mobile routes; the mobile-client JWT with the MCP audience is refused at `/mcp` by the reserved-id guard.

## R3.5 Area 4: storage, multi-process behavior and deployment

### R3.5.1 What the current store guarantees [CODE]
- One JSON file per state; every read-modify-write holds a **cross-process lock** implemented as a `BEGIN IMMEDIATE` transaction on a side SQLite file (`<file>.lock`); the OS releases it when a process dies, so there is no stale-lock logic. Writes are atomic: temporary file, `fsync` of the file, `rename`. Failure to lock or write throws and changes nothing (fail closed).
- `read()` re-reads the file each call, so processes on the **same machine and local disk** observe each other's committed writes at their next read, and a rename is atomic to readers.
- Not guaranteed: durability of the rename itself (no directory fsync found); behavior on network/cloud-synced filesystems (the code states they are unsupported); anything across machines.

### R3.5.2 Exactly why it is single-host only
1. The lock is the operating system's file locking on one machine's local disk; SQLite documents file locking as unreliable on network filesystems, so two hosts could both "hold" it.
2. Reads depend on the local filesystem's cache coherence; NFS-class attribute and data caching can return a stale file, which would make a **revoked session look valid**.
3. Rename atomicity and fsync semantics are not guaranteed across network clients.
4. Live work is per process: streams, in-flight turns and membership watches live in memory of the process that owns them; a revoke on another host has no channel to close them except polling the shared record.
5. Other files the request path depends on (`store.json`, `conversations.json`, consent, audit) have the same limitations; mobile cannot be safer than the weakest.

### R3.5.3 Explicit deployment restrictions (normative)
- **Multi-host production deployment of Nexus with mobile sessions is prohibited** until the shared-store requirements below are implemented **and** their test suite passes. This includes running two hosts against a replicated, synced or network-mounted data directory.
- Mobile cannot be enabled unless `mobile.singleHostAcknowledged = true` is set by the operator (an explicit statement that the data directory is a local disk used by this one host), and the server refuses to start with mobile enabled if the sessions file, the witness (R3.5.5) or the floor is unreadable.
- Several Nexus **processes on one host** sharing the data directory are supported and must be covered by a two-process revocation test.
- A load balancer in front of several hosts is not supported, even with sticky sessions.

### R3.5.4 Requirements for a future shared transactional session store
Linearizable reads and writes for session rows (reads for revocation checks go to the primary or a quorum, never a lagging replica); serializable transactions or compare-and-swap on `generation` for rotation; a **unique constraint on `jti`** inside the enrollment transaction; synchronous durable commit before any response is sent; bounded connection and query timeouts with **fail-closed** behavior (503) on any error; zero-staleness reads (no caching, or invalidation with a documented bound that is shorter than the stream beat, and the guarantee restated with that bound); a monotonic floor row; point-in-time-recovery procedure that raises the floor; a cross-host channel or bounded polling so open streams and turns observe a revoke within one beat; and a fault-injection suite (primary failover, replica lag, partition, crash between statements) that proves no revoked session is ever accepted. Until that exists the file store remains the only supported store.

### R3.5.5 Epoch floor, rollback detection and failure behavior
Data: the sessions file carries `floor` (integer, milliseconds since epoch) and `writeCounter` (increments on every write). A **witness** file lives in a separate directory outside the backup set (operator-configured path, default beside the executable's state directory) holding the last `writeCounter` and `floor`, updated after each committed write (fsynced). Every session records `createdAt`.
Rules:
- A session is valid only if `createdAt >= floor` (and not revoked/expired).
- **Restore runbook (mandatory):** stop Nexus, restore, run `admin raise-floor` which sets `floor = max(floor, now)` in the sessions file and the witness; start Nexus. Raising never lowers; an attempt to lower fails. All sessions older than the restore are invalid; users sign in again.
- **Rollback detection on start and every 30 s:** if the file's `writeCounter` is **lower than the witness's**, a restore without the runbook happened: mobile is disabled (every mobile request returns 503, enrollment and refresh included) and an operator-visible error is logged until `admin raise-floor` is run. A lower `floor` than the witness also disables mobile.
- Unreadable, corrupt or missing floor/witness with mobile enabled: refuse to start; at runtime refuse mobile requests (503). **Never default the floor to 0.**
- Limits: if the whole machine (data and witness) is restored from one snapshot, rollback is **undetectable**; only the runbook protects that case, so it is mandatory, and the restore procedure must be tested annually. The witness adds one small fsynced write per mobile write.
- Directory fsync after rename is required for the mobile session file regardless (F6); a platform where it cannot be performed is unsupported.

## R3.6 Revised lifecycle (replaces revision 2 sections 5 and 6)
1. Sign-in via system browser, PKCE S256, `resource = mobile.enrollAudience`, no `offline_access` [VERIFY].
2. Enrollment per R3.3 returns `sessionId`, access (10 min) and refresh credentials once. App stores the refresh credential in Keystore/Keychain (device-only) and the access credential in memory.
3. API calls with the access credential on `/api/mobile/v1/*`. Expired or revoked: 401 (`invalid_token` / `session_revoked`); store or Clerk trouble: 503 (the app keeps credentials and retries with backoff).
4. Refresh strictly per R3.2.3, single-flight across app processes.
5. Disconnect one: web `DELETE /api/devices/:id` or phone `DELETE /api/mobile/v1/sessions/:id` (own sessions only). Disconnect all: `revoke-all`, plus the existing `setRevoked(user, mobile client)` as the operator switch.
6. Idle 14 days, absolute 30 days, pending activation 5 minutes; then a fresh Clerk sign-in.
### Revised enrollment sequence
```
App                 Clerk                         Nexus (mobile routes)                 Mobile session file
 | sign in (PKCE, resource=enrollAudience)           |                                          |
 |--------------->| token (JWT, iat=now)             |                                          |
 | POST /api/mobile/enroll  Bearer <JWT> ------------>|                                          |
 |   1 enrollment verifier (iss, sig, time, aud, client allowlist, scope)                        |
 |   2 iat <= 300 s old                                                                          |
 |   3 userinfo (3 s)  --------->| 200 + same sub / 401 / timeout -> refuse (401 | 503)          |
 |   4 membership lookup (bounded) -> member? same org as org_id claim?  else 403 | 503          |
 |   5 ONE locked write: jti unused? caps ok? rate ok? -> insert jti + session ------------------>|
 |                                                                       tmp, fsync, rename, dir fsync
 |<-- 201 {sessionId, access, refresh, expiries} (shown once)                                    |
 | discard Clerk token; first API call within 5 min activates the session                        |
```
### Revised refresh sequence (strict)
```
App --nxr_<id>_<gen>_<secret>--> Nexus: lock; load session by id
   hash == refreshHash        -> rotate (gen+1), retire old hash, new access+refresh, write, 200
   hash in retiredHashes[16]  -> REVOKE session (reuse), write, 401 session_revoked
   anything else              -> 401, no change, rate-limit counter
   (crash after write: client retries old credential => revoke; user signs in again)
```

## R3.7 Decisions (ALL APPROVED, see R3.0; the list is kept as the record of what was asked)
1. **Strict rotation, no retry exception, in release 1** (recommended) vs implementing client-keyed escrow now. Cost of strict: a lost refresh response forces one re-sign-in.
2. **Mobile under its own prefix `/api/mobile/v1/*`** (recommended, fixed route-to-verifier mapping) vs sharing web paths with shape-based selection (not recommended). Also whether to **harden the legacy web `/api` `typ`-based selection** into a fixed mapping (changes today's 403 for an OAuth token on `/api` into 401 and needs existing tests updated) or leave it as is.
3. **Numbers:** access 10 min, idle 14 d, absolute 30 d, pending activation 5 min, enrollment token max age 300 s, max 5 active sessions and 5 enrollments per hour per user.
4. **Single-host gating and rollback detection:** `mobile.singleHostAcknowledged`, the witness file outside the backup set, and the mandatory `admin raise-floor` restore step.
5. **Accepting the residual risk F8** (stolen refresh credential used while the owner is offline) until device binding is designed.
6. **Which Clerk checks to authorize first** (R3.8), unchanged from revision 2 plus the two new items below.
Carried unchanged: consent stays separate per client (mobile grants only for its own client, web-only grant at first is the safer default); no write or navigation tools; `approvals`, destinations writes, viewer tickets and `/api/session*` remain web-only; egress and sharing stay disabled; no real Claude or Anthropic connection.

## R3.8 Remaining Clerk verification (none done; needs separate approval)
Revision 2 items 1-8 all remain open. New: (a) the **userinfo response fields** (does it return a `sub` matching the token's subject) and its behavior when the `userinfo` scope set differs; (b) whether Clerk honors **`iat` freshness** and issues a new token per sign-in (no cached reuse of an older token across sign-ins), which the 300-second age rule relies on.

## R3.9 Security acceptance tests added by revision 3
Strict rotation: current rotates; each of the last 16 retired credentials revokes; unknown secret changes nothing; duplicate concurrent refresh from two simulated clients revokes; crash injection before, during and after the write (atomic outcome checked). Enrollment: same `jti` concurrent (two processes), over-age token, userinfo 401/timeout/5xx, subject mismatch, org mismatch, not a member, cap and rate limits counted across processes, crash after write leaves a pending-activation session that expires and holds no credentials, no state when any precondition fails. Routing: the full matrix above as an automated table-driven test (every credential kind against every route), plus the golden MCP-client regression and a test that no new route reads a JWT header to choose a verifier (code-level check). Deployment: two-process revoke test; restore simulation (old file with lower `writeCounter` disables mobile and returns 503; `raise-floor` re-enables with old sessions invalid; lowering the floor is refused); missing floor or witness fails closed; directory fsync present. Plus all revision 2 tests not contradicted here.

## R3.10 Statements in earlier revisions superseded by revision 3
Revision 2 section 5 steps 2 and 4 and section 6 (retry window, `childUsed`); section 4's mobile route family sharing `/api/*`; section 7's separate `enrollJti` and `mobileEpochFloor` mechanism; section 8's wording that the store is merely "not safe on a shared network filesystem" (replaced by R3.5.2-R3.5.3); section 9's guarantee that a revocation survives, which now **depends on** directory fsync and the rollback witness; the in-memory per-IP rate limit.

---

## Revision 2 (retained; superseded where revision 3 says so)

Status: **proposal. No source, configuration, Clerk setting or dependency was changed.** Revision 2 replaces the recommendation of revision 1 (kept in the appendix at the end, marked where superseded) using the evidence from the two Clerk development-instance runs in `CLERK-MOBILE-OAUTH-TEST-RESULTS.md`. Both temporary Clerk applications are deleted.

Labels: **[EVIDENCE]** observed in those runs; **[CODE]** read from this repository; **[VERIFY]** an assumption NOT demonstrated, needing a check in section 14; **[DECISION]** a choice for you to approve.

## 1. Established evidence this design rests on
[EVIDENCE] Authorization Code + PKCE S256 works for a public client (no secret). Access tokens: RS256 `at+jwt`, 24-hour lifetime, claims `iss aud sub client_id scope org_id exp iat nbf jti`; **no** `azp`, role, session id or grant id. Refresh tokens rotate; presenting a replaced refresh token revoked the whole grant. Refresh with a different `resource` returned `invalid_target`. Clerk accepted an arbitrary, unregistered `resource` at authorization (run 1). Offline JWT verification kept accepting an access token **after** its grant was revoked; `GET /oauth/userinfo` returned 401 after revocation (200 before). Revoking an access token at the revocation endpoint returned 400 (cause not established). The existing Nexus verifier accepted a real token with no client allowlist. With a PEM key the real token verified.

[CODE] The store is one JSON file guarded by a cross-process file lock; `read()` re-reads the file on every call, so a change by one process is seen by every process on the same host at its next read (`src/store.mjs`). `admit()` checks `isRevoked(userId, clientId)` and current Clerk membership on every request and fails closed. In-flight writes re-check `connectionEpoch` under the store lock (`src/commit.mjs`). The verifier on `/api` is chosen today by the token's unsigned `typ` header; `/api/*` requires `viaSession`.

Not proven: anything listed in section 14.

## 2. The core problem and the decision
Clerk's token carries no grant or session id, and offline verification cannot see revocation, so **no design that keeps the Clerk access token as the per-request credential can give per-device, immediate revocation.**
- A cutoff on the verified `iat` per (user, client) invalidates a stolen access token at once, but a thief who also holds the Clerk refresh token mints a new token with a later `iat`. Nexus cannot revoke a grant it cannot name.
- Online `userinfo` detects Clerk-side revocation (verified) but not "disconnect this phone in Nexus", and adds a network call and Clerk dependency to every request.

**Recommendation [DECISION]: "Clerk proves identity once; Nexus owns the session."** The phone signs in with OAuth + PKCE through Clerk, exchanges that single Clerk access token for a **Nexus-issued, server-side, per-device session** (opaque short-lived access credential plus rotating refresh credential, hashes only at rest), and thereafter uses only the Nexus credentials. Revocation is a record change in the Nexus store, effective on the next request in every process, independent of any JWT expiry.

## 3. Approaches evaluated
**A. Server-side registry over Clerk tokens (keyed by user+client, optionally `jti`).**
- Stolen access token: dead via `iat` cutoff or `jti` denylist, only if the thief lacks the Clerk refresh token; otherwise re-minted. Per-device impossible (`jti` changes at every refresh).
- Multi-process: store read per request, as `setRevoked` today. Rotation: Clerk's, invisible to Nexus. Clerk down: JWT checks work offline but `admit()` membership fails closed. Store down: fail closed. Membership removal: per-request check.
- New secrets: none. Cost: low. **Insufficient alone.**

**B. Short-lived Nexus-issued opaque session credentials (recommended core).**
- Stolen access credential: revoke the record; next request fails in all processes; 10-minute expiry is only a secondary bound.
- Multi-process: locked write, seen at every process's next read. Rotation: Nexus-owned with reuse detection (section 6). Clerk down: existing sessions are not revoked, but `admit()` fails closed so requests are refused as today; **new enrollment refused**. Store down: fail closed (503).
- Membership: `membershipId` bound to the session; a change revokes it permanently. New secrets: yes (two random credentials per device, hashed at rest). Cost: new records, endpoints and tests, all offline-testable.

**C. Backend-managed Clerk refresh (backend holds the phone's Clerk refresh token).** Rejected: concentrates every user's long-lived Clerk refresh token at rest in Nexus, needs encryption and key management we do not have, and still has no Clerk grant id.

**D. Online Clerk checks per request (userinfo/introspection).** [EVIDENCE] reflects Clerk revocation only. Per request it costs a round trip, a hard Clerk dependency and rate-limit exposure [VERIFY], and cannot express "disconnect this phone". Used **only at enrollment**.

**E. Session epochs / revocation versions.** Present today (`connectionEpoch`); kept so in-flight writes and streams abort on revoke. Becomes a per-session epoch inside B.

**Chosen combination: B for the credential, E for in-flight work, D once at enrollment, existing user+client `setRevoked` as the "disconnect everything" switch.**

## 4. Surfaces and client allowlists
**Principle: the route chooses the surface and verifier; the token never does.** Today the unsigned `typ` header chooses the verifier on `/api` [CODE]. The design uses a fixed route-to-verifier table, and a verifier handed the wrong credential type fails.

| Route family | Accepted credential | Verifier | Audience | Client id rule | Scopes |
|---|---|---|---|---|---|
| Web `/api/*` (existing) | Clerk **session** JWT | existing session verifier | none; `azp` = web origin | fixed `nexus-web` | unchanged |
| **Mobile `/api/*`** (conversations, own-client consent) | Nexus **opaque access credential** | new mobile-session verifier (hash lookup) | n/a (not a JWT) | from the session record, must still be in `mobile.clientIds` | from the record, subset of `mobile.scopes` |
| **`POST /api/mobile/enroll`** only | Clerk **access token** JWT | new enrollment verifier | `mobile.enrollAudience` exactly (own resource, not MCP) | exactly one of `mobile.clientIds` | enrollment scope(s) present |
| `POST /api/mobile/refresh` | Nexus opaque **refresh credential** | refresh handler | n/a | from the record | n/a |
| `/mcp` (existing) | Clerk access token JWT | existing MCP verifier **plus guard** | MCP resource exactly | **not** in reserved set {`mobile.clientIds`, `nexus-web`} | existing |

Every JWT verifier independently checks: pinned issuer; signature; `exp`, `nbf`, `iat` present and sane; exact audience; client id; required scopes; opaque tokens rejected; fixed-string reasons. The opaque verifier checks: format, constant-time hash lookup, not revoked, access and absolute expiry, session active.

**MCP compatibility [DECISION]:** MCP clients are dynamic/CIMD (for example Claude Code), so a strict allowlist would break existing behavior. The MCP guard is a **reserved-set denylist** (mobile and web ids refused on `/mcp`), with an optional operator-enabled strict allowlist. Mobile and enrollment use strict allowlists.

Client identity comes **only from verified claims or from the server-side session record, never from a header, body or query.** Because Clerk accepted any `resource` and the mobile client id is public (extractable from the app), audience alone proves nothing: the client-id check is mandatory at enrollment and the reserved-set check at `/mcp`. A token for one surface fails the others for two independent reasons (wrong credential type for the route, and the audience/client check).

## 5. Session lifecycle
1. **Sign-in.** AppAuth, system browser, PKCE S256, `resource = mobile.enrollAudience`, scopes for enrollment **without `offline_access`** [VERIFY]. If Clerk then issues no refresh token the phone never holds one and the stolen-Clerk-refresh-token threat disappears; if it still issues one, the app revokes it at Clerk right after enrollment.
2. **Enrollment.** `POST /api/mobile/enroll`, `Authorization: Bearer <Clerk access token>`, body `{deviceLabel}` (display-only, sanitized, capped). The server runs the enrollment verifier; burns the token's **`jti` (single use until `exp`)**; performs an **online userinfo check, fail closed** (rejects a revoked Clerk grant; [EVIDENCE] behaves so); looks up live membership; rate-limits per user and IP; creates the session; returns `{sessionId, accessCredential, refreshCredential, accessExpiresAt, sessionExpiresAt}`. Credentials are 256-bit random values with a fixed prefix, shown once, stored only as SHA-256 hashes. The Clerk token is then useless to app and thief.
3. **Use.** `Authorization: Bearer <accessCredential>`; route table selects the mobile verifier; `admit()` runs unchanged plus the session checks.
4. **Refresh.** `POST /api/mobile/refresh` with the refresh credential (section 6). Access credential 10 min [DECISION 5-15], idle expiry 14 days, **absolute lifetime 30 days**, then a fresh Clerk sign-in (re-proving membership and MFA).
5. **Disconnect.** Self: `POST /api/mobile/logout`. Other or all: `DELETE /api/mobile/sessions/:id`, `POST /api/mobile/sessions/revoke-all`, authorized by a web session or another live mobile session **of the same user** (a session id in a path is only honored if the record belongs to the caller's user). Operator: existing admin `disconnect` extended. Effect: record marked revoked and epoch bumped in one locked write.

### Sequence: enrollment
```
App            System browser     Clerk                Nexus
 | auth request (PKCE, resource=enrollAudience)|          |
 |--------------->|-- hosted sign-in, MFA ---->|           |
 |<-- redirect: code --------------------------|           |
 | POST /oauth/token (code+verifier) --------->|           |
 |<-- Clerk access token (24h JWT) ------------|           |
 | POST /api/mobile/enroll  Bearer <Clerk JWT> ----------->|
 |        verify iss/sig/time/aud=enroll/client allowlist/scope
 |        burn jti ; userinfo ok? ; member? ; rate limit
 |        create session under store lock (hashes only)
 |<-- 201 {sessionId, access, refresh, expiries}  (secrets shown once)
 | discard Clerk token; revoke Clerk refresh token if any
```
### Sequence: request and revoke
```
App                        Nexus (any process)                   Store (file + lock)
 | Bearer <access> -------->| route -> mobile verifier             |
 |                          | sha256 -> lookup ------------------->|
 |                          |<-- active? epoch? clientId? membershipId
 |                          | admit(): Clerk membership + role; compare membershipId
 |<-- 200 | 401 invalid_token / session_revoked | 503 unavailable
Web or other phone: DELETE /api/mobile/sessions/:id -> store: revoked=true, epoch++ (locked write)
Next request in ANY process sees revoked -> 401; streams close at next check; in-flight turns fail the epoch check.
```
### Sequence: refresh and reuse
```
App --R1--> Nexus: hash(R1)==current -> issue A2,R2; store current=hash(R2), prev=hash(R1), childUsed=false
App/thief --R1 again--> Nexus:
   hash(R1)==prev AND <15 s AND childUsed==false -> reissue A3,R3 (R2 dies; one live chain)  [lost-response retry]
   otherwise -> REVOKE SESSION (reuse detected), 401 session_revoked, audit event
```

## 6. Refresh-credential rules
- Single-use rotation; one live chain; stored `current` and `previous` hashes only.
- Lost-response tolerance: `previous` honored once, within 15 s, only if the child never called an API; otherwise reuse revokes the session [DECISION: 15 s or 0 s; 0 is stricter but forces more re-sign-ins on poor networks].
- Refresh requires the session active, not idle/absolute expired, and an unchanged membership id (live lookup). Refresh does not call Clerk, so a Clerk outage does not log phones out (requests still fail closed on membership).
- Access credential cannot refresh; refresh credential cannot call APIs; refresh responses `Cache-Control: no-store`.

## 7. Data model and storage
New separate file `mobile-sessions.json` beside the store, using the same lock and atomic-replace helpers (a corrupt mobile file cannot damage consent data), plus `enrollJti`:
```
session: { id (random 128-bit, public), userId, orgId, membershipId, clientId, scopes[],
           accessHash, accessExpiresAt, refreshCurrentHash, refreshPrevHash, prevValidUntil, childUsed,
           createdAt, lastRefreshAt, lastSeenAt (minute resolution), idleExpiresAt, absoluteExpiresAt,
           epoch, revokedAt|null, revokedReason (fixed code), deviceLabel (sanitized, display only) }
enrollJti: { jti -> expiresAt }   // pruned after exp
```
No credentials, Clerk tokens or claim values are stored; no IP addresses (rate counters in memory only). Revoked/expired sessions are pruned after 30 days. Restoring an old backup can **resurrect revoked sessions**; the restore runbook must raise a global `mobileEpochFloor` that invalidates everything older. Lookup is by hash (constant-time compare); `clientId`, scopes, org and membership **come from the record, never the request**.

## 8. Multi-process and multi-instance behavior
- **Several processes on one host sharing one data directory [CODE-supported]:** revocation is a locked write seen by every process at its next `read()`. No in-memory positive cache of session validity (it would break "immediate"); only memoization within a single request.
- **Several hosts:** the file store is **not** safe on a shared network filesystem. Multi-host needs a shared transactional store first; until then mobile sessions are single-host only, and that limit is stated rather than hidden.
- Cost per mobile request: one extra read and parse of the small sessions file plus one SHA-256; existing store read and Clerk membership lookup unchanged. Negligible at PoC scale; at higher volume the answer is an indexed store, not a cache.

## 9. Revocation guarantees and limitations
Guarantees (healthy single-host deployment):
- After a revoke write returns, **no later request** in any process authenticates with that session's credentials; open streams close on their next check, running turns fail the epoch check before the next write. Independent of the 24 h Clerk token.
- Reuse of a replaced refresh credential revokes the session; idle and absolute expiry are enforced server-side.
- A revoked **Clerk** token replayed before its 24 h expiry cannot reach any mobile route (they reject JWTs); at `/enroll` it fails the userinfo check and single-use `jti`.

Limitations:
- Anyone holding a valid unrevoked access credential can use it until revoked or the 10 minutes lapse.
- Revoking a Nexus session does not revoke the user's Clerk account or web sessions; Clerk-side revocation does not end a Nexus session (userinfo is used only at enrollment).
- An attacker who knows the user's Clerk credentials can enroll their own session (Clerk-account compromise, out of scope); it appears in the user's session list.
- No device binding in this design [DECISION: later phase, proof-of-possession would make stolen credentials unusable off-device].
- Backup restore can resurrect revoked sessions unless the epoch-floor step is followed.

## 10. Failure behavior (fail closed; never fail open)
| Condition | Behavior |
|---|---|
| Session store unavailable, lock timeout, corrupt file | **503** `unavailable` + `Retry-After`; request not processed; **not 401**, so the app keeps its credentials. Refresh and enroll also 503. No cached "last known good". |
| Clerk unavailable or membership lookup times out | existing `admit()` refusal (same timeout setting); app retries, keeps credentials; enrollment refuses; sessions are not revoked by an outage. |
| Revocation status cannot be established | refuse. |
| Credential unknown, malformed, expired, revoked | 401 `invalid_token` with `WWW-Authenticate: Bearer`; revoked/reuse adds `session_revoked` so the app wipes and shows sign-in. |
| Wrong credential type for the route | 401, fixed reason, no hint which check failed. |
| Insufficient role/channel | 403 `forbidden`. |

## 11. Membership, roles and organizations
- A session is bound to `userId`, `orgId` and **`membershipId`** captured at enrollment after a live lookup. Every request compares the live membership id; mismatch (removed, or removed and re-added) **permanently revokes** the session (`membership_changed`), mirroring consent grants. Multi-org users enroll per organization [VERIFY: Clerk `org_id` behavior for multi-org users; runs covered one org].
- **Role downgrade:** role is never in a token and `admit()` overwrites it from the Nexus store on every request [CODE], so it applies on the next request. Mobile is read/conversation only anyway.
- Removal during a stream or turn: existing membership watch and epoch logic close/cancel; the record is revoked on first observation.

## 12. Consent and approvals
- Mobile uses its own client id (`nexus-mobile`). **Consent stays separate per client:** a web grant does not enable the phone and the reverse; grants remain bound to client **and** membership id; operator egress/sharing switches and the instance lock apply identically and stay **off**. No cross-channel sharing is proposed; revision 1's shared-grant idea is withdrawn.
- A mobile session may grant or revoke consent only **for its own client id**, via an explicit in-app confirmation, never silently at enrollment [DECISION: or web-only grant at first].
- **No write or navigation tools for mobile.** Registry unchanged; mobile principals read/conversation only; `approvals`, destination writes and viewer tickets stay web-session-only until a human-approval flow is separately designed and approved. A test asserts no write/navigation registry tool is reachable with a mobile session.

## 13. API changes required (new and mobile-specific; nothing existing changes shape)
- `POST /api/mobile/enroll`, `/refresh`, `/logout`; `GET /api/mobile/sessions` (own: id, label, created, last seen, current flag); `DELETE /api/mobile/sessions/:id`; `POST /api/mobile/sessions/revoke-all`. Bodies are small allow-listed objects (unknown keys rejected, like the consent routes); responses never echo identity claims.
- Existing conversation/consent routes add the mobile verifier to their accepted set through the route table. Mobile requests get `channel: "app"`; `viaSession` stays **false** (only the web verifier may set it).
- Config, all default off: `mobile.enabled`, `clientIds`, `enrollAudience`, `scopes`, `accessTtl`, `idleTtl`, `absoluteTtl`, reserved client ids for the MCP guard.
- Audit events (fixed codes, no secrets): `mobile_enrolled`, `mobile_refreshed`, `mobile_revoked{reason}`, `mobile_reuse_detected`, `mobile_enroll_rejected{reason}`.
- `/mcp`: only the reserved-set guard is added.

## 14. Remaining Clerk verification (separate approval needed; none done)
1. Does omitting `offline_access` yield no Clerk refresh token? If one is issued, can the phone revoke it right after enrollment (live refresh-token revoke is unverified)?
2. userinfo: required scopes, rate limits, availability, and whether it distinguishes 401 revoked from 5xx.
3. Can a mobile-client token with the **MCP audience** be obtained at authorization? (Assumed yes; the reserved-set guard makes it harmless, but it is untested.)
4. A real token with **no audience**, and a real token from a **second client** (so far only synthetic or logic tests).
5. `org_id` / `granted_orgs` for multi-organization users.
6. Android App Links / iOS Universal Links on a controlled domain; acceptability of `scheme://` fallback.
7. Whether the access-token lifetime can be shortened (narrows the enrollment replay window; irrelevant to revocation here).
8. Live production-path verification (SDK key fetching with a real secret key) and live membership/role lookup; both only run offline so far.

## 15. Migration plan (each phase needs its own approval; none started)
0. Approve this design; run the gating Clerk checks (14: 1, 2, 3, 5).
1. Backend, default-off: route-to-verifier table; mobile session store and verifier; MCP reserved-set guard; enrollment verifier; config. Existing suite green and unchanged.
2. Endpoints: enroll, refresh, logout, list/revoke; admin disconnect extension; audit events.
3. Enable the mobile verifier on conversation/consent routes only; web-only list enforced by test.
4. Flutter client (`mobile`, separate task): AppAuth, secure storage for the two Nexus credentials, single-flight refresh, 503-vs-401 handling, device list UI.
5. Pre-production: negative/penetration-style tests, log audit, backup/restore and lost-device runbooks, documented single-host limit.
Web and MCP impact: none beyond the guard; every existing verifier and test stays unchanged.

## 16. Required threat scenarios
| Scenario | Outcome |
|---|---|
| Stolen access token | Revoke the session: dead next request in every process; otherwise dies within 10 min. |
| Stolen refresh token | Thief rotates; the app's next refresh presents a replaced credential: reuse detected, **session revoked**, user re-signs in. Exposure window ends at first legitimate refresh or revoke. |
| Refresh-token reuse | Revokes the session (except the single lost-response retry rule). |
| Device lost or compromised | Disconnect it from web or another phone, or revoke-all; immediate. Clerk web sessions are separate. |
| User disconnects one or all | per-session or revoke-all, plus `setRevoked(user, mobile client)` for everything. |
| Organization membership removed | membership comparison fails next request: refused, session revoked. |
| Role downgraded | role from the Nexus store next request; mobile has no write capability. |
| Clerk unavailable | existing sessions refused at membership lookup (fail closed), none revoked; enrollment refuses. |
| Nexus session store unavailable | 503 fail closed; phone keeps credentials. |
| Mobile-client token used against MCP | rejected by reserved-set guard (client id) and audience mismatch; mobile routes accept no JWTs. |
| MCP-client token used against mobile API | rejected: mobile routes accept only Nexus opaque credentials; at `/enroll` audience and client allowlist reject it. |
| Revoked Clerk token replayed before 24 h expiry | cannot reach any mobile route; at enroll fails userinfo and `jti` single use. |
| Revoked mobile credential replayed | 401 (hash lookup sees revoked), regardless of the 10-minute expiry. |

## 17. Security acceptance tests (synthetic keys and members, like the existing suite)
Cross-surface matrix, each cell asserted for accept or reject: credentials {web session JWT, MCP JWT with MCP audience, mobile-client JWT with MCP audience, mobile-client JWT with enroll audience, MCP-client JWT with enroll audience, opaque mobile access, opaque mobile refresh, forged/unknown} x routes {web `/api`, mobile `/api`, `/api/mobile/enroll`, `/api/mobile/refresh`, `/mcp`}; only the intended pairs succeed.
1. Enrollment verifier independently rejects bad signature, wrong issuer, wrong or missing audience, expired, not-yet-valid, missing `exp`/`iat`/`jti`, missing scope, client not in allowlist, opaque token.
2. `/mcp` rejects mobile and web client ids even with the MCP audience; existing MCP clients with arbitrary ids still pass (golden regression).
3. Client id, org, role and user supplied in headers/bodies/query or via `typ` are ignored (property test); `viaSession` set only by the web verifier.
4. Enrollment: `jti` single use; userinfo failure, 5xx or timeout refuses; membership absent refuses; rate limit enforced; secrets shown once; storage holds only hashes (scan the file for the credential strings).
5. Revoke: next request in a **second server process** on the same data directory is refused; stream closes; running turn aborts before its next write; revoke-all; admin disconnect.
6. Refresh: rotation; reuse revokes; retry only when the child is unused and within 15 s; access cannot refresh and refresh cannot call APIs; idle and absolute expiry.
7. Membership removed, removed and re-added (new id), role downgrade, each during a request, a stream and a turn.
8. Fault injection: store unavailable (lock timeout, corrupt file, read-only dir) gives 503 with no processing; Clerk down gives refusal with no revocation; no fail-open path on any dependency.
9. Backup restore with `mobileEpochFloor` invalidates older sessions.
10. No credential, Clerk token, `Authorization` header or claim value in logs, errors or audit records (log scan after a full flow).
11. Consent separation: web grant does not enable mobile and vice versa; egress/sharing still off; no write/navigation tool reachable; registry golden file unchanged.
12. Full existing suite unchanged and green in five consecutive runs; flaky tests reported honestly.

## 18. Decisions needed from you
1. Approve the Nexus-session architecture (section 2) over Clerk-token-only options, accepting new credentials and the single-host limit.
2. Lifetimes: access 10 min, idle 14 d, absolute 30 d; refresh retry window 15 s or 0.
3. MCP guard as reserved-set denylist (default) or strict allowlist (optional).
4. Consent grant from the phone, or web-only at first.
5. Device binding (proof of possession) now or later.
6. Which section-14 Clerk checks to authorize first.

---

# Appendix: revision 1 (historical)
Superseded by revision 2: the Option B recommendation (Clerk access token as the per-request mobile credential), 3.3 (verifier chosen by audience), 3.5 shared-consent proposal, 3.6 per-device revocation via a grant id claim (**no such claim exists** [EVIDENCE]), section 5 lifecycle (24 h access token observed, not 15 min), the "Stolen access token" row of section 8, and the migration and test lists (replaced by sections 15 and 17). The rest remains background.

## Revision 1 text (as originally written)

Status: **proposal. No code, configuration or Clerk setting was changed.** Items marked **[VERIFY]** are statements about Clerk behavior
that this design relies on and that have NOT been checked against the real Clerk instance (that needs a real sign-in, which requires
separate approval). Where a [VERIFY] fails, the fallback in section 2.4 applies.

## 1. Current-state assessment

What exists (read from `src/auth.mjs`, `src/authz.mjs`, `src/app.mjs`, `src/consent.mjs`, `src/config.mjs`, `src/store.mjs`):

| Concern | Today |
|---|---|
| Two verifiers | `createVerifier` (OAuth **access** tokens, header `typ: at+jwt`, must carry `aud` = the MCP resource, issuer pinned, scopes, `client_id`) and `createSessionVerifier` (Clerk **browser session** tokens, `typ: JWT`). |
| Which one runs | `app.mjs`: on `/api/*`, a token whose header `typ` is `JWT` goes to the session verifier; everything else (and all of `/mcp`) goes to the OAuth verifier. The routing key is an **unsigned header field**; it only selects a verifier, each of which then verifies the signature itself. |
| Session verifier rules | Signature/expiry/nbf by Clerk's SDK; `iss` pinned; **`azp` must equal the web origin**; no `aud`; must have `sid` and `sub`; `sts != pending`, no `act` (impersonation) claim. Principal is built **only from verified claims**: `clientId` is hard-coded `"nexus-web"`, scopes hard-coded `[read]`, `viaSession: true`. |
| Org identity | `orgId` from the token (`o.id`/`org_id`) is only a snapshot. `admit()` asks Clerk for **current membership on every request** (bounded, cancellable lookup), fails closed, overwrites `role` from Nexus' own store and `membershipId` from the lookup. A client can bring neither. |
| Revocation | `store.isRevoked(userId, clientId)` + `connectionEpoch`, checked in `admit()` and again under the store lock for writes. Consent grants are bound to client **and** membership ID; chat consent is fixed to client `nexus-web` (`CHAT_CLIENT`). |
| API gate | Every `/api/*` route requires `viaSession === true` (`allowedChat`, destinations, consent). `/mcp` tokens are refused on `/api`. Consent grant/revoke and "approvals" additionally need a browser session; approvals also require an `Origin` header equal to the host. |
| Tests | `auth.test.mjs` (signature, issuer, audience, expiry, nbf, typ), `session.test.mjs`, `membership.test.mjs`, `isolation-*.test.mjs`, `chat*.test.mjs`, `mobile-conversation.test.mjs` (401 expired/missing, 404 other tenant, 403 viewer). |

**Why the browser flow cannot simply be reused by a native app**
1. `azp == web origin` is a browser-specific check. A native app has no origin. Clerk puts `azp` only when the token request carries an `Origin` **[VERIFY]**. Making the phone send the web origin would mean the backend accepts *anything claiming* that origin; the check would stop meaning anything. Not acceptable.
2. The session verifier hard-codes `clientId: "nexus-web"`. A phone would share revocation, audit and consent identity with every browser.
3. Browser session tokens are short-lived (about a minute) and are refreshed by Clerk's cookie/`getToken()` machinery. A native app needs its own refresh mechanism and secure storage.
4. `approvals` require an `Origin` header (CSRF defense for cookie-less bearer use is moot on native; the rule must not be loosened for web).
5. The OAuth path already exists and is hardened, but its tokens are deliberately **refused** on `/api` (`viaSession !== true` → 403), and its audience is the MCP resource, so an MCP token must never become an app token.

Weaknesses / assumptions found while reading (none changed):
- The verifier choice keys on the unsigned `typ` header. Safe today because each verifier fully verifies; keep that property (never let `typ` skip a check).
- The `/api` write path still holds the store lock during a bounded membership lookup (reported earlier); unchanged by this design.
- `requestMembershipTimeoutMs` is not readable from config.json (reported earlier).
- Clerk session/access tokens are bearer tokens: once stolen they work until expiry. Membership and Nexus-side revocation are re-checked per request, but a stolen token of a *still-valid member* is only stopped by (a) Nexus-side disconnect, (b) Clerk-side revocation + expiry.

## 2. Options compared

### Option A: Clerk native session token + a dedicated mobile session verifier
The app signs in with a Clerk native SDK (Android/iOS; for Flutter this means a community or custom bridge **[VERIFY maturity]**). It sends the Clerk session JWT. A new verifier checks signature, `iss`, `exp/nbf`, `sid`, `sub`, and that `azp` is **absent or equals a registered native identifier** (not the web origin).
- Security: same Clerk guarantees as web; no PKCE/system-browser step; `azp` is weak or absent for native, so the "which client is this" question is answered only by convention. Session tokens carry no audience, so they are valid for *any* Clerk-integrated service of that instance (confused-deputy risk).
- Backend: new verifier, new principal flag, per-device identity impossible without extra mechanism.
- Android/iOS: depends on a Flutter Clerk SDK; token storage is the SDK's.
- Refresh/revocation: SDK refreshes (~1 min tokens); revoking the Clerk session (Backend API) ends access within ≈1 min. Good revocation latency.
- Operational: lowest backend change, highest dependency risk.
- Clerk identity model: yes.

### Option B (recommended): OAuth 2.1 Authorization Code + PKCE through the system browser, Clerk as authorization server, distinct audience
This is RFC 8252 "OAuth for native apps": the app opens the system browser (Android Custom Tabs / iOS ASWebAuthenticationSession) via **AppAuth** (`flutter_appauth` wraps AppAuth-Android/iOS), the user signs in at Clerk (the app never sees a password), and Clerk redirects back with a code; the app exchanges code+PKCE verifier for an access token and a rotating refresh token. Redirect URIs are claimed HTTPS links (Android App Links / iOS Universal Links) **[VERIFY Clerk allows these for a public client]**.
- Security: no credentials in the app; PKCE defeats code interception; tokens are `at+jwt` with `aud`, `iss`, `client_id`, scopes. A **separate audience** (the Nexus app API resource, e.g. `<origin>/api`) means an MCP token (audience `/mcp`) can never call `/api`, and an app token can never call `/mcp`. The existing `createVerifier` already enforces typ, iss, aud, exp/nbf, scope and client_id; the mobile verifier is a thin variant (different audience, different principal flag). The OAuth `client_id` is a real, registered, **server-derived** client identity: per-client consent and revocation work as they already do for MCP clients.
- Backend: new `createAppVerifier` (copy of the MCP verifier's checks, audience = app API resource, `typ at+jwt`), a principal flag (see 3.3), `allowedChat`/consent/destination gates accept the app channel (read + conversations only at first), routing by audience (not by unsigned header alone).
- Android/iOS: AppAuth is the established, audited library; secure token storage is Keystore / Keychain (section 7).
- Refresh/revocation: short access token (target ≤ 15 min, Clerk-configured **[VERIFY]**), rotating refresh token with reuse detection **[VERIFY]**; revoking the grant/Clerk session ends refresh; the access token lives until its `exp`, so Nexus-side `setRevoked` (instant) covers the gap.
- Operational: needs an OAuth application registered in Clerk for the mobile client and the audience/resource set up **[VERIFY]**; this is a Clerk configuration change that needs approval.
- Clerk identity model: yes (same users, same organizations, same membership lookup).

### Option C: Nexus-issued device session after a one-time Clerk sign-in (token exchange)
The backend verifies a Clerk token once, then issues its **own** opaque, server-side, per-device session (random secret, hashed at rest), with its own refresh/expiry.
- Security: instant revocation, per-device list, device binding possible. But it is a **new credential system Nexus must secure forever** (generation, storage, rotation, reuse detection, rate limits, backup/restore). The task forbids inventing custom credential systems unless needed.
- Backend: largest change (store schema, endpoints, lifecycle). Mobile still needs a way to obtain the first Clerk token, i.e. A or B anyway.
- Clerk model: only as bootstrap. Highest operational cost.

### Option D: spoof the web origin or reuse the browser verifier unchanged
Rejected. It silently disables the `azp` check, shares the `nexus-web` identity, and gives a native app a credential class designed for cookies.

### Recommendation: B, with a gate and a fallback
B reuses the most hardened code path (audience-bound access tokens, server-derived client identity), uses an established standard and library, keeps credentials out of the app, and fits the existing consent/revocation keyed on `userId|clientId`. If the [VERIFY] items on Clerk (public-client PKCE with app-link redirects, custom audience, refresh rotation) fail in a real dev-instance check, the fallback is **A**, which needs only the verifier and flag work described below. C is held back as a later addition for per-device management if Clerk cannot supply per-grant identifiers.

## 3. Proposed architecture (Option B)

### 3.1 Components
Flutter app (AppAuth) ⇄ system browser ⇄ Clerk (authorization server) ; Flutter app → Nexus backend (`/api/*`, Bearer app access token) ; Nexus backend → Clerk Backend API (membership lookup, optional session/grant revocation) ; Nexus backend → provider adapter (server-side only, consent-gated). The phone never talks to a provider, never receives a provider credential, and never holds dashboard data beyond what a conversation view returns at that moment (nothing is persisted; section 7).

### 3.2 Sign-in
1. The user taps Sign in. AppAuth builds an authorization request: `response_type=code`, `client_id=<nexus mobile client>`, PKCE `S256` challenge, `state`, `nonce`, `resource=<app API audience>`, scopes (`openid`-class identity scope **[VERIFY]**, `nexus:dashboards.read`, `user:org:read`), redirect to an HTTPS app link.
2. The system browser shows Clerk's hosted sign-in (password, social, MFA are Clerk's; Nexus implements none). Organization selection is done by Clerk if the user belongs to several.
3. Clerk redirects with `code`+`state`; AppAuth verifies `state`, exchanges the code with the PKCE verifier at the token endpoint, receives access token (+ refresh token, + ID token).
4. The app stores the refresh token in Keystore/Keychain-backed storage and keeps the access token in memory only.

### 3.3 What the backend does on every request
1. Select the verifier by the **verified-after-selection** rule: a token with `typ at+jwt` and a decoded `aud` equal to the app API resource goes to `createAppVerifier`; audience equal to the MCP resource goes to `createVerifier`; anything else is refused. The unsigned header and unverified `aud` only *select* a verifier; the verifier re-checks everything (so a forged selector fails closed).
2. `createAppVerifier` checks: signature (Clerk keys), `typ=at+jwt`, `iss` pinned, **`aud` contains the app API resource exactly** (not the MCP one), `exp`/`nbf`, `sub`, `client_id` ∈ {registered mobile client ids} (an allowlist in config, not in the token), scopes ⊆ the app's allowed set (read only to start; write scope never requested by the mobile client in phase 1). It returns a principal `{ userId: sub, clientId: <verified client_id>, scopes, orgId: <verified org claim>, channel: "app" }`. **`channel` is set only by this verifier**, exactly like `viaSession` today. Nothing the app sends in headers or bodies (user, org, role, device name) is ever read as identity.
3. `admit()` (unchanged) then confirms **current membership** with Clerk, rejects `isRevoked(userId, clientId)`, overwrites `role` and `membershipId`. Default-deny remains: a principal without `channel` is refused on every `/api` route.
4. Gates: `allowedChat`, consent routes and conversation routes accept `viaSession === true` **or** `channel === "app"`; `approvals` stay web-only until a mobile approval design exists. Tenant isolation checks (`doc.orgId`/`doc.ownerId` against the verified actor) are unchanged and run after the verifier.
5. Everything downstream (turn engine, bridge, registry, consent guard, minimization) is channel-agnostic; no tool authorization is added.

### 3.4 How browser and mobile clients are told apart
By **server-verified facts**, never by a claimed header: web = Clerk session token (`typ JWT`, `azp = web origin`, `viaSession`); app = OAuth access token (`typ at+jwt`, `aud = app API`, `client_id` allowlisted, `channel "app"`). `User-Agent`/`X-Client` headers may be logged as labels only (through `log-safe`) and are never used for decisions.

### 3.5 Relationship to consent and client identity
- **Chat consent** (the person lets Nexus send conversation content to the provider) stays a decision of the *person* about *provider + organization*. Today it is stored under client `nexus-web`. Proposal: introduce one stable "Nexus assistant" consent identity shared by web and app, so that revoking in either place revokes everywhere, and a phone cannot hold a grant the web UI does not show. This needs an explicit approval (it changes what `CHAT_CLIENT` means); the safe default if not approved is a **separate** grant per channel (`nexus-web`, `nexus-app`), which is stricter.
- **Granting/revoking** consent from the app is allowed only for a verified `channel "app"` principal whose current membership is confirmed; grants stay bound to client **and membership ID**, so removing and re-adding a person never revives anything. No tool, model output or provider text can reach the consent routes.
- **Egress and sharing switches** remain operator-controlled and off by default; mobile adds no path around `consent.chatTurn`, the secret screen or `minimizeResult`. The operator switch and instance lock gates apply identically.
- **Client registration/revocation**: the mobile `client_id` is a registered OAuth client; `setRevoked(userId, clientId)` disconnects every device of that user on that client instantly (epoch bump also stops in-flight writes).

### 3.6 Multiple devices and lost devices
- Each device holds its own refresh token (its own grant). Signing in on a second phone does not invalidate the first.
- **Per-device disconnect requires a per-grant identifier.** If Clerk's access token carries one (a session/grant/`jti`-style claim) **[VERIFY]**, Nexus keeps a small non-secret device record `{userId, orgId, grantId, createdAt, lastSeen, label}` (label only from the verified token or from a user-entered name, never trusted for authorization) and a revoked-grants list consulted by `admit()`. If not, the supported behavior is "disconnect all my phones" via `setRevoked(userId, "<mobile client>")` plus revoking the Clerk grants/sessions through the Backend API; per-device is deferred to Option C.
- **Lost device:** from the web app (or another phone) the person triggers "disconnect this device / all phones": Nexus sets the revocation (instant for all Nexus calls, including open streams, which re-admit every 20 s, and in-flight turns, which re-check) and asks Clerk to revoke the grant/session (stops refresh). Remaining exposure window: none for Nexus data once `setRevoked` is written; Clerk access token validity matters only to other Clerk-protected services.
- An administrator removing the person from the organization ends access via the per-request membership check, as today.

## 4. Authentication sequence

```
User        Flutter app (AppAuth)     System browser        Clerk (AS)             Nexus backend
 |  tap sign in |                          |                    |                        |
 |------------->| build auth request       |                    |                        |
 |              | (PKCE S256, state, nonce, resource=app API)   |                        |
 |              |------------------------->| GET /authorize     |                        |
 |              |                          |------------------->|                        |
 |<--------------------------- hosted sign-in, MFA, org choice (Clerk; Nexus sees nothing) |
 |              |                          |<-- redirect: app link ?code&state             |
 |              |<-------------------------| (OS hands link to app)                       |
 |              | verify state; POST /token (code + PKCE verifier)                          |
 |              |------------------------------------------->|                            |
 |              |<-- access token (at+jwt, short), refresh token (rotating)                |
 |              | store refresh token in Keystore/Keychain; access token in memory only    |
 |              | GET /api/conversations   Authorization: Bearer <access>                  |
 |              |-------------------------------------------------------------------->    |
 |              |                          |                    | verify sig/iss/aud/exp/ |
 |              |                          |                    | client_id; derive      |
 |              |                          |                    | user+org+channel       |
 |              |                          |                    |<-- membership lookup --|
 |              |                          |                    |--- current member? -->|
 |              |                          |                    | admit(): revoked? role |
 |              |<-- 200 / 401 invalid_token / 403 forbidden / 404 not_found --------------|
 |              | on 401: refresh once (POST /token grant_type=refresh_token), retry once  |
 |              | on refresh failure: clear stored tokens, show sign-in                    |
```

## 5. Token lifecycle and revocation

| Token | Lifetime (target, **[VERIFY]** against Clerk limits) | Storage on phone | Used for |
|---|---|---|---|
| Authorization code | seconds, single use, PKCE-bound | never stored | exchange |
| Access token (`at+jwt`) | ≤ 15 min | memory only | `Authorization: Bearer` to Nexus |
| Refresh token | rotating, bounded absolute lifetime (e.g. 30 days), reuse detection | Android Keystore-backed encrypted storage / iOS Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`), excluded from backups | obtain new access token |
| ID token | short | not stored beyond sign-in | display only; **never** sent to Nexus as identity |

Behavior: expired access → `401 invalid_token` with `WWW-Authenticate: Bearer` (existing contract) → one refresh → one retry. Refresh rejected (revoked, rotated twice, user removed) → wipe local tokens, require sign-in. Stream (`/events`) closes `renew` before expiry and `not_authorized` on loss of access, as in the existing contract.
Revocation order of effect: (1) Nexus `setRevoked`/membership removal: next request, next 20 s stream beat, next turn step; (2) Clerk grant/session revoke: next refresh; (3) access-token expiry: bounds any Clerk-only exposure. Credentials, refresh tokens and authorization codes must never be logged: the verifier logs only fixed reason strings (as today), the app must not log requests/responses with headers, and crash reporters must scrub `Authorization`.

## 6. API contract implications
- **No new conversation routes.** `/api/conversations*` and `/api/consent*` are reused as documented in `MOBILE-CONVERSATION-CONTRACT.md`; only the accepted credential changes. Principal channel is not exposed in bodies.
- 401 `invalid_token` for missing/expired/wrong-audience/unregistered-client tokens; 403 `forbidden` for role/channel violations; 404 `not_found` for other tenants. Error codes remain `^[a-z_]{1,40}$`.
- Web-only until separately designed: `approvals` (needs `Origin` + session), destination write routes, viewer tickets.
- Discovery (optional, later): the app needs the authorization-server issuer, client id, scopes and API audience. These are public configuration shipped in the app or served by an unauthenticated metadata route; they contain no secrets.
- `/mcp` unchanged: still audience = MCP resource, still refuses app tokens.

## 7. Android and iOS responsibilities
Common: AppAuth via the system browser only (never an embedded WebView for sign-in); PKCE S256; verify `state`/`nonce`; refresh with rotation, single in-flight refresh; keep access token in memory; never log tokens; scrub `Authorization` in crash/analytics tooling; no tokens in preferences, files, URLs, clipboard, screenshots (secure flag), or backups; clear everything on sign-out and on refresh failure; certificate validation on (consider pinning only with an operational rotation plan); do not cache conversation content to disk beyond what the OS keeps for the visible screen (decision needed, see 10); never hold a provider key or dashboard source credential.
- **Android:** App Links (verified `assetlinks.json`) for the redirect; Custom Tabs; tokens in `EncryptedSharedPreferences`/Keystore (StrongBox where available) — *not* plain `SharedPreferences`; `android:allowBackup="false"` or exclude the token store; `FLAG_SECURE` on conversation screens; Play Integrity is optional hardening, not an identity input.
- **iOS:** Universal Links; `ASWebAuthenticationSession`; Keychain with `ThisDeviceOnly` accessibility; no iCloud Keychain sync of the refresh token; background snapshot masking.
- Flutter: `flutter_appauth` for the flow; `flutter_secure_storage` (Keystore/Keychain) for the refresh token only; confirm its Android backend is the Keystore-backed implementation **[VERIFY]**.

## 8. Threat model and mitigations

| Threat | Mitigation |
|---|---|
| Stolen access token | ≤15 min life; per-request membership + revocation check; Nexus-side instant disconnect; memory-only storage. |
| Stolen refresh token | Keystore/Keychain, device-only; rotation with reuse detection **[VERIFY]**; Clerk-side revoke; lost-device flow. |
| Authorization code interception / malicious app claiming the redirect | PKCE S256, verified app links (not custom schemes), `state`. |
| Phishing / embedded credential capture | System browser only, no password entry in the app. |
| Token for another audience reused (MCP token on `/api`, session token on `/api` app path) | Separate audience per surface, enforced exactly; verifier-per-audience; MCP verifier refuses app audience and vice versa. |
| Client lies about user/org/role/device | Identity only from verified claims; role and membership from Nexus store/Clerk; bodies and headers never trusted; allowlisted `client_id`. |
| Cross-tenant access | Unchanged per-request actor, `doc.orgId/ownerId` checks, 404 for others; tests extended to the app channel. |
| Removed member keeps using a token | Per-request Clerk membership lookup, fail closed; stream and turn re-checks. |
| Replay/rate abuse | Existing 20 msg/min limit, stream cap 8, bounded lookups; add per-client token-failure logging by fixed codes. |
| Provider data exposure via phone | Provider calls are server-side only; consent, secret screen, minimization unchanged; phone gets only conversation views. |
| Consent bypass from mobile | Grant/revoke only for verified `channel "app"` or web session with current membership; bound to membership ID; operator switch and lock unchanged. |
| Token leakage in logs/crash reports | Fixed-string reasons only; scrub rules; log-safe client labels. |
| Confused deputy via Clerk session tokens (Option A) | Avoided by using audience-bound OAuth tokens (Option B). |
| Rooted/jailbroken device | Out of scope for identity; Keystore/Keychain best-effort; remote disconnect available. |

## 9. Migration plan from the browser-only verifier
Phases (each needs its own approval; none is started):
0. **Decisions + Clerk check (needs approval):** confirm [VERIFY] items on a development instance with a test user; register the mobile OAuth client and API audience there. No production change.
1. **Backend, behind a default-off setting:** add `createAppVerifier`, the `channel` flag, audience-based selection, config for allowlisted client ids and the app audience. Web verifier, `/mcp` and all existing tests untouched and still passing; app path off unless configured.
2. **Authorization gates:** extend `allowedChat`/consent route gates to `channel "app"` (read/conversations only); keep approvals and destination writes web-only; decide the consent-identity question (3.5).
3. **Revocation features:** disconnect endpoint(s) for "this/all phones" using the existing `setRevoked` + Clerk revoke; optional device records.
4. **Mobile client work** (in `mobile`, separate task): AppAuth integration, secure storage, refresh handling, conversation UI.
5. **Pre-production review:** threat-model re-check, penetration-style negative tests, logging audit, operator runbook for lost devices.
Web flow impact: **none required.** The two verifiers coexist: web = session token + origin; app = access token + audience + client id; MCP = access token + MCP audience. Selection is by token type and audience; each verifier fails closed on anything else.

## 10. Required tests and security acceptance criteria
Tests (synthetic keys and members only, like the existing suite):
1. App verifier accepts a valid synthetic app token and builds the principal only from verified claims (user, org, client, scopes, `channel`).
2. Rejects: bad signature, wrong issuer, wrong/missing audience (including the MCP audience and the web azp case), expired, not-yet-valid, missing `exp`, unregistered `client_id`, wrong `typ`, opaque tokens, extra/unknown scopes beyond the allowlist, tokens carrying impersonation (`act`).
3. A browser session token and an MCP token never authenticate as an app principal, and an app token never authenticates on `/mcp` or as a web session (`viaSession` stays false).
4. Client-supplied `userId`, `orgId`, role, `clientId` in headers/bodies/query are ignored (property test).
5. Cross-tenant: app principal of org A gets 404 for org B's conversations on read, send, cancel, stream, delete, and nothing from org B's tools; same matrix as web.
6. Membership removal (during a request, a stream, and an active turn) stops access; removal then re-adding does not revive a consent grant.
7. `setRevoked` blocks the next request, closes streams, aborts in-flight turns; epoch prevents in-flight writes.
8. Expiry: expired token → 401 with challenge; stream closes `renew`; running turn follows the grace rules.
9. Consent: no grant → nothing sent; grant bound to membership ID; app cannot approve actions; operator switch off stops replies; consent identity decision covered both ways.
10. Logging: no token, refresh token, code, `Authorization` header or claim values in any log line, error body or audit record (scan logs after a full flow, including failure paths).
11. Web flow regression: complete existing suite unchanged and green; `viaSession` only ever set by `createSessionVerifier`.
12. No write tool and no egress enablement reachable via the app channel; registry unchanged.
Acceptance criteria: all of the above green in five consecutive full-suite runs (flaky tests reported honestly); no change to default-deny; no new place that reads identity from client input; the app path disabled by default; documented rollback (turn the setting off).

## 11. Unresolved decisions and dependencies
Needs your approval/decision before implementation:
1. **Choose B (recommended) vs fallback A**, after the Clerk verification in phase 0 (a real dev-instance sign-in with a test user; separate approval; no production data).
2. **Clerk capabilities to verify:** OAuth public client with PKCE and HTTPS app-link redirects; custom resource/audience on access tokens; access-token lifetime control; refresh-token rotation and reuse detection; presence of a per-grant/session identifier in the access token; the exact org claim name; revocation API for grants/sessions.
3. **Consent identity:** one shared "Nexus assistant" grant for web+app, or a separate grant per channel (stricter default).
4. **Per-device vs all-devices disconnect** in the first release.
5. **Offline/caching policy** on the phone (recommended: none persisted; refresh-token only).
6. **Approvals on mobile** (confirmation of actions) design: out of scope here, blocks any navigation-type tool on mobile.
7. **Android-first release dependencies:** App Links domain ownership (`assetlinks.json`), Flutter package choices and their security review, certificate-pinning policy.
8. Config/Clerk changes and any code changes: none made; each requires explicit approval.
