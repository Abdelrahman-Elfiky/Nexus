# ADR-0002: Agent design decisions (Phase 3)

Date: 2026-12-15 · Status: accepted (pending user review)

| # | Decision | Why | Consequence |
|---|---|---|---|
| 1 | **Agent SDK not installed; `query()` injected** (`sdkQuery`), loaded lazily via dynamic import; missing SDK → `sdk_missing` error | The SDK ships a ≈315 MB platform binary (user rule: no large dependencies without asking); tests must not need credentials | The real path is unverified until the user installs the SDK and runs a task with a key. Fake is labelled in tests; mock provider is labelled `mock: true` |
| 2 | **Two approval modes**: `device` and `local`; `agent.shutdown`/`device.revoke` default to `local` | A stolen, unlocked phone must not be able to turn off or de-authorize the agent by itself | Needs a person at the agent machine for those actions (CLI `approve`) |
| 3 | **Approval binding** = sha256(device, method, params without `confirm`), single use, 120 s | Prevents reuse for different params/devices | Clients need a two-step call |
| 4 | **No exec/shell method; declared commands only**, args validated by full-match regex, shells never take args | "No unrestricted remote shell" requirement | Capabilities must be configured on the machine |
| 5 | **Credentials only via local CLI/stdin**; protocol has no credential message; per-profile env allow-list | Requirement: never expose keys to app/hub | Remote rotation impossible by design |
| 6 | **Secret store per OS**: DPAPI (Windows), env/Docker secrets + `0600` file (Linux/containers), `0600` file on macOS for now | DPAPI needs no extra dependency; Keychain needs a Mac to implement and test | macOS weaker until Keychain is added |
| 7 | **Fail-closed elevation check** with absolute `whoami.exe` path | Found by a failing test: PATH could resolve a different `whoami` | Start refused if privilege level cannot be determined (`--allow-elevated` overrides) |
| 8 | **Authorization at the agent, never at the hub**; revoked keys are remembered and refused even when the hub still routes | Hub is untrusted | Tested with a hub that keeps grants |
| 9 | **Prompts never leave the agent**, not even as a derived title; paths in outbound text are replaced by `<project>` / `~` | Data-minimisation rule | App must send an explicit `title` to see one |
| 10 | **Durable outbox** for terminal task events/permission requests while the hub is down; progress is live-only | Offline recovery without unbounded queues | Cap 500 events |
| 11 | **Fix `HubClient` (Phase 1/2 code)**: socket `error` is terminal; 15 s connect timeout | A real hub restart left the client stuck in "connecting" (Node's WebSocket emits `error` without `close` on failed connects). Technical reason to touch a working component | Dart client (Phase 5) must handle the same case |
| 12 | **`SecretStore.has()`** | Reporting "credential configured" must not decrypt (DPAPI call ≈1–3 s) | — |
| 13 | **Hook relay forwards a fixed field allow-list**; accepted only for `cwd` inside a registered project | Hook payloads contain prompts and tool I/O | Session view shows metadata only |
| 14 | **Local API on loopback TCP with two tokens, Origin/Host checks** | Simple, cross-platform; browsers cannot reach it | Not as tight as named pipes/Unix sockets |
| 15 | **HMAC-chained audit log with an authenticated head anchor** (replaces the unkeyed chain) | Detects edits and tail truncation by anyone without the key, no new dependency | Same-user code and rollback of log+anchor are not detected |
| 16 | **Queued prompts only, AES-256-GCM, key in the secret store** | Offline recovery needs the queued prompt; nothing else does | As strong as the secret store; file-based on macOS/Linux |
| 17 | **Tool policy in a `PreToolUse` hook, not only `canUseTool`** | The SDK does not call `canUseTool` for calls it approves itself | Unverified against the real SDK; not an OS sandbox |
