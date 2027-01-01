# Repository map and dependencies

This repository was assembled from four local folders. The two that had Git history were imported with `git subtree add`, so `git log backend/…` and `git log mobile/…` still show the
original commits (they appear under the new prefix after the import commit). The other two had no history and arrive as new commits.

| Origin (on the maintainer's machine) | Now | History |
|---|---|---|
| `nexus-poc` (Node backend, Clerk + remote MCP, web app) | `backend/` | preserved (10 commits) |
| `nexus-mobile` (Flutter app) | `mobile/` | preserved (3 commits) |
| `Nexus` (first generation: hub, agent, protocol; Apache-2.0) | `legacy/hub-agent/` | none existed (the folder had no commits) |
| `nexus-claude-client` (Claude workspace) | `claude-connector/` | none existed |
| `nexus-build` (redirected caches for a small `C:` drive), `nexus-backups`, `nexus-cleanclone-*`, `nexus-evidence-archive`, `nexus-test-evidence`, `nx-*` | **not included** | scratch, backups, logs and evidence — not source |

## Components

| Capability | Where |
|---|---|
| Flutter app (UI, NDS renderer, sign-in, dashboards, assistant, activity, integrations) | `mobile/lib`, tests `mobile/test` |
| Android project and platform assets | `mobile/android` (manifests incl. the `app.nexus.mobile://oauth2redirect` sign-in scheme; release signing from ignored `key.properties`) |
| Brand assets (logo, mark, app icon, SVG + PNG), launcher icons | `mobile/assets/brand`, `mobile/android/app/src/main/res/mipmap-*`, `backend/listing-assets` (connector listing icons) |
| Dashboard contracts (NDS JSON schemas), demo data | `mobile/assets/contracts`, `mobile/assets/demo`, `mobile/packages/nds_contracts` (Dart validator); authoritative copies in `backend/vendor/*.schema.json` |
| HTTP/MCP backend, OAuth resource server, isolation, consent, store | `backend/src` (`app.mjs`, `auth.mjs`, `authz.mjs`, `tools.mjs`, `store.mjs`, …) |
| Claude MCP connector (tools, metadata, MCP Apps resources) | `backend/src/tools.mjs`, `tool-registry.mjs`, `connector-meta.mjs`, `app-view.html`; locked-down workspace `claude-connector/` |
| Authentication (Clerk) | `backend/src/auth.mjs`, `mobile-native-auth.mjs`; browser bundle `backend/vendor/clerk-js-6.50.5` (restored, not committed); Flutter `mobile/lib/features/auth` |
| Web app (read-only dashboards in a browser) | `backend/web` |
| Database / store schema and migration | `backend/src/store.mjs`, `store-migrate.mjs` (+ `scripts/store-migrate.mjs`), `STORE-CONCURRENCY.md`. The store is a local file (JSON, optional SQLite); there is no separate DB server or SQL migration folder. |
| Dashboard rendering and data handling | `mobile/lib/nds`, `backend/web/render.js`, `backend/src/data.mjs`, `sources.mjs`, `csv-ingest.mjs` |
| Build, startup and deployment scripts | `scripts/`, `mobile/scripts/`, `backend/scripts/` (supervisor, boot service, tunnel control) |
| Configuration templates | `backend/config.json` (placeholders), `backend/.env.example`, `mobile/android/key.properties` (you create; see ANDROID-RELEASE.md), `claude-connector/.mcp.json`, `backend/integration/claude-code.mcp.template.json` |
| Tests and fixtures | `backend/test` (Node test runner, ~600 tests), `mobile/test` (+ `mobile/test/fixtures`), `legacy/hub-agent/**/test` |
| CI | `.github/workflows/ci.yml` (not yet run on GitHub) |

## Dependencies between components

```
mobile (Flutter)  ──HTTPS: /api/mobile/v1/*, OAuth/native Clerk token──▶  backend  ◀──HTTPS: /mcp, OAuth──  Claude (connector)
      │                                                                     │  ▲
      │ public Clerk publishable key (build time)                           │  └─ vendor/: 14 files built from legacy/hub-agent (contracts, query engine)
      ▼                                                                     ▼
   Clerk (dev instance, yours)  ◀────── token verification + live membership (backend holds the Clerk secret, DPAPI) ─────┘
```

- **mobile → backend** only by the build-time `NEXUS_API_ORIGIN`. The two projects share *no code*: `mobile/packages/nds_contracts` is a Dart copy of the dashboard validator and
  `mobile/assets/contracts` a copy of the JSON schemas (see `mobile/packages/nds_contracts/SOURCE.md`). Keep them in step with `backend/vendor` (`mobile/test/nds_test.dart` validates against the shared fixtures in `mobile/test/fixtures/contracts-v1.json`).
- **backend → legacy**: `backend/vendor/` holds built files copied from `legacy/hub-agent` (provenance and checksums: `backend/vendor/PROVENANCE.md`, `SHA256SUMS`). They are committed; running the
  backend does not need `legacy/`. `backend/scripts/sync-vendor.mjs` refreshes them from `../legacy/hub-agent` after `pnpm -r run build` there.
- **Version compatibility**: there is no shared version number. Compatibility is the API contract (`backend/MOBILE-CONVERSATION-CONTRACT.md`, `mobile/test/fixtures/contracts-v1.json`) and the audience
  values in `config.json` / the app's build defines. Build the app from the same commit as the backend you run.
- **tools/cloudflared** (a 60 MB binary) is intentionally not committed; install it with winget.
