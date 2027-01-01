# Nexus Security Model

Controls added in phase P1S, and what is still unverified: [`security-p1s.md`](security-p1s.md).

Companion to [`PROJECT_PLAN.md` §3](../PROJECT_PLAN.md#3-security-model) and the normative [`protocol.md`](protocol.md).

## 1. Principles
1. **Data stays where it lives.** Project files, credentials and full tool output stay on the agent machine.
2. **Untrusted middle.** The hub, the network and push providers are assumed hostile to confidentiality and integrity.
3. **Least data.** Only the minimum needed to render a dashboard or carry out a command leaves the agent.
4. **Agent is the authority.** Authorization decisions are made by the agent that owns the resources, never by the hub or the app alone.
5. **Standard primitives only**, with known-answer tests and cross-language vectors.

## 2. Threat model (STRIDE summary)

| Threat | Example | Mitigation |
|---|---|---|
| Spoofing | Fake agent / fake app | Device keys pinned at pairing; signed handshake; device ID = hash of signing key |
| Spoofing at pairing | Attacker races the pairing request | Request must carry HMAC over a secret only present in the QR/text code; SAS comparison; single-use 10-minute token |
| Tampering | Hub modifies commands | AEAD over every frame; headers bound as associated data |
| Repudiation | "I didn't stop that task" | Agent-side audit log of every remote action (device ID, method, time); never disabled remotely |
| Information disclosure | Hub reads prompts/outputs | End-to-end encryption; redaction filter; content-free push |
| Information disclosure | Stolen phone | Keys in hardware-backed secure storage; app holds no project files; remote revocation |
| Denial of service | Hub flood | Per-device rate limits and quotas at hub and agent; bounded mailboxes; message size caps |
| Elevation of privilege | Viewer device starts tasks | Role-based capability checks in the agent for every method; destructive actions need explicit confirmation |
| Replay | Old "start task" frame resent | Strict per-direction counters; handshake nonce cache + 5-min timestamp window; sealed message IDs deduplicated |
| Malicious dashboard data | Provider injects script | Declarative schema rendered by a fixed widget set; no HTML/JS execution; strict size limits; URLs only opened after user confirmation |

## 3. Key management

| Where | Storage | Notes |
|---|---|---|
| Android app | Android Keystore-backed encryption (flutter_secure_storage) | Excluded from cloud backup |
| iOS / macOS app | Keychain, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` | Not synced to iCloud |
| Windows app | DPAPI (user scope) | |
| Agent (Windows) | DPAPI-protected file in `%LOCALAPPDATA%\Nexus` | ACL to the user |
| Agent (macOS) | Keychain | |
| Agent (Linux/server) | `0600` file under `$XDG_CONFIG_HOME/nexus`, optional passphrase/TPM later | |
| Claude credentials | Same store as agent identity, **never** sent to the hub or app | |

Rotation: devices can re-key by re-pairing; agents can rotate their identity, which forces re-pairing of all devices (documented recovery procedure in Phase 3).

## 4. Authorization model (agent-enforced)

| Role | Can |
|---|---|
| `viewer` | Read environments, dashboards, task status, alerts |
| `operator` | viewer + start/cancel tasks, answer tool-permission prompts, run declared non-destructive actions |
| `admin` | operator + manage profiles, pair/revoke devices, change agent settings, run destructive actions |

Each RPC method declares its minimum role and whether it is destructive. Unknown methods are rejected.

## 5. Data minimisation rules
* Task events carry: id, title, status, timestamps, token/cost counters, short status text (≤ 280 chars, redacted).
* Tool permission prompts carry: tool name, a redacted, truncated summary of the input (e.g. command first line, file path relative to the project).
* File contents, diffs, environment variables and full outputs are **not** transmitted unless the profile enables "excerpts", and even then are truncated and redacted.
* Redaction patterns (agent-side, before encryption): Anthropic/OpenAI/AWS/GCP/GitHub/Slack tokens, JWTs, PEM private keys, `password=`/`secret=`/`token=` assignments, `.env`-style lines, high-entropy strings ≥ 32 chars.

## 6. Logging
* Hub logs: connection events, device IDs, sizes, errors. **Never** payloads. IPs only at debug level and rotated.
* Agent logs: local only; audit log of remote actions; redaction applied to any user content.
* App: no analytics, no third-party crash reporting unless the user opts in.

## 7. Untrusted-relay verification (Phase 2)
The hub is treated as hostile even when the user hosts it. What is enforced, and where it is tested:

| Property | Mechanism | Tests |
|---|---|---|
| Hub cannot decrypt | E2E AEAD; hub has no keys | `protocol-ts/test/malicious-relay.test.ts` (no names/paths/keys in relay-visible data); `hub/test/routing.test.ts` (hub logs contain no content) |
| Hub cannot modify | AEAD + header bound as AAD | bit flips, counter changes, sender/id/ts/ephemeral changes; DB tampering by operator (`hub/test/security.test.ts`) |
| Hub cannot forge | signed handshake, static-static DH in sealed messages | impersonating app or agent, MITM ephemeral swap, forged sealed message, forged key rotation |
| Hub cannot replay | per-direction counters; hs1 nonce cache + 5-min window; sealed replay guard | replayed / reordered / reflected / cross-session frames; replayed hs1; operator re-inserting a delivered mailbox item |
| Hub cannot redirect | recipient id bound in sealed header; session keys per pair | sealed message delivered to another user's agent |
| Key rotation | session re-handshake (≤ 24 h); identity rotation (protocol.md §10) | old-session frames rejected after re-key; rotation accepted only from stored key |
| Device auth at hub | Ed25519 challenge, fresh nonce, bound to hub name | wrong key, mismatched id, replayed auth, wrong hub name, requests before auth |
| User isolation | mutual grants at hub; pinned keys at endpoints | two users / three agents: no cross-user routing, one-sided grants ineffective, private grant lists, presence only to linked devices |

## 7b. Agent-side controls (Phase 3)
Implemented in `services/agent` and described control-by-control in [`agent.md`](agent.md) §2. Summary of what is enforced and tested:
* Standard-user execution (fails closed), outbound-only networking, loopback-only local API with token + Origin/Host checks.
* Data sources (phase P2): [security-p2.md](security-p2.md). Not fully secure or production-ready.
* Per-request authorization: known non-revoked device → role → destructive-action approval bound to command id+device+method+params+expiry (never by the requester; `local` approvals must be given on the agent machine). Replay guards persisted; hub-side routing is never trusted for authorization (tested with a hub that keeps routing for a revoked key).
* Project allowlist with traversal / junction / symlink / reserved-name defences and a secret-file deny-list; no remote shell, only declared commands.
* Credentials per profile in the OS store (DPAPI on Windows), injected only into that profile's task environment; redaction on every outbound path; prompts never returned and encrypted while queued; keyed, anchored audit log.
* Verified negative result: the test-suite searches everything the app received and everything logged for the mock API keys, prompts, project paths and file contents — none found.

## 8. Revocation and compromise response
| Situation | Action | Effect |
|---|---|---|
| Lost / stolen phone | On the agent (or another admin device, Phase 3): revoke device | Agent deletes the device key (authoritative), removes its hub grant → hub stops routing both ways and purges queued messages for that pair (tested) |
| Device key suspected compromised | Revoke on every agent; device (if still controlled) sends `retire` | Hub deletes all grants, mailbox, push token, pairing offers for the device (tested). Re-pair with a fresh identity. **Do not use key rotation** for this |
| Agent machine compromised | Treat everything on it as exposed: revoke Claude API keys in the Anthropic Console, retire the agent identity, re-install, re-pair | Other agents and users are unaffected (isolation) |
| Claude API key leaked | Revoke in Anthropic Console, set new key on the agent | Key never existed outside the agent (docs/claude-integration.md) |
| Hub compromised | Rotate TLS cert; nothing else to rotate — hub holds no secrets that unlock content | Metadata since compromise is exposed; content is not |

## 9. Known residual risks
* Hub operator sees the communication graph and timing (full list: hub-protocol.md §10). Padding hides exact sizes but not message counts.
* The hub can deny service (drop, delay); endpoints detect gaps but cannot force delivery.
* LAN mode with `allowInsecureLan` exposes metadata on the local network (content stays E2E encrypted).
* macOS agent secrets (including the keys that encrypt queued prompts and authenticate the audit log) are protected only by `0600` file permissions until the [Keychain backend](macos-keychain.md) is implemented and tested on a Mac. On every OS, code running as the agent user can use those keys. The audit log cannot detect a rollback to an older log + anchor without an externally noted head. Details: agent.md §2 and §8.
* A fully compromised agent machine exposes everything on it — Nexus cannot protect against that.
* An unlocked, stolen phone can act with its role until revoked.
* Pure-Dart crypto is not constant-time-audited to the same level as libsodium; mitigated by using it only on the client and by standard algorithms with low side-channel exposure (X25519/Ed25519/ChaCha20). Re-evaluate before 1.0.
