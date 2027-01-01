# Nexus

Nexus is a privacy-first, multi-user **dashboard platform for Claude**. A person asks Claude (through a remote MCP connector) to build dashboards; the
dashboards appear in the Nexus Android app and in a small web app, scoped to that person and their workspace. Sign-in is handled by Clerk; every request is
authorized by Nexus itself (organization, owner, scope and consent checks).

> **Status: development build.** It runs against a Clerk *development* instance. Nothing here is production-hardened, and no production deployment exists.
> Read [docs/NETWORK.md](docs/NETWORK.md) before expecting a phone to reach a backend, and [docs/VERIFICATION.md](docs/VERIFICATION.md) for exactly what has and has
> not been tested.

## What is in this repository

| Folder | What it is | Language / tooling |
|---|---|---|
| [`backend/`](backend) | The Nexus backend: remote MCP server (`/mcp`), mobile API (`/api/mobile`), read-only web app (`/app/`), OAuth resource server, per-user isolation, store, consent, tests. Formerly `nexus-poc`. | Node.js 22.14, npm, **Windows only** (DPAPI-protected secret) |
| [`mobile/`](mobile) | The Nexus Android app (Flutter): sign-in, dashboards, assistant, activity, integrations. Formerly `nexus-mobile`. | Flutter 3.50 / Dart 3.14, JDK 17, Android SDK |
| [`claude-connector/`](claude-connector) | A locked-down Claude Code / Claude Desktop workspace that may use only the Nexus MCP tools (`.mcp.json`, settings, a PreToolUse hook). | JSON + Node |
| [`legacy/hub-agent/`](legacy/hub-agent) | The first Nexus generation (relay hub, agent, protocol libraries). Frozen; the backend **vendors** a few built files from it (`backend/vendor/`). Not needed to run the app. | TypeScript, pnpm |
| [`docs/`](docs) | Setup, configuration, network and verification documents for this repository. | Markdown |
| [`scripts/`](scripts) | Windows scripts that check prerequisites, set up, test and build. | PowerShell, Node |

Each project keeps its own tests (`backend/test`, `mobile/test`, `legacy/hub-agent/**/test`) and lockfile (`backend/package-lock.json`, `mobile/pubspec.lock`,
`legacy/hub-agent/pnpm-lock.yaml`). There is deliberately no root workspace: the three projects use three different toolchains.
The complete map with dependencies is in [docs/REPOSITORY-MAP.md](docs/REPOSITORY-MAP.md).

## Quick start (Windows 10/11)

```powershell
git clone https://github.com/Abdelrahman-Elfiky/Nexus.git
cd Nexus
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-prereqs.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

Those three commands need **no accounts and no secrets**: they install the locked dependencies, run the offline test suites and analyze the app.

To run the real thing you need your **own free Clerk development application** and a public HTTPS address for your backend. The full, ordered procedure is
[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md); the short version:

1. Create a Clerk development application and fill in `backend\config.json` ([docs/CONFIGURATION.md](docs/CONFIGURATION.md)).
2. Store your Clerk secret key once: `powershell -File backend\scripts\set-secret.ps1` (hidden prompt, protected with Windows DPAPI, never written to Git).
3. Start the backend and a free tunnel: `powershell -File mobile\scripts\start-public-test.ps1`. It prints your public origin.
4. Build the APK for that origin: `powershell -File scripts\build-apk.ps1 -Origin https://<printed origin>`.
5. Install it (`adb install -r`), sign in, open the dashboards.

## Security model in one paragraph

Secrets never live in the repository: the Clerk secret key is stored DPAPI-protected on the machine that runs the backend, release signing keys live in an
ignored `android/key.properties`, and the app is built with **public** values only (the Clerk *publishable* key, the backend origin). A release build refuses to
start without an `https` backend origin, so a distributable APK can never silently talk to `localhost`. Details: [backend/SECURITY-ISOLATION.md](backend/SECURITY-ISOLATION.md).

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
