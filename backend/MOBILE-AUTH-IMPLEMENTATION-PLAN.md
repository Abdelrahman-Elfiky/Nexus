# Mobile-owned Nexus sessions: implementation plan (PLAN ONLY, nothing started)

Basis: the approved decisions in `MOBILE-AUTH-ARCHITECTURE.md` section R3.0 (revision 3). **Coding needs a separate approval from the owner.** This plan changes no source, installs nothing, touches no Clerk setting, connects no Claude/Anthropic, keeps egress and sharing disabled, and commits or pushes nothing.

## 1. Existing uncommitted work that must be preserved
Everything below is uncommitted and **must survive every milestone**. No `git checkout`, `restore`, `stash`, `reset` or `clean` on any of it; milestones add code in **new files** wherever possible, and edits to files already modified (marked *) are small and additive.
| Item | What it is |
|---|---|
| `src/app.mjs`*, `src/authz.mjs`*, `src/bridge.mjs`*, `src/config.mjs`*, `src/consent.mjs`*, `src/content.mjs`*, `src/tools.mjs`* | registry migration: tools, needs and filtering derived from the single registry; consent verifies the egress table against it at load |
| `test/egress-policy.test.mjs`* | one assertion changed from a source-text match to a value check |
| `src/tool-registry.mjs`, `test/tool-registry.test.mjs`, `test/fixtures/tool-golden.json`, `test/mcp-equivalence.test.mjs`, `test/claude-integration.test.mjs`, `test/mobile-conversation.test.mjs`, `integration/` | registry, MCP end-to-end, Claude integration preparation, mobile conversation contract tests |
| `MCP-FOUNDATION.md`, `CLAUDE-MCP-INTEGRATION.md`, `MOBILE-CONVERSATION-CONTRACT.md`, `MOBILE-AUTH-ARCHITECTURE.md`, `MOBILE-AUTH-IMPLEMENTATION-PLAN.md`, `CLERK-MOBILE-OAUTH-VERIFICATION.md`, `CLERK-MOBILE-OAUTH-TEST-RESULTS.md` | design and evidence documents |
Also untouched: `data/store.json` (hash begins `c5c6adcc`), `.state/test-mMdUbi`, any `.claude-profile`, the other projects. **Request to the owner (not done by me):** commit the registry/MCP work above as its own commit before milestone M1, so every mobile-auth diff is reviewable on its own and rollback is a clean `git revert`. Until then each milestone's diff is reviewed against the current working tree.
Baseline numbers to compare against: full suite 455 tests (`node --test test/*.test.mjs`); known flaky tests `isolation-lifecycle` "concurrent writes by B while A reads" and `anthropic-integration` under load are reported honestly if they fail, never counted as green.

## 2. Milestones
Every milestone ends with: all milestone tests green; the full suite green five consecutive runs (flakes reported); `git diff --check` clean; no change to `data/store.json`; no `data/egress-switches.json`; no new dependency; the string "egress-policy" confined to its four allowed files; a short written report. A milestone is not complete until its security gate passes.

### M0: Baseline freeze (no code)
- Do: record the full-suite result and the route list; confirm preserved-work inventory.
- Tests: full suite five runs; record failures (flakes) as the baseline.
- Gate: baseline report. Rollback: none needed.

### M1: Route regression baseline (tests only; **must be green on today's code before M2**)
- Dependency: M0.
- Do: new `test/route-matrix.test.mjs` plus golden file `test/fixtures/route-matrix.json`: every existing route (static assets, `/view/<ticket>`, both `/.well-known` routes, `/mcp`, `/api/destinations*`, `/api/groups*`, view-ticket issue, `/api/conversations*` including SSE events and approvals, `/api/consent*`, `/api/session*`, other `GET /api/*`, unknown paths) against every credential kind (none, garbage, browser session JWT, valid OAuth JWT for MCP, OAuth JWT with wrong audience, expired, forged signature, wrong issuer), recording status and error code, with a viewer and an editor where roles matter. Also a verifier-selection test pinning that today's behavior is what the golden file says.
- Required tests: the matrix test itself; existing `session`, `auth`, `isolation-api`, `isolation-mcp`, `mcp`, `chat-security`, `consent`, `permissions` suites unchanged and green.
- Gate: the golden file is reviewed by the owner; only then may M2 change behavior. Rollback: tests only, delete the new files.

