# Nexus — Project Plan

> Status: **Phase 4 (Claude integration) built and tested with a mocked SDK; real-API run pending a key · awaiting review** · Last updated: 2026-12-16
> This document is the single entry point for the architecture, security model, protocols,
> repository layout, phased plan, limitations and open decisions. Detailed specs live in `docs/`.

---

## 1. Development environment (inspected 2026-12-15)

| Tool | Status | Notes |
|---|---|---|
| Windows 11 Pro 23H2 | ✅ | Primary dev machine |
| Flutter 3.50.1 (stable) / Dart 3.14.0 | ✅ | `C:\src\flutter` |
| Android SDK 36, build-tools 36, JDK 17 (Temurin) | ✅ | Licenses accepted; no emulator verified yet |
| Node.js 22.14 / npm 10.9 / pnpm 10.25 | ✅ | `node:sqlite` and `chacha20-poly1305` available built-in |
| Python 3.11 | ✅ | Tooling only |
| Git 2.45, OpenSSL (Git bundle) | ✅ | |
| Chrome / Edge | ✅ | Flutter web target available for quick UI checks |
| Visual Studio "Desktop development with C++" | ❌ | **Required to build the Windows desktop app** (free; see decision D4) |
| macOS + Xcode | ❌ | **iOS/macOS builds, WidgetKit and APNs cannot be built or tested on this machine** |
| Docker | ❌ | Optional (hub container image); not required |
| GitHub CLI (`gh`) | ❌ | Optional; only needed when you approve creating the GitHub repo |
| Claude Code CLI on PATH | ❌ | Only Claude Desktop is installed. Needed only for testing Claude Code hook ingestion (Phase 4) |

---

## 2. System architecture

Nexus has three runtime components plus a shared protocol:

```
 ┌──────────────────────────┐            ┌──────────────────────────┐
 │  Nexus App (Flutter)     │            │  Nexus App (Flutter)     │
 │  Android · iOS ·         │            │  Windows · macOS         │
 │  home-screen widgets     │            │                          │
 └────────────┬─────────────┘            └────────────┬─────────────┘
              │  WSS (TLS) — outer envelope only        │
              │  inner payload: E2E encrypted           │
              ▼                                         ▼
       ┌───────────────────────────────────────────────────────┐
       │  Nexus Hub (self-hosted relay, Node/TypeScript)       │
       │  • routes opaque encrypted envelopes                  │
       │  • device auth by key signature (no passwords)        │
       │  • pairing-token registry, offline mailbox (TTL)      │
       │  • content-free push wake-ups (FCM / APNs)            │
       │  • CANNOT read payloads, holds no Claude credentials  │
       └───────────────┬───────────────────────┬───────────────┘
                       │ WSS (outbound only)   │
          ┌────────────▼─────────┐   ┌─────────▼────────────┐
          │ Nexus Agent          │   │ Nexus Agent          │
          │ (Windows/macOS/Linux │   │ (cloud server you    │
          │  laptop/desktop)     │   │  control)            │
          │ • Claude profiles    │   │ • Claude profiles    │
          │ • task runner        │   │ • dashboard providers│
          │ • dashboard providers│   │                      │
          │ • project files stay │   │ • project files stay │
          │   HERE               │   │   HERE               │
          └──────────────────────┘   └──────────────────────┘
```

### 2.1 Components

| Component | Tech | Responsibility |
|---|---|---|
| **Protocol** (`protocol/`, `packages/protocol-ts`, `packages/nexus_protocol`) | Spec + TypeScript lib + Dart lib | Identities, crypto, pairing, session handshake, envelopes, RPC messages, dashboard schema. Both implementations are verified against shared **test vectors**. |
| **Hub** (`services/hub`) | Node 22 + TypeScript, `ws`, `node:sqlite` | Stateless-ish relay. Authenticates devices by Ed25519 challenge. Routes envelopes only between devices that have a signed pairing grant. Queues sealed messages for offline devices (bounded, TTL). Sends content-free push wake-ups. Self-hostable on any VPS / home server; one hub can serve many agents and clients. |
| **Agent** (`services/agent`) | Node 22 + TypeScript | Runs next to the user's projects. Holds Claude credentials in the OS credential store. Runs Claude tasks via the official **Claude Agent SDK**, ingests events from the user's own Claude Code sessions via official **Claude Code hooks**, hosts dashboard providers, enforces per-device permissions, redacts secrets before anything leaves the machine. Connects *outbound* to the hub — no inbound ports needed. |
| **App** (`apps/nexus_app`) | Flutter (Android, iOS, Windows, macOS) | Pairs with agents, renders dynamic dashboards, shows live activity, controls tasks, receives notifications, feeds home-screen widgets. Stores only identity keys (secure storage) and a small cache of dashboard state — **never project files**. |

