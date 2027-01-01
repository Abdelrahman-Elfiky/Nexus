# Claude connector workspace

The Nexus connector **is the backend's `/mcp` endpoint** (`backend/src/app.mjs`, tools in `backend/src/tools.mjs` and `backend/src/tool-registry.mjs`); there is no separate
connector program. This folder is a ready-made Claude Code / Claude Desktop (Code tab) **workspace that may use only the Nexus tools**:

| File | Purpose |
|---|---|
| `.mcp.json` | Registers the MCP server `nexus-poc` (HTTP). Edit the URL to **your** backend: `https://<your public origin>/mcp` (local only: `http://localhost:8787/mcp`). No token or header belongs here; Claude signs in through the OAuth flow the backend announces. |
| `.claude/settings.json` | Denies every built-in tool and every other MCP server, and runs the hook below on every tool call. |
| `.claude/only-nexus.mjs` | PreToolUse hook: exit 0 only for `ToolSearch` and `mcp__nexus-poc__*`; everything else (and anything unreadable) is blocked. |

Use: open this folder as the project in Claude Desktop's Code tab (or run `claude` in it), approve the `nexus-poc` server and sign in with your Clerk user.

**Verification status.** The hook script itself was tested offline (Nexus tools and ToolSearch allowed; Bash, Read, other servers and garbage input blocked).
The hook command uses `$CLAUDE_PROJECT_DIR` so it does not depend on where the folder lives; that form, and the deny list, were **not** re-tested in a live
Claude session after being moved into this repository. For the connector's security behaviour see `backend/CLAUDE-MCP-INTEGRATION.md` and `backend/SECURITY-ISOLATION.md`.
A template for registering the server in your own Claude Code project is in `backend/integration/claude-code.mcp.template.json`.
