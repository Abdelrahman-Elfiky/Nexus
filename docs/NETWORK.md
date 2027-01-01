# Network: how does a phone reach a Nexus backend?

**Short answer.** Putting the source on GitHub does not put a backend on the internet. A second developer's phone cannot reach the maintainer's backend without the maintainer's own
computer being on and exposed, and this repository deliberately contains no such address. The supported, zero-cost way is for **each developer to run their own backend with their own
free Clerk development application and a free tunnel**, then build the app for that address. That path is scripted, but it has **not** been tested end to end with a second phone — see
[VERIFICATION.md](VERIFICATION.md).

## What the pieces need

| Party | Needs | Why |
|---|---|---|
| Phone app (release/debug built by `scripts\build-apk.ps1`) | An **https** origin baked in at build time (`NEXUS_API_ORIGIN`) | A release build refuses `http` and `localhost` (`mobile/lib/app/backend_config.dart`, tested). A debug build accepts plain `http` only for loopback. |
| Claude (connector) | Public https `<origin>/mcp` | Claude connects from Anthropic's side, not from your LAN. |
| Backend | A computer that is on, awake and online; Windows; its own Clerk secret | It is a single Node process with a local store (`backend\data`). |
| Clerk | One free **development** application per backend | The backend verifies tokens against Clerk and asks Clerk for live membership. The Clerk secret key belongs to whoever owns that application and cannot be shared. |

## The maintainer's own setup (not reusable)

The maintainer runs the backend on a personal Windows PC and exposes it with Tailscale Funnel on a personal `*.ts.net` name (see `backend/RUNBOOK-RUNTIME.md`, where the name is shown as
`your-node.your-tailnet.ts.net`). It works only while that PC is on, and it uses the maintainer's Clerk application. **Do not depend on it**; nobody else can run a backend against that
Clerk application because the secret key is private, and the address is intentionally not published here.

## Options for you (all $0)

| Option | Stable address | Account needed | Effort | Notes |
|---|---|---|---|---|
| **A. Cloudflare Quick Tunnel** (scripted: `mobile\scripts\start-public-test.ps1`) | No — new `*.trycloudflare.com` name every start | None | Low | After every restart: update Clerk's MCP/audience entries, rebuild and reinstall the APK, re-add the Claude connector. No uptime promise. |
| **B. Tailscale Funnel** | Yes (`<machine>.<tailnet>.ts.net`) | Free Tailscale account; Funnel enabled for the tailnet | Medium | `tailscale funnel --bg 8787`; set `NEXUS_PUBLIC_ORIGIN` to the name. `backend\scripts\nexus-supervisor.mjs` can keep backend and Funnel up (needs the `NEXUS_SUP_*` settings in `backend/.env.example`). |
| **C. USB + `adb reverse`** | n/a | None | Low | Development only: `adb reverse tcp:8787 tcp:8787` and a **debug** build that talks to `http://localhost:8787`. Not distributable and not usable by Claude. |

What is **not** possible at zero cost: a stable address, an always-on host and persistent storage together (a domain, a cloud host and a Clerk *production* instance cost money; the
migration plan is `backend/PRODUCTION-NETWORKING-MIGRATION.md`). The computer running the backend must stay on and awake (`powercfg /change standby-timeout-ac 0`).

## What a second developer can and cannot do

- ✅ Clone, install, run every offline test, build a debug APK (Part A of [GETTING-STARTED.md](GETTING-STARTED.md)).
- ✅ With their own Clerk application and Option A or B: run their backend, build the app for it and sign in (Part B). Procedure written, scripts provided, **not exercised with a second phone**.
- ❌ Use the maintainer's backend, Clerk application, data or Tailscale name. Nothing in this repository grants that and it should not be attempted.

## Security notes for exposing a backend

Only `/mcp`, `/.well-known/*` and `/api/mobile/*` are meant to be public (`backend/src/public-guard.mjs`, tested); `/app/` and `/api/*` are same-origin and token-protected, and the data
folder, config and secrets are never served. Quick Tunnel and Funnel publish your machine's service to the internet: keep the Clerk application in *Development* mode with test users only,
use synthetic data, and stop the tunnel when you are done.