### 2.2 Why this shape

* **Agents dial out.** Laptops behind NAT and locked-down cloud servers both work without port forwarding.
* **The hub is untrusted by design.** All useful content is end-to-end encrypted between app and agent. A compromised hub can drop or delay traffic and see metadata (who talks to whom, sizes, timing) — nothing else.
* **Credentials never leave the agent.** The app sends *intents* ("start task X on profile Y"); the agent holds the API key and does the work.
* **Dashboards are data, not code.** Agents send a declarative JSON schema ("NDS") that the app renders with a fixed, audited widget set. No remote code executes in the app.

### 2.3 Multi-account / multi-environment model

```
User (= set of linked client devices, identified by keys — no email/password)
 └─ Agent (one per machine/server; many per user)
     └─ Environment / Claude profile (many per agent)
          • credential reference (API key / Bedrock / Vertex, stored in OS keychain on the agent)
          • allowed working directories
          • model + permission defaults
          └─ Tasks (Agent SDK sessions) · Monitored Claude Code sessions (hooks)
     └─ Dashboard providers (many per agent): built-in, local script, HTTP source fetched BY THE AGENT
```

The app aggregates all paired agents → all environments → all dashboards into one view.

### 2.4 Claude integration (official methods only)

| Capability | Mechanism | Notes |
|---|---|---|
| Start / stream / cancel tasks | **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`) inside the agent | Authenticates with the user's **Anthropic API key** (or Amazon Bedrock / Google Vertex credentials). Anthropic does not permit third-party products to use claude.ai subscription login, so Nexus will not. |
| Approve tool permissions remotely | Agent SDK permission callback (`canUseTool`) → forwarded to the app → user approves/denies | Times out to *deny*. |
| Monitor the user's own Claude Code sessions | **Claude Code hooks** (`settings.json` → command hook posts event to the local agent on `127.0.0.1`) | Read-only observation of sessions the user starts themselves; no credentials involved. |
| Usage/cost | Agent SDK result metadata (tokens, cost) | Aggregated per profile. |

Explicitly **out of scope**: scraping claude.ai, extracting session cookies, controlling the Claude consumer apps, or any undocumented endpoint.

---

## 3. Security model

Full detail: [`docs/security.md`](docs/security.md). Summary:

### 3.1 Assets
Claude credentials · project source and files · task prompts/outputs · device identity keys · dashboard data.

### 3.2 Trust boundaries & threats

| Adversary | Can | Cannot (by design) |
|---|---|---|
| Network attacker | Observe TLS metadata | Read/modify traffic (TLS + E2E AEAD) |
| Malicious/compromised hub operator | See device IDs, timing, sizes; drop/delay messages | Read payloads, forge messages, pair new devices, replay commands |
| Stolen phone (locked) | — | Read keys (hardware-backed Keystore/Keychain) |
| Stolen phone (unlocked) | Act with that device's role | Exfiltrate project files (app never has them); survive revocation from another device/agent |
| Malicious dashboard provider output | Display wrong data | Execute code in the app (declarative schema, fixed widget set, size limits) |

### 3.3 Cryptography (no custom primitives)

| Purpose | Primitive |
|---|---|
| Identity / signatures | Ed25519 |
| Key agreement | X25519 |
| KDF | HKDF-SHA256 |
| AEAD | ChaCha20-Poly1305 (IETF, 96-bit nonce) |
| Pairing proof | HMAC-SHA256 |
| Hashing / IDs | SHA-256, base32 |

All primitives are available natively in Node and in the pure-Dart `cryptography` package, so there are no native crypto dependencies to port to each OS.

### 3.4 Identities
Every app install and every agent generates an Ed25519 signing key + an X25519 key-agreement key on first run. **Device ID** = first 26 chars of lowercase base32(SHA-256(signing public key)). Private keys never leave the device (Android Keystore / iOS & macOS Keychain / Windows DPAPI-protected storage).

### 3.5 Pairing (app ↔ agent)
1. Agent creates a one-time **pairing offer** (hub URL, agent ID, agent public keys, 256-bit random token, expiry ≤ 10 min) shown as a QR code / `nexus1:` text code. Hub only learns SHA-256(token).
2. App scans it, sends a **sealed** pairing request to the agent containing its public keys plus `HMAC(token, transcript)` — proves it saw the QR code.
3. Both sides display a 6-digit **SAS** derived from both keys + token; the agent operator confirms (optional for local QR, mandatory for text codes).
4. Agent stores the device with a **role** (viewer / operator / admin) and posts a signed **routing grant** to the hub. Tokens are single-use.

### 3.6 Live sessions (forward secret)
Signed ephemeral X25519 handshake, keys = HKDF(DH(eI,eR) ‖ DH(eI,sR) ‖ DH(sI,eR), salt = SHA-256(transcript)). Separate keys per direction, 64-bit counters as nonces, strict monotonic counters reject replay/reorder. Re-handshake per connection and at least every 24 h.

### 3.7 Offline delivery (sealed messages)
For alerts to an offline phone: ephemeral-static + static-static X25519 → HKDF → ChaCha20-Poly1305, header bound as AAD. Hub stores ciphertext only, max TTL 7 days, bounded queue.

### 3.8 Authorization
* Role per paired device, enforced **by the agent** (hub ACL is defense-in-depth only).
* Every remote action is a declared capability; destructive ones require explicit confirmation in the app.
* Revocation from the agent or from any admin device; agent rejects revoked keys immediately and tells the hub to drop the grant.

### 3.9 Data minimisation
* App receives: environment metadata, task status/summaries, dashboard data, alerts.
* Never by default: file contents, diffs, full tool output, environment variables. Optional "excerpts" mode per profile, still size-capped and redacted.
* Agent-side **redaction** filter (API-key patterns, tokens, private keys, `.env`-style lines) runs on everything outbound.
* Push notifications carry **no content** — only a wake-up; the app fetches and decrypts the sealed message itself (iOS: Notification Service Extension).

---

## 4. Communication protocols

Full detail: [`docs/protocol.md`](docs/protocol.md).

| Layer | Format |
|---|---|
| Transport | WebSocket over TLS 1.3 (`wss://`). Plain `ws://` allowed only for `localhost` dev. |
| Hub control | JSON frames: `hello` → `challenge` → `auth` (Ed25519 signature) → `ready`; `relay`, `mailbox.fetch`, `pair.*`, `grant.*`, `push.register`. |
| Outer envelope (hub-visible) | `{v, id, from, to, mode: "session"\|"sealed", ts, ct}` — `ct` is base64url ciphertext. |
| Inner messages (E2E) | JSON RPC-style: `req {id, method, params}` · `res {id, result \| error}` · `evt {topic, data}`. |
| Dashboard | **NDS v1** (Nexus Dashboard Schema): declarative layout + widgets bound to data paths; data delivered as full snapshots then JSON-merge patches with revisions. |

