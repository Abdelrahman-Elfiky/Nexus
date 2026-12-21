# Your steps in Clerk. Development instance only. Never paste keys into chat.

If anything asks for payment or a plan upgrade, or a setting is missing or refused: STOP and report it.

## Part A: configure
1. Free account at clerk.com, application `nexus-poc-test`. Stay on **Development**. Sign-in: email code only, no social providers.
2. Enable **Organizations**.
3. Users `alice+clerk_test@example.com` and `bob+clerk_test@example.com` (test code `424242`).
   Organizations `Org A` (only Alice) and `Org B` (only Bob).
4. OAuth applications (https://dashboard.clerk.com/~/oauth-applications), **Scopes** tab: add `nexus:dashboards.read` and `nexus:dashboards.write`.
5. Same page, **Applications** tab: add `nexus-poc-script`: **Public** on, **Require PKCE** on, consent screen on,
   redirect URI exactly `http://127.0.0.1:8976/callback`,
   scopes `nexus:dashboards.read`, `nexus:dashboards.write`, `user:org:read`, `offline_access` (if listed).
6. **Agents > MCP servers** (https://dashboard.clerk.com/~/agents/mcp-servers): add `http://localhost:8787/mcp`.
7. OAuth applications, **Settings** tab, confirm: **Publish CIMD support** on; client admission allows any compatible CIMD client;
   **Publish DCR support** off; **Require PKCE** on; **Include Audience** on; access token format **JWT**;
   default scopes for dynamic clients include the four scopes in step 5.

## Part B: public values, then preflight (no secret yet)
8. Put the **publishable** key (`pk_test_...`) and the script's **client ID** into `D:\nexus-poc\config.json`.
9. Run, and tell Claude it is done:
```powershell
node D:\nexus-poc\src\preflight.mjs
```

## Part C: only after the preflight is reviewed
10. Store the secret key at the hidden prompt, then clear your clipboard and clipboard history:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\nexus-poc\scripts\set-secret.ps1
```
