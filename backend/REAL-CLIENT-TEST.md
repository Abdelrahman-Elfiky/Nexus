# Tests that need you (after CLERK-SETUP.md; each stage needs your approval)

Start the server in its own window and leave it running:
```powershell
node D:\nexus-poc\src\server.mjs
```

## 1. Preliminary checks against real Clerk (you sign in and consent in private windows)
```powershell
node D:\nexus-poc\src\oauth-client.mjs flow
```
```powershell
node D:\nexus-poc\src\oauth-client.mjs lifecycle
```
Each writes a report in `results\` with no tokens. A day later: `... oauth-client.mjs expiry-check`.
Stop here if something fails.

## 2. Real Claude Code
**Before you sign in:** this profile saves its tokens in `D:\nexus-poc\.claude-profile\.credentials.json` as plain
text. After `/login` that includes **your real Claude account's tokens**. Programs running as you, and
administrators, can read them. Log out and delete the folder when finished.

```powershell
cd D:\nexus-poc
```
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\claude.ps1 mcp add --transport http --scope user nexus-poc http://localhost:8787/mcp
```
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\claude.ps1 mcp login nexus-poc --no-browser
```
Open the address in a private window, sign in as **Alice**, consent, paste the redirected address back.
Then start Claude Code, type `/login` yourself, and ask it:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\claude.ps1
```
1. "Which nexus-poc tools do you have? Call whoami."
2. "List my dashboards and read the sample one."
3. "Create a dashboard called POC check with a short note." Then: "Change its note."

Then confirm Nexus stored it and shows it through its API (sign in as Alice, then Bob):
```powershell
node D:\nexus-poc\src\oauth-client.mjs verify
```
Cross-user with Claude: run `... claude.ps1 mcp logout nexus-poc`, log in again as **Bob**, and ask Claude to read
Alice's dashboard by the ID from the report. Pass: "not_found".

## 3. Deletion behaviour (last, destroys test objects)
```powershell
node D:\nexus-poc\src\oauth-client.mjs deletion
```