Binary transcripts are built with a length-prefixed framing (`u16be(len) ‖ bytes` per field) so TypeScript and Dart produce byte-identical inputs to signatures and KDFs — verified by shared test vectors.

### 4.1 Dynamic dashboard engine (NDS v1, preview)
```json
{
  "nds": 1, "id": "claude.overview", "title": "Claude — Work laptop",
  "refresh": { "mode": "push" },
  "layout": { "type": "grid", "columns": 4 },
  "widgets": [
    { "id": "running", "type": "metric", "title": "Running tasks", "bind": "$.tasks.running", "span": 1 },
    { "id": "cost",    "type": "metric", "title": "Cost today", "bind": "$.usage.costUsd", "format": "currency:USD" },
    { "id": "recent",  "type": "table",  "title": "Recent tasks", "bind": "$.tasks.recent",
      "props": { "columns": ["title", "status", "duration"] } },
    { "id": "stop",    "type": "action", "title": "Stop all", "action": "task.cancelAll", "confirm": true }
  ]
}
```
Widget set v1: `metric`, `status`, `text`, `markdown`, `list`, `table`, `progress`, `timeseries`, `bar`, `log`, `tasks`, `action`, `form`. Unknown types render a safe placeholder (forward compatibility). Dashboards can come from the built-in Claude provider, local provider scripts, or HTTP JSON sources **fetched by the agent** (so third-party credentials stay on the agent).

