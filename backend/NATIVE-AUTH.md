# Native sign-in (Clerk email + password inside the app)

**Status 2026-12-23:** backend verifier and Flutter screens are built and unit/integration tested offline. The real Clerk sign-in, sign-up with email code, and password reset on the phone are NOT yet verified (needs a real account and the real server running).

## Flow
App screens -> Clerk (`clerk_auth` 0.0.18-beta, behind `NativeAuthService`) holds the password and does sign-in/up/verify/reset. The app then asks Clerk for a token from the JWT template `nexus-mobile` and sends it to `/api/mobile/v1/*`. Nexus never receives or stores a password; the app stores only Clerk's client state, in the Android Keystore vault.

## Clerk dashboard (done, dev instance)
JWT template `nexus-mobile` (id `jtmp_3NsJoSLxhpIGUxvvMvJLADdb8gD`), claims `{"aud": "nexus-mobile-native-v1"}`, lifetime 600 s, clock skew 5 s. Nothing else was changed. `aud` in a template is supported by Clerk, so the audience is a signed, server-verifiable binding.

## Backend (`src/mobile-native-auth.mjs`, separate from the browser verifier)
Checks: Clerk signature (JWKS via SDK), exact issuer, exactly one audience equal to `config.mobile.native.audience`, `azp` allowlist when present, `sub`/`sid`/`jti`, exp/iat/nbf, lifetime <= 1 h, no `act`/pending; per-token (`jti`) and per-session (`sid:`) revocation on logout; organization from the claim or, if absent, the person's single Clerk membership asked of Clerk server-side; live membership/role/disconnect via `admit()` on every request; mobile prefix only. Browser verifier rejects these tokens (they carry `aud`); `/mcp` refuses the native client id. Tests: `test/mobile-native-auth.test.mjs`.

## Open risk
The Clerk SDK's `verifyToken` demands a `cat` header on session-type tokens. Whether real template tokens carry it is unconfirmed until a real token is checked; if not, the verifier must verify against the JWKS directly.

## config.json
`"mobile": { "clientIds": [...], "native": { "audience": "nexus-mobile-native-v1", "template": "nexus-mobile" } }` (public values).

## Personal workspaces (no one creates or picks an organization)

Nexus data is scoped by an organization id, but a person never sees or chooses one. On the first verified sign-in (native token or browser OAuth) `src/workspaces.mjs` gives the person their own workspace:

1. `store.workspaces[userId]` already set -> reuse it. Nothing is created.
2. Otherwise look for the Clerk organization with the deterministic slug `nexus-<userid>`. It is adopted only if its private metadata names this same user as owner; any other owner is refused (`workspace_conflict`).
3. Not found -> create it with the Clerk Backend API (`createdBy` = the user, who becomes its admin). A lost race re-reads and takes the winner's.
4. One atomic store write records `workspaces[userId]` and the `editor` role for that person in that organization. First writer wins.

The organization id is never read from a token claim or from the phone. `admit()` still checks live Clerk membership, role and disconnect state on every request, so removing someone from their organization ends their access (the record is never used to re-add them). A per-user in-process queue plus the Clerk slug and the store's single-writer lock keep concurrent and repeated first requests to one workspace.

**Backup and rollback.** The first provisioning in a server process copies `data/store.json` to `data/backups/store-before-provisioning-<time>.json` before it writes. To roll back, stop the server, copy that file over `data/store.json`, and delete the person's Clerk organization (named "My workspace", slug `nexus-<userid>`) in the Clerk dashboard. The change to the store is two small additions (`workspaces.<userId>` and one `roles` entry); no existing record is edited.

**Existing account.** A Google-created account with no organization needs no manual step: its first sign-in after this change provisions the workspace. Alice's and Bob's organizations and records are not touched.