### M2: Fixed route-to-verifier mapping (the only milestone that changes existing authentication behavior)
- Dependency: M1 merged.
- Do: replace `isSessionToken`-based selection in the `/api/*` dispatch with a fixed table (web `/api/*` = session verifier only; `/mcp` = MCP verifier only). Keep `isSessionToken` only if still used by the session verifier itself. No mobile code yet.
- Intended behavior change, exactly one class: a credential that is not a valid browser session, presented to a web `/api/*` route, returns **401 `invalid_token`** (was 403 for a valid OAuth token). The matrix test diff must show **only** those cells and nothing else; the known assertion to update is `test/isolation-api.test.mjs:103` (`s.oauth(A)` now 401) plus any others the M1 diff reports. Every update is listed in the report.
- Required tests: M1 matrix with exactly the reviewed diff; `/mcp` behavior byte-identical for valid and invalid MCP tokens; new test that no dispatch code reads a JWT header or claim to choose a verifier (static check on the dispatcher); the full existing suite.
- Gate: owner reviews the diff of the matrix golden file. Rollback: `git revert` of the M2 commit (or restoring the dispatcher block) restores the old selection; M1 proves the restoration.

### M3: Mobile session core, storage and deployment safeguards (no routes, no verifier wiring)
- Dependency: M0 (independent of M2). New modules only: `src/mobile-sessions.mjs` (records, credentials, hashing, state machine, enrollment jti and caps, floor, witness, directory fsync) and config keys (`mobile.enabled` default **false**, `singleHostAcknowledged`, limits from the approved list) added additively to `src/config.mjs`.
- Required tests: state-machine table tests (every transition in R3.2.3); strict rotation and all 16 retired-credential reuses revoke, 17th and unknown secrets change nothing; credentials never stored (scan the file for secrets); enrollment atomicity (same `jti` from two processes), caps and hourly rate computed from persisted records across processes; crash injection before, during and after the write; pending-activation expiry; idle and absolute expiry; epoch floor raise, no lowering; witness mismatch disables mobile with 503; missing or corrupt floor or witness fails closed; start refused without `singleHostAcknowledged`; directory fsync performed (injectable hook asserted); two-process revoke visibility test.
- Gate: fault-injection suite green; no network call inside any lock. Rollback: delete the new files and config keys; no existing data format is touched; remove `mobile-sessions.json` and the witness.

### M4: Verifiers and surface guards
- Dependency: M2 (fixed mapping) and M3.
- Do: enrollment verifier (own instance and settings), mobile-session verifier (opaque credential format owned by the verifier), MCP reserved-id guard (mobile and web client ids refused on `/mcp`; all other client ids pass, so Claude Code is unaffected), `channel: "app"` principal flag set only by the mobile verifier, `Origin`-header refusal on mobile routes.
- Required tests: enrollment verifier rejects bad signature, issuer, audience, expiry, missing `iat`/`jti`/scope, token older than 300 s, client not in allowlist, opaque tokens; the full credential-by-route cross-surface matrix for the new routes; mobile-client JWT with the MCP audience refused at `/mcp`; MCP-client JWT with the enroll audience refused; **golden MCP-client regression** (Claude Code CIMD-style URL client id and an arbitrary dynamic id still accepted); client id, org, role and user in headers, body, query ignored (property test); `viaSession` set only by the session verifier.
- Gate: owner reviews the matrix. Rollback: the verifiers are unwired until M5; reverting M4 removes the guard only.