---

## 5. Repository structure

```
Nexus/
├── PROJECT_PLAN.md               ← this file
├── README.md
├── LICENSE / NOTICE               Apache-2.0
├── docs/
│   ├── architecture.md
│   ├── security.md
│   ├── protocol.md               ← normative protocol spec
│   ├── hub-protocol.md           ← hub control protocol + metadata list
│   ├── agent.md                  ← agent architecture, controls, platform status (Phase 3)
│   ├── claude-integration.md     ← auth methods, subscription limits (D2)
│   ├── notifications.md          ← events + push architecture (D3)
│   ├── dashboard-schema.md       (Phase 6)
│   └── adr/                      ← Architecture Decision Records
├── protocol/
│   └── test-vectors/v1.json      ← shared cross-language vectors
├── packages/
│   ├── protocol-ts/              ← @nexus/protocol (TypeScript)
│   └── nexus_protocol/           ← Dart package used by the app
├── services/
│   ├── hub/                      ← @nexus/hub relay (Phase 2, implemented)
│   └── agent/                    ← @nexus/agent (Phase 3 implemented; deploy/ has Docker, systemd, launchd, Task Scheduler files — untested except Windows)
├── apps/
│   └── nexus_app/                ← Flutter app + Android/iOS widgets (Phase 5+)
├── tools/                        ← dev scripts
├── .github/workflows/            ← CI: TS, Dart, Flutter, macOS build job
├── package.json / pnpm-workspace.yaml
└── .gitignore / .editorconfig
```

---

## 6. Phased implementation plan

Every phase ends with green automated tests and an updated "Verified" list below. Nothing is marked done without a test or a manual run that I actually performed.

| Phase | Scope | Exit criteria |
|---|---|---|
| **0 — Plan** | Environment inspection, architecture, security model, this document | ✅ This file |
| **1 — Protocol foundation** | Monorepo, normative protocol spec, TypeScript + Dart implementations of identities, framing, Ed25519/X25519/HKDF/AEAD, pairing offer/request/SAS, session handshake + framed channel with replay protection, sealed messages, outer envelope validation. Shared test vectors. CI workflow. | Unit tests green in both languages; Dart reproduces TS vectors byte-for-byte and decrypts TS output |
| **2 — Hub relay** | WebSocket server, signature-challenge auth, routing grants, pairing-token registry, sealed mailbox (SQLite, TTL, quotas), rate limits, health endpoint, config, structured logs | Integration tests with simulated agent + client over real sockets |
| **3 — Agent core** ✅ *(2026-12-15, local; see §12)* | Identity + keystore, hub client with reconnect, pairing CLI (terminal QR), RPC server, roles/permissions, environment registry (multiple Claude profiles), redaction filter, local config, run-as-service docs | End-to-end test: agent ↔ hub ↔ scripted client pairing + RPC |
| **4 — Claude integration** | Agent SDK task runner (start/stream/cancel, cost), remote tool-permission approvals, Claude Code hook ingestion endpoint, built-in "Claude overview" dashboard provider | Tests with SDK mocked at its boundary (clearly labelled) + one manual run against a real API key *only if you provide one* |
| **5 — Flutter app** | Identity + secure storage, QR pairing, agents/environments list, live activity feed, task control, permission prompts, generic NDS renderer, offline cache | Widget + integration tests; runs on Android device/emulator and Flutter web for UI checks; Windows after D4 |
| **6 — Dashboard engine** | NDS v1 full spec + JSON schema, charts, forms/actions, provider plugins (script + HTTP), multi-dashboard aggregation | Schema conformance tests in TS and Dart; golden tests for widgets |
| **7 — Notifications & widgets** | Alert rules on agent, sealed delivery, FCM (Android) + APNs (iOS) content-free push, Android AppWidget, iOS WidgetKit extension | Android verified on device; iOS code + CI build on macOS runner, device test needs Apple account |
| **8 — Hardening & release prep** | Threat-model review, fuzzing of parsers, dependency audit, agent packaging (Windows service / launchd / systemd), hub Dockerfile, docs, GitHub-ready repo, App Store/Play prep checklists | Security checklist complete; no publishing without your approval |

