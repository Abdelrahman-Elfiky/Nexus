# Phase A closure: built and offline-hardened

Status: **Phase A is closed as "built and offline-hardened".** Nothing here is connected to real Claude.
Real Claude integration has **not** been tested. Phase B is **not approved and has not started.**

## Final result

Full suite (`npm test`): **187 tests, 187 passed, 0 failed, 0 cancelled, 0 skipped.**
History: 152 before Phase A, 173 after the adapter build, 187 after the hardening step.
All tests are offline; the adapter was only ever pointed at a local fake server on 127.0.0.1 or at a stubbed fetch.

## Files

Adapter build step (new): `src/providers/anthropic.mjs`, `src/providers/anthropic-secret.mjs`, `src/providers/budget.mjs`,
`test/fake-anthropic.mjs`, `test/anthropic-adapter.test.mjs`, `test/anthropic-integration.test.mjs`.
Adapter build step (edited): `src/turn.mjs` (opaque `subject` passed to the provider; blocks re-running an action whose outcome is unknown),
`src/provider.mjs` (documents `subject`).

Hardening step (new): `src/providers/config.mjs`, `src/providers/factory.mjs`, `test/anthropic-hardening.test.mjs`.
Hardening step (changed): `src/providers/anthropic.mjs` (configuration now validated by `config.mjs`), `src/providers/budget.mjs` (rewritten to fail closed),
`test/anthropic-adapter.test.mjs` (one line: an explicit budget and a stub fetch for the official-host provider; no assertion weakened).
Hardening step (unchanged, verified by hash): every other file in `src` and `test`, including `src/server.mjs`, `src/app.mjs`, `src/turn.mjs`, `src/provider.mjs`, `src/bridge.mjs`, `src/secret.mjs`.

## Not wired, cannot activate

The Anthropic provider (`src/providers/anthropic.mjs`) and the factory (`src/providers/factory.mjs`) are **not imported by anything in `src`**,
including `src/server.mjs` and `src/app.mjs`, by the browser code in `web/`, or by `scripts/test-launcher.mjs`.
A test (`test/anthropic-hardening.test.mjs`) scans for this. The real server still starts with no provider configured.

## What was not involved

No API key was created, requested, read, copied or stored; `secrets/` holds only `clerk-secret.dpapi`, and no Anthropic key file exists.
No request was sent to Anthropic, no external network access was made (tests trap global fetch and record TCP connects), and no official documentation was fetched.
No billing, subscription or Claude Code login was used. No package was installed, nothing was deployed, and Clerk was not touched.

## Budget status (not production-ready)

`src/providers/budget.mjs` is a **fail-closed foundation only**. It validates its options, refuses to build from a missing, corrupt or inconsistent state file,
and refuses all requests once it detects an impossible figure or a failed write. It replaces its state file atomically.
It is **not production-ready**. It does not reserve spend before a request is sent, does not count output of aborted requests,
is not safe across concurrent replies or two processes, and does not recover in-flight spend after a crash. These limits are also stated in the code (`budget.guarantees`).

Hard bounds on configuration are Nexus policy, not verified Anthropic facts.

## Unresolved Phase B gates (preserved)

- **B1:** verify the current official Anthropic API protocol and documentation (API version header, thinking blocks, usage fields, stop reasons, error shapes). Every protocol assumption so far rests on a self-written fake.
- **B3:** production-grade budget: reservations before send, concurrency safety, crash recovery, and accounting for aborted requests.
- **B4:** explicit user/organization consent, data-egress allowlists, a redaction policy, a retention decision, and an emergency kill switch.
- **B5:** per-user rate and concurrency limits, and an explicitly configured external spending cap.
- **B6:** real activation must remain fail-closed and require explicit user approval.

Phase B has not been approved or started. Closing Phase A does not authorize connecting real Claude, creating a key, or any network call.