### M5: Mobile endpoints and aliases (behind `mobile.enabled=false`)
- Dependencies: M4; **Clerk checks C1 and C2 answered** (userinfo subject, fresh token and `jti`), because enrollment relies on them; if either fails, the design is amended and re-approved before M5 continues.
- Do: `POST /api/mobile/enroll`, `/refresh`, `/logout`; `/api/mobile/v1/sessions` list and revoke; `/api/mobile/v1/conversations*` and `/consent*` mapped to the existing handlers (shared code, separate paths); web `/api/devices*` management (device list, revoke one, revoke all) for the browser session; admin `disconnect` extension; audit events with fixed codes.
- Required tests: the revised enrollment table (R3.3, including userinfo 401 / timeout / 5xx, subject or org mismatch, not a member, cap, rate, over-age token); strict refresh (rotation, reuse revoke, concurrent duplicate refresh revokes); independent per-device revocation (revoke device A, device B continues; revoke-all); membership removed, removed and re-added, role downgrade during request, stream and turn; revoked credential replay; store unavailable gives 503 not 401; Clerk down refuses without revoking; consent separation (web grant does not enable mobile and reverse); no write or navigation tool reachable (registry golden file unchanged); approvals, destinations writes, viewer tickets, `/api/session*` unreachable from mobile; log scan shows no credential, token or `Authorization` value; existing `mobile-conversation.test.mjs` contract still passes through the alias.
- Gate: full cross-surface matrix green; five full runs. Rollback: `mobile.enabled=false` (default) makes every mobile route 404 and leaves web and MCP untouched; code revert if needed.

### M6: Restore procedure and operations
- Dependency: M3, M5.
- Do: `admin raise-floor`, rollback detection on start and every 30 s, runbooks (restore, lost device, single-host acknowledgment) in a short operations document.
- Required tests: restore simulation (old file with lower write counter disables mobile and returns 503; `raise-floor` re-enables with old sessions invalid; lowering refused); procedure run end to end on a scratch directory.
- Gate: the restore drill is performed once and reported. Rollback: disable mobile.

### M7: Security review and hardening
- Dependency: M5, M6.
- Do: independent code review (owner's `/code-review`), negative and abuse tests, log audit, dependency check (none added), re-run all Clerk-free tests five times; update acceptance report.
- Gate: no open high or medium finding; owner sign-off for a **controlled development and testing** release. The accepted risk F8 applies only here.

### M8 (mandatory before any public production release; not part of this approval): device binding
Per-installation key, proof of possession on enrollment, refresh and API calls, so a refresh credential alone cannot operate a session; a stored device id is not binding. Needs its own design, approval, tests and independent review. Public release is blocked until it ships. Also blocked until a shared transactional store exists for any multi-host deployment.

## 3. Clerk verification (priority order; **no new OAuth application without asking you first**)
| # | Check | Needed before |
|---|---|---|
| C1 | userinfo returns a subject equal to the verified token subject | M5 |
| C2 | each new authorization yields a fresh token and `jti` | M5 |
| C3 | explicit revocation of a live refresh grant | mobile client release (affects whether the app can discard Clerk grants); not blocking M3-M5 |
| C4 | userinfo scopes, rate limits, failure behavior (401 vs 5xx) | M5 production-like testing |
| C5 | real Android App Links and iOS Universal Links | mobile client release |
Each check that needs a real sign-in or an application gets its own request to you. C1 and C2 could be answered together with one temporary application, but I will ask first.

## 4. Dependencies at a glance
M0 -> M1 -> M2 -> M4 -> M5 -> M6 -> M7; M3 can start after M0 and must finish before M4; C1 and C2 gate M5; C3-C5 gate the Flutter client (separate project `mobile`, separate task); M8 gates public release.

## 5. Cross-cutting rollback and safety rules
- Everything new defaults off (`mobile.enabled=false`); with it off the server behaves as today.
- Only M2 changes existing behavior, and it is protected by the M1 golden matrix.
- New persistent files only (`mobile-sessions.json`, witness); no migration of existing data, so rollback never needs data conversion.
- No milestone enables egress or sharing, adds a write or navigation tool, connects Claude/Anthropic, or adds a dependency without a fresh approval.
- Commits or pushes happen only when you say so, per milestone.

## 6. What I need from you before coding
1. Separate approval to start (suggest starting with M0 and M1, which change no behavior).
2. Whether you commit the preserved work before M1 (recommended) or want it left uncommitted.
3. Whether I may run C1 and C2 together on one temporary OAuth application when M5 is near (I will ask again then).