---

## 7. Technical limitations & external dependencies

1. **No macOS hardware here.** iOS/macOS app, WidgetKit extension, Keychain behaviour and APNs can be written but not built or tested locally. Mitigation: GitHub Actions macOS runner for unsigned build checks once the repo exists; device testing needs a Mac or a cloud Mac.
2. **Apple Developer Program** (US$99/yr) is required for APNs push, TestFlight and installing on devices beyond 7-day free provisioning. *Paid — needs your approval and your account.*
3. **Firebase project** (free tier) needed for FCM push on Android (and optionally iOS). Requires your Google account; `google-services.json` must not be committed. Alternative for de-Googled Android: UnifiedPush/ntfy (planned as an option).
4. **Windows desktop build** requires Visual Studio 2022 Build Tools with the C++ workload (free, ~7 GB, admin install).
5. **Claude authentication**: Nexus-started tasks need an Anthropic API key (or Bedrock/Vertex). claude.ai subscription login cannot be used by third-party apps. API usage is billed by Anthropic to your account.
6. **Claude visibility is limited to official surfaces**: Nexus can control sessions it starts (Agent SDK) and observe Claude Code sessions via hooks. It cannot see or control chats in claude.ai / Claude Desktop.
7. **Remote access needs a reachable hub**: a small VPS, home server with TLS, or a private network (Tailscale/WireGuard). LAN-only mode works without it.
8. **Mobile background limits**: iOS does not keep sockets alive in the background; live updates only while the app is open, push for everything else. Widgets refresh on OS-controlled schedules (iOS ≈ every 15+ min, Android ≥ 30 min unless pushed).
9. **Metadata**: the hub operator sees which devices talk and when. Content is protected; metadata is minimised but not hidden (no mixnet).

---

## 8. Decisions (approved 2026-12-15, with conditions)

| # | Decision | Approved with conditions |
|---|---|---|
| **D1** | Self-hostable hub | VPS (any provider, no provider-specific APIs) **and** LAN-only mode; agents connect outbound. **No VPS purchased or deployed** — develop and test locally |
| **D2** | Claude auth | Official Agent SDK, **separate API key per profile**, Claude Code hooks for monitoring authorised sessions. Credentials only on the agent. Limits of claude.ai subscriptions documented → [`docs/claude-integration.md`](docs/claude-integration.md) |
| **D3** | Push | FCM (Android) + APNs (iOS) designed and hub side implemented; **no external accounts created**; payloads never contain sensitive data → [`docs/notifications.md`](docs/notifications.md) |
| **D4** | Visual Studio | **Deferred** until Windows desktop work needs it; ask before any large install or admin access |
| **D5** | GitHub + license | Repo prepared for a private GitHub repository under Apache-2.0 (`LICENSE`, `NOTICE`, CI). **No repo created, nothing published** without explicit approval |
| **D6** | Stack | TypeScript/Node + Flutter kept; Phase 1 code is extended, not replaced |

Still needing your approval later: creating the GitHub repo (D5), Firebase project / Apple Developer account (D3), VS Build Tools install (D4), any VPS (D1).

## 9. Verified status log

| Date | Item | Evidence |
|---|---|---|
| 2026-12-15 | Environment inspected | `flutter doctor -v`, tool version checks |
| 2026-12-15 | Phase 1: TS protocol lib (`@nexus/protocol`) | 30 tests incl. RFC 7748/8032/8439/5869/4648 known-answer tests; `tsc` typecheck + build clean (TypeScript 7.0.2) |
| 2026-12-15 | Phase 1: Dart protocol lib (`nexus_protocol`) | 20 tests incl. the same RFC KATs; `dart analyze --fatal-infos` clean |
| 2026-12-15 | Phase 1: cross-language interop | Dart reproduces TS vectors byte-for-byte (identities, sealed, pairing code/proof/SAS, hs1/hs2, session id, data frames) and decrypts TS output; mutation check confirmed the test fails on a corrupted vector |
| — | CI workflow (`.github/workflows/ci.yml`) | **Written, not yet run** — needs the GitHub repo (D5) |
| 2026-12-16 | Phase 3 security follow-up | Queued prompts encrypted at rest; keyed + anchored audit log; redaction patterns made linear (one took 29 s on 200 KB); Keychain plan ([`docs/macos-keychain.md`](docs/macos-keychain.md), not implemented). Tests in `services/agent/test/at-rest.test.ts` |
| 2026-12-16 | Phase 4 (SDK **mocked**) | Tool policy in `PreToolUse` hook, no transcripts, `task.permission.list`, cancel releases prompts, per-profile usage + dashboard widget. **No real SDK or API run** |

