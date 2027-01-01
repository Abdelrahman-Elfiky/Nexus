# Multi-tenant isolation: what was verified, and what was not

Verification of 2026-12-21, starting from commit `63f7326`. Local and synthetic only: no external provider, no MCP client, no
Clerk call, no sharing switch turned on by the new tests, no consent granted by them. This file adds to the earlier security
records and does not replace or close anything in them. **Tenant isolation is not claimed to be complete.**

## Test setup

The new tests leave every sharing switch off. Some older tests in the suite turn switches on inside their own temporary
folders, with a fake provider identity; the local `data/` folder is not touched.

`test/tenants.mjs` builds, in a temporary folder with a signing key generated for the run:

| Who | Organization | Role | Records |
|---|---|---|---|
| `synthetic-user-a` | `synthetic-org-a` | editor, owner | `workspace-a`, `dashboard-a1`, `dashboard-a2` (marker `A_PRIVATE_DATA`) |
| `synthetic-user-b` | `synthetic-org-b` | editor, owner | `workspace-b`, `dashboard-b1`, `dashboard-b2` (marker `B_PRIVATE_DATA`) |
| `synthetic-viewer-a` | `synthetic-org-a` | viewer | its own dashboard and workspace |
| `synthetic-editor-a` | `synthetic-org-a` | editor | its own dashboard and workspace (colleague) |
| `synthetic-outsider` | `synthetic-org-a` | no membership | none |

Membership is a fake lookup in place of Clerk. A "workspace" is an owned layout document, not a membership boundary: roles are
per organization, and there is no separate workspace owner, editor or viewer.

| File | Boundary |
|---|---|
| `test/isolation-authz.test.mjs` | authorization functions, tool handlers, storage, chat bridge |
| `test/isolation-api.test.mjs` | Browser API over local HTTP |
| `test/isolation-mcp.test.mjs` | `POST /mcp` over local HTTP |
| `test/isolation-lifecycle.test.mjs` | revocation, view links, open requests and streams, concurrency |

## Verified by test

- Another tenant's (or colleague's) dashboard, workspace, destination or conversation id is answered like a missing one.
- Lists, details, dashboard data and source queries return only the caller's records; source data follows the principal's
  organization. Client-supplied user, organization or owner values are ignored or refused.
- Writes against another tenant's records change nothing, at the HTTP, tool and storage layers. A viewer writes nothing.
- Missing, expired, wrong-audience, wrong-organization, non-member, disconnected and missing-scope principals are refused.
- MCP lists only `destination_list` and `nexus_status`; both return no data without consent; every other name fails.
- Membership removal or disconnect applies to the next request, to a request whose body is still arriving (tested on destination, group, conversation and MCP requests), and closes open
  conversation and tab streams at their next re-check.
- Interleaved requests from four principals returned no other principal's data.

## Not tested

- **A successful MCP call.** It needs the organization switch and consent, which were left off. Isolation of MCP results is
  therefore not proven on the MCP path; the same handlers were tested directly.
- Consent ending on membership removal or during an active provider turn (needs a grant).
- Sign-out and switching user in the same browser tab.
- Real Clerk membership and token behaviour, two server processes on one store (except M7), a database, a network deployment.
- Cloud connections and connector credentials: **not applicable**, none exist.
- Deletion of dashboards and workspaces: **not applicable**, not implemented.

## Fixed in this work

Each had a failing test before the change. The resource declaration rule closes a gap no current tool exposed.

| Weakness | Fix | Test file |
|---|---|---|
| A write admitted before membership removal, disconnect or role change still completed | admission repeated after the body arrives (`src/app.mjs`, `readAs`) | lifecycle |
| Tab link stream stayed open after revocation | re-check on the stream beat (`linkRoutes`) | lifecycle |
| View link issued before a disconnect still opened | ticket carries client and connection mark (`viewer`, `src/viewer.mjs`) | lifecycle |
| Dashboard and workspace storage writes trusted the caller's ownership check | `Store` takes the principal and checks owner (`src/store.mjs`) | authz |
| Incomplete principals were not refused by every check | `complete()` in `src/authz.mjs`; `trusted()` in `src/store.mjs` | authz |
| Ownership check chosen by argument name | resources are declared; an undeclared `...Id` argument cannot be registered (`src/tools.mjs`) | authz |
| No role record meant editor | only a recorded `"editor"` can write | authz |
| A hand-edited revocation such as `"true"` did not revoke | anything but `false` revokes | authz |
| A navigation cancelled during the re-check was still sent | checked in `src/bridge.mjs` and `SessionHub.issue` | authz |

**Behaviour change:** a person with no role record is now a viewer. Record editors with
`node src/admin.mjs editor <userId> <orgId>` (`node src/admin.mjs list` shows the ids). The test launcher records the editor
role for whoever signs in to its own temporary store.

## Boundaries that remain by design

- Nexus keeps no membership generation: an unexpired token works again if the person is re-added.
- Streams are closed at a re-check (about every 20 s by default), not at the instant of revocation.
- A navigation command already delivered to a tab cannot be recalled.

## The 20 earlier findings

Recorded in the Nexus project's `docs/project/SECURITY-GATES.md`, which is unchanged. None is closed here; independent review
is still required, and gates G1 to G6 are unaffected.

| Finding | After this work |
|---|---|
| M2 navigation after Stop or Revoke | the cancelled-during-re-check path is fixed and tested; consent revocation path not re-tested; open |
| L5 store fails open | role and odd-flag parts fixed; a missing store file still forgets disconnects; open |
| M7 admin disconnect can be lost | **reproduced** (`isolation-authz`, last test); open, needs locking or a database |
| M3 membership removal does not end a grant | not tested here (needs a grant); open |
| H1, H2, M1, M4, M5, M6, M8, L1, L2, L3, L4, L6, L7, L8, L9, L10 | not re-examined; open |

## Audit logging: inadequate, not changed

The consent audit records grants and switches only. Request logs record principal, client and tool for MCP calls, and refusals
with path and reason. They do not record resource type and id, or allow/deny per resource access. Proposed as a separate task:
one decision record at each authorization check (time, principal, client, action, resource type, opaque id, result, reason
category), with no tokens, secrets, data values or message text.

## Storage limitation

The store is one JSON file, re-read on each call. Within one process the writes used here are synchronous; across processes they
can be lost (M7). This is not database-level tenant isolation.
