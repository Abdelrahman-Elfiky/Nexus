# ADR-0001: Stack, topology and cryptography

* Status: Accepted (pending owner confirmation of D6 in PROJECT_PLAN.md)
* Date: 2026-12-15

## Context
Nexus must control and monitor Claude environments on Windows, macOS and Linux machines from Android, iOS, Windows and macOS clients, without moving project files off those machines and without trusting any intermediate server with content or credentials.

## Decision
1. **Topology: app ↔ self-hosted relay hub ↔ agent.** Agents and apps both dial out to the hub over WSS, so no inbound ports are needed on laptops or servers. The hub is treated as untrusted for confidentiality and integrity.
2. **End-to-end encryption between app and agent**, using only standard primitives: Ed25519, X25519, HKDF-SHA256, ChaCha20-Poly1305, HMAC-SHA256, SHA-256. A signed-ephemeral handshake gives forward-secret live sessions; ephemeral-static + static-static sealed messages cover offline delivery.
3. **Binary length-prefixed framing** for every signed / MACed / KDF input, so TypeScript and Dart compute identical bytes without JSON canonicalisation.
4. **TypeScript on Node 22** for hub and agent: the official Claude Agent SDK is available for TypeScript; Node has all required primitives built in (no native crypto modules), and `node:sqlite` avoids native database bindings.
5. **Flutter** for all clients: one codebase for Android, iOS, Windows, macOS; home-screen widgets via platform extensions.
6. **Pure-Dart `cryptography` implementations** in the shared Dart package so behaviour is identical on every platform; correctness is enforced by RFC known-answer tests and shared cross-language vectors.
7. **Identities are device keys**, not user accounts with passwords. Pairing uses a one-time QR token plus a short authentication string.

## Consequences
* A compromised hub cannot read or forge content, but can observe metadata and deny service.
* Every protocol change must update `docs/protocol.md`, both implementations, and regenerate `protocol/test-vectors/v1.json`; CI fails otherwise.
* No password reset path exists: losing all paired devices means re-pairing from the agent machine (by design — the agent machine is the root of trust).
* Pure-Dart crypto is slower than native; acceptable for control-plane message rates. Can be swapped for platform-accelerated implementations later, guarded by the vectors.

## Alternatives considered
* **Direct app→agent connections** (no hub): fails behind NAT/CGNAT and on mobile networks; kept as a future LAN mode.
* **TLS-only to a trusted server**: simpler, but the server would see prompts, outputs and dashboard data — violates the privacy requirement.
* **libsodium / Signal protocol libraries**: strong, but add native bindings on five platforms; the chosen primitives provide the needed properties for a two-party, paired-device setting.
* **Go or Rust agent**: single static binary is attractive, but no official Claude Agent SDK; revisit for a future lightweight hub.