| 2026-12-15 | Phase 2 precondition: untrusted-relay verification | `malicious-relay.test.ts`: 22 tests — confidentiality/metadata, modification, forgery (relay with own keys), replay/reorder/reflection/cross-session/redirect, session re-key, identity rotation |
| 2026-12-15 | Phase 2 protocol additions: sealed replay guard, size padding, identity rotation, hub control messages, hub client | TS 52 tests; Dart 24 tests (rotation + padding reproduced byte-for-byte from vectors) |
| 2026-12-15 | Phase 2: Hub (`services/hub`) | 39 integration tests over real sockets, stable over 3 consecutive runs: auth (6 attack cases), mutual-grant routing, spoofing, 2 users × 3 agents isolation, presence scoping, offline mailbox + ack/redelivery, dedupe, restart persistence + client auto-reconnect, TTL sweep, pairing (single-use, redirect, expiry, hijack, quota), revocation + retire, malicious operator DB tampering/re-injection, content-free push + coalescing, frame/mailbox limits, LAN-without-TLS refusal, wss:// with OpenSSL-generated cert |
| 2026-12-15 | Hub mutation check | Disabling the mutual-grant check makes 4 isolation/revocation tests fail; restored → 39/39 |
| 2026-12-15 | Hub as a standalone process | `node dist/main.js`: `/healthz` OK, client authenticated + ping; log shows only shortened device ids |

| 2026-12-15 | Phase 3: Agent (`services/agent`) — unit + integration tests | 121 tests in 5 files, all passing (see `docs/agent.md` §9): path guard incl. a real Windows junction escape, redaction (11 secret formats), approvals, command policy, audit chain, **real DPAPI**; real hub + real agent + scripted app: pairing/SAS, roles, tasks (8 concurrent, cancel, permissions), destructive approvals (device/local), revocation (also against a hub that keeps routing), replay/tamper/forgery, multi-user/multi-agent/multi-profile isolation, hub kill+restart, offline recovery, nothing secret reaches hub or app |
| 2026-12-15 | Phase 3: real-process test on Windows | `cli-process.test.ts`: real `node dist/cli.js` processes — init, DPAPI-encrypted identity and key, run as standard user, loopback API (token/Origin/Host), terminal pairing with SAS, phone controls the process, hook relay, local approval of remote shutdown, audit log verifies |
| 2026-12-15 | Phase 3 bug found by testing: `HubClient` never reconnected after a *failed* reconnect attempt | Node's built-in WebSocket reports a failed connect as `error` without `close`; client stayed "connecting" forever. Fixed in `packages/protocol-ts/src/hub-client.ts` (error is terminal + 15 s connect timeout); protocol 52/52 and hub 39/39 still pass |
| 2026-12-15 | Phase 3 bug found by testing: elevation check used `whoami` from PATH | Under Git-for-Windows PATH a different `whoami` ran. Now absolute `System32\whoami.exe`, fail-closed |
| 2026-12-15 | Phase 3: complete suite (`tools/test-all.ps1`) | protocol 52, hub 39, **agent 121** (security 54, claude 14, integration 21, attacks 22, cli-process 10), Dart 24 + analyzer clean. Two consecutive clean full runs. **Two earlier full runs failed in test *setup*, not in assertions** (a junction `EPERM` and a 20 s `beforeAll` timeout); creating the temp workspace takes 2–9 s under load on this machine, so I added a retry for junction creation, raised the setup timeout to 90 s and print a note when setup is slow. Cause not isolated further (suspected file-system filter/scanner); those files pass when run alone |

Open items: CI run on GitHub (blocked on D5; the workflow now also runs on Windows and macOS). Phase 2 limitations are in §11, Phase 3 in §12.

## 10. Architecture Decision Records
See [`docs/adr/`](docs/adr/). ADR-0001 records the stack and crypto choices.

