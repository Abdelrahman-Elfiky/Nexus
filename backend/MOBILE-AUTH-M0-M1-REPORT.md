# Mobile auth milestones M0 and M1: baseline and route regression matrix (report)

Date: 2026-12-22. Scope: M0 (baseline) and M1 (regression matrix) only. **No production source, configuration, Clerk setting, dependency, consent or egress behavior was changed. M2 and later were not started. Nothing was committed or pushed.**

## M0: baseline (current code, before any new file)
Five consecutive full-suite runs (`node --test test/*.test.mjs`, 39 test files, 455 tests):
| Run | Result |
|---|---|
| 1 | 454 pass, 1 fail |
| 2 | 454 pass, 1 fail |
| 3 | 454 pass, 1 fail |
| 4 | 454 pass, 1 fail |
| 5 | 455 pass, 0 fail |
The only failing test in all four failing runs is the already-known flaky `isolation-lifecycle` test "concurrent writes by B while A reads, and many principals asking for one record" (error `fetch failed`, cause still undiagnosed; failed 4 of 5 here, 3 of 5 and 4 of 5 earlier). **The baseline is therefore not five green runs; it is five runs with one known flaky failure.** No other test failed.
Pre-state checks: `data/store.json` hash begins `c5c6adcc`; no `data/egress-switches.json`; `git diff --stat` unchanged for the 8 modified tracked files (68 insertions, 44 deletions); no other process or Clerk call involved.

### Route inventory (read from `src/app.mjs`; every route family the server has today)
| Family | Paths | Notes |
|---|---|---|
| Public, no credential | `GET /.well-known/oauth-protected-resource`, `/…/mcp`; static web assets; `GET /view/<ticket>` (ticket check, not a bearer) | in the test server static assets and tickets answer 404 (no web build, no ticket) |
| MCP | `GET/POST/DELETE /mcp` | OAuth `at+jwt`, audience = the MCP resource; any request with an `Origin` header is refused (403) |
| Browser API | `/api/dashboards*`, `/api/workspaces*`, `/api/sources`, `/api/destinations*` (including `POST …/:id/view`), `/api/groups*`, `/api/conversations*` (list, create, read, messages, cancel, events stream, delete, approvals), `/api/consent*` (grant, revoke, read), `/api/session*` (events, state, disconnect, commands/:id/ack), any other `/api/*` | verifier chosen today by the unsigned `typ` header; `viaSession` required; `Origin` must equal the host when present |
| Anything else | other paths | 404 before authentication |

## M1: the regression matrix
Files created (new only; no existing file changed):
- `test/route-matrix.test.mjs` (5 tests, port 19110, synthetic people and keys, temporary store, test-double provider that is never invoked; nothing reaches Claude, Clerk or any provider)
- `test/fixtures/route-matrix.json` (golden file, 44 routes x 17 credential kinds; only statuses, fixed error codes and a challenge marker; no token or secret content, verified by scan)
- this report, `MOBILE-AUTH-M0-M1-REPORT.md`

Credential kinds (17): none; junk; browser session (editor, viewer, non-member, expired, wrong `azp`, forged key); OAuth token (valid, viewer, wrong audience, expired, forged key, wrong issuer, no read scope); and two **probes of today's unsigned-`typ` selection** (OAuth claims with `typ: JWT`, session claims with `typ: at+jwt`).
Routes (44 rows): all families above, including methods that are wrong for a route, an unknown `/api/*` path, an unknown non-API path, and extra rows for `Origin` handling (matching, absent as a native app would send, hostile).
Tests: (1) every cell equals the golden file (a diff lists the changed cells); (2) a second full run in the same process is identical (determinism); (3) independent invariants: missing, junk, expired, forged, wrong-issuer and wrong-audience credentials are always 401 on every authenticated route; (4) no OAuth token reaches a browser route (401 or 403 only) and no browser session reaches `/mcp` with 200; (5) a route-inventory test that fails if a new `/api` route family appears in `app.mjs` without the matrix being extended.
Regeneration is deliberate only: `UPDATE_ROUTE_MATRIX=1 node --test test/route-matrix.test.mjs`.

### What the matrix pins (important for M2)
- A valid OAuth token on any browser `/api` route: **403** `forbidden`. This is the behavior that approved M2 will change to 401.
- OAuth claims presented with `typ: JWT` on `/api`: **401** (routed to the session verifier). Session claims with `typ: at+jwt`: **401** (routed to the OAuth verifier). So the header does choose the verifier today.
- Any browser session on `/mcp`: **401**. A valid OAuth token with no read scope reaches `/mcp` handlers (405 for GET/DELETE, 200 for a JSON-RPC list): scope is enforced later, per tool, not at the door. Pinned as is, not changed.
- A request with any `Origin` on `/mcp`, or a hostile `Origin` on `/api`: 403 for every credential kind.
- Viewer vs editor: viewer sessions are admitted on reads and get 403 on writes.

### Results against the current implementation
- `node --test test/route-matrix.test.mjs` run three times in fresh processes: **5/5 pass each time**. The matrix **passes against the current implementation** (the golden was generated from it, then verified in separate processes).
- Full suite with the new file, five consecutive runs: **460 tests (455 + 5)**. Runs 1, 2, 4 and 5: 460 pass, 0 fail. Run 3: 459 pass, 1 fail, again the known flaky `isolation-lifecycle` test (`fetch failed`). **The 5 new tests passed in all five runs.**
- After M1: `data/store.json` hash still begins `c5c6adcc`; no egress switches file; the 8 modified tracked files unchanged.

### Coverage limits (stated, not hidden)
- Static web assets and `/view/<ticket>` return 404 in the test server, so their authenticated success paths are exercised only by `viewer.test.mjs` and `product.test.mjs`; the matrix pins only their 404s.
- Success paths of write routes with valid bodies are covered by the existing suites (`destinations`, `chat*`, `consent`); the matrix uses empty or minimal bodies, so it pins authentication and routing outcomes, not business results.
- Role cases use viewer vs editor in one organization; cross-tenant cases remain in the isolation suites.
- Streaming routes (SSE) are cancelled right after the headers; they returned 404 or 403 for every credential here because no live conversation or tab exists.

## Preserved work and cleanliness
All earlier uncommitted work is untouched (no checkout, restore, stash, reset or clean was used). The test runs created temporary folders under `.state/` as the existing tests always do; they were not cleaned, as instructed. Scratch scripts and run logs live in the session scratchpad, outside the project.

## Stop point
M0 and M1 are complete. **M2 has not been started** and needs your separate approval. Before M2: please review `test/fixtures/route-matrix.json` (the plan makes that review the gate), and consider committing the preserved registry/MCP work first.
