# Nexus

A privacy-first app for connecting, monitoring and controlling multiple Claude environments and compatible dashboards from Android, iOS, Windows and macOS.

> **Status: Phase 4 (Claude integration) built with a mocked Agent SDK.** The protocol libraries (TypeScript + Dart), the self-hostable hub and the agent are implemented and tested on Windows. The real Claude Agent SDK/API, macOS and Docker are **not verified** (see [`docs/agent.md`](docs/agent.md) §8). The app comes next. See [`PROJECT_PLAN.md`](PROJECT_PLAN.md) for architecture, security model, roadmap and open decisions.

## How it works (short)
* **Agent** runs next to your projects (laptop or your own server) and does the work. Your files and Claude credentials never leave it.
* **Hub** is a self-hosted relay that forwards end-to-end encrypted messages. It cannot read them.
* **App** pairs with agents via QR code and renders their dashboards dynamically.

## Repository layout
| Path | What |
|---|---|
| `docs/protocol.md` | Normative protocol spec |
| `docs/security.md` | Threat model, untrusted-relay verification, revocation |
| `docs/agent.md` | Agent architecture, security controls, platform status and limitations |
| `docs/hub-protocol.md` | Hub control protocol and exactly what metadata the hub sees |
| `docs/claude-integration.md` | Supported Claude auth methods and claude.ai subscription limits |
| `docs/notifications.md` | Event and push-notification architecture |
| `docs/adr/` | Architecture decision records |
| `protocol/test-vectors/` | Cross-language conformance vectors |
| `packages/protocol-ts/` | TypeScript protocol library (`@nexus/protocol`) |
| `packages/nexus_protocol/` | Dart protocol library (used by the Flutter app) |
| `services/hub/` | Self-hostable relay (`node dist/main.js`, config via `NEXUS_HUB_*` env vars — see `src/config.ts`) |
| `services/agent/` | Agent (`@nexus/agent`: `nexus-agent` CLI, deploy files) |
| `apps/` | Flutter app (Phase 5+) |

## Development
Requirements: Node ≥ 22.13, pnpm 10, Dart/Flutter 3.x.

```powershell
pnpm install
```
```powershell
./tools/test-all.ps1
```

On Windows without Developer Mode, pnpm runs with `node-linker=hoisted` (see `.npmrc`) because symlinks are not permitted.

After changing anything in the protocol, regenerate the vectors and make sure both implementations still pass:

```powershell
pnpm --filter @nexus/protocol run vectors
```

Run a local hub (loopback, no TLS):

```powershell
pnpm -r run build; $env:NEXUS_HUB_NAME='local-dev'; node --disable-warning=ExperimentalWarning services/hub/dist/main.js
```

## License
Apache-2.0 — see `LICENSE` and `NOTICE`.