## 11. Phase 2 — not done / known gaps
* **LAN mode with TLS certificate pinning** (fingerprint in the pairing offer) is designed but not implemented; today LAN mode means `ws://` with explicit `allowInsecureLan` (content still E2E encrypted) or bringing your own certificate. Pairing codes currently accept only `wss://` or loopback `ws://`, so LAN `ws://` pairing needs the Phase 3 pinning work.
* **FCM / APNs senders** are not implemented (need accounts, D3); the hub uses `DisabledPush` in production and `RecordingPush` in tests.
* ~~Agent-side revocation~~ — done in Phase 3 (agent.md §2.9).
* **Dart hub client** (for the app) is Phase 5; the TS client is done.
* **Auth timeout (10 s)** is implemented but not covered by a test (would slow the suite; to add with an injectable limit).
* **Rate limiting** per connection/IP is implemented but only the frame-size and quota limits have tests.
* **Hub Dockerfile / systemd unit / reverse-proxy guide** — Phase 8 (Docker is not installed here to test it).
* Hub uses `node:sqlite`, still flagged *experimental* in Node 22 (prints a warning; functional and tested). Re-evaluate on Node 24 LTS.

## 12. Phase 3 — scope delivered, not done, known gaps
**Delivered** (details and tests: [`docs/agent.md`](docs/agent.md)): shared Agent Core for local and cloud; identity + OS secret stores; hub link with pairing, live sessions, sealed messages, replay guards, outbox; role-based RPC with approval flow (device/local); project allowlist with traversal/junction defences; declared-command policy (no shell); redaction; hash-chained audit; profiles with separate credentials; task manager (concurrency, cancel, permission prompts, crash recovery); Claude Code hook monitoring + installer; extensible connectors (json-file, http-json, custom); CLI and loopback API; deployment files.

**Not done / not verified — read before relying on it:**
1. **The real Claude Agent SDK was never run.** The runner follows the documented types and is tested against a fake `query()` only. The SDK is not installed (≈315 MB win32 binary). *Incident:* during Phase 3 I declared it as an optional peer dependency and pnpm 10 installed it (453 MB `node_modules`) without asking you; no SDK code was executed (pnpm blocks install scripts by default), I removed the declaration, reinstalled, and verified the lockfile and `node_modules` contain no SDK. A manual run with a real key is needed to close this gap (Phase 4 exit criterion).
2. **macOS is untested** (no Mac). Written but unrun: macOS home/secret-store selection, launchd plist, APFS Unicode-normalization handling (not implemented). No Keychain backend (file `0600` instead) — weaker than DPAPI.
3. **Docker/compose/systemd/Task Scheduler files are untested** (Docker not installed by decision; the Task Scheduler script was written but not run). No Linux host was available.
4. **Bedrock / Vertex profile environments** untested; no spend/budget caps.
5. **CI never ran** (no repository yet, D5).
6. ~~Plaintext queued prompts; undetected audit truncation~~ addressed in Phase 4 (limits: agent.md §2.11–12). Local API is still TCP loopback with file-based tokens (no named-pipe ACLs).
7. LAN pairing with TLS pinning (Phase 2 gap) still open.
8. Hook monitoring tested with the real relay process but not with a real Claude Code process.
9. Dart/Flutter side of the agent protocol (`task.*`, `session.*`, `connector.*` method catalogue) is not specified in `docs/protocol.md` yet — the catalogue lives in `src/agent.ts` and `docs/agent.md`; to be formalised with the app in Phase 5.

## 13. Phase 4 — against the exit criteria
| Criterion (§6) | State |
|---|---|
| Task runner: start / stream / cancel, cost | Done against a fake `query()`. "Stream" = status/tool/turn progress, not model text. Cost and tokens aggregated per profile |
| Remote tool-permission approvals | Done; enforced for every tool call via `PreToolUse` |
| Claude Code hook ingestion | Done (Phase 3); tested with the real relay, not a real Claude Code process |
| "Claude overview" dashboard provider | Done (data + NDS metadata); rendering is Phase 5/6 |
| Tests with SDK mocked at its boundary | Done |
| One manual run with a real API key | **Not done** — no key provided, SDK not installed. Phase 4 cannot be called fully accepted until then |

Not in scope here: agent alert rules (Phase 7 in §6; `notifications.md` lists them as Phase 3–4 — still unimplemented).
