# Claude integration: supported methods and limitations

Decision **D2** (approved 2026-12-15). The rules below are enforced by the Phase 3 agent (`services/agent`, see [`agent.md`](agent.md) §3).

**Implementation status (2026-12-16):** credential handling, profile separation, task lifecycle, remote permissions, per-profile usage and hook ingestion are implemented and tested. Every tool call is decided in a `PreToolUse` hook (order in [`agent.md`](agent.md) §3), with `settingSources: []`, `persistSession: false`, `strictMcpConfig: true` and auto memory off. Per Anthropic's docs, managed policy settings and `~/.claude.json` are still read by the SDK. All of this is **tested only against a fake `query()`**: the SDK is *not installed* (≈315 MB Windows binary) and no real API call has been made. Bedrock/Vertex profiles are untested. One manual run with a real key is still required before Phase 4 can be called verified.

## 1. Supported authentication methods

| Method | Used for | Where the credential lives |
|---|---|---|
| **Anthropic API key** (one per Nexus profile) | Tasks Nexus starts via the official **Claude Agent SDK** | Agent machine only, in the OS credential store (DPAPI / Keychain / `0600` file on Linux servers) |
| **Amazon Bedrock** credentials (optional profile type) | Same, routed via Bedrock | Agent machine only (standard AWS credential chain) |
| **Google Vertex AI** credentials (optional profile type) | Same, routed via Vertex | Agent machine only (standard Google ADC) |
| **None** — Claude Code **hooks** | Observing Claude Code sessions the user starts themselves | Nothing to store: Claude Code calls a local hook command that posts events to the agent on `127.0.0.1` |

A "profile" = one credential + its allowed working directories + defaults. Several profiles per agent → several Claude accounts/organisations per machine. Profiles are selected by ID from the app; the credential itself never leaves the agent.

## 2. Credential rules (enforced in code and tests from Phase 3)
1. Credentials are entered **on the agent machine** (CLI prompt or local config). There is no API or protocol message that accepts or returns a credential — not even an encrypted one.
2. They never appear in envelopes, hub storage, push payloads, logs, crash reports or dashboard data. The agent's outbound redaction filter (security.md §5) also scrubs anything that looks like a key, as a second line of defence.
3. The app can see only: profile id, display name, provider type (`anthropic` / `bedrock` / `vertex`), and whether a credential is configured.
4. Rotating or revoking a key is done on the agent; the agent then reports "credential invalid" status, never the key.

## 3. claude.ai subscriptions (Pro / Max / Team / Enterprise) — limitations
* Anthropic does **not** allow third-party products to sign in with claude.ai accounts or use subscription rate limits, including products built on the Agent SDK, unless Anthropic has approved it. Nexus is not approved, so **Nexus cannot run tasks on a claude.ai subscription**. Tasks Nexus starts are billed to the API key's Anthropic Console organisation (or to Bedrock/Vertex).
* What Nexus **can** do with a subscription: if the user runs **Claude Code** themselves (logged in with their subscription), Nexus can *observe* those sessions through Claude Code hooks (start/stop, tool use, notifications, errors) and surface them in dashboards and alerts. Nexus does not drive those sessions or read their credentials.
* Nexus cannot see or control conversations in the claude.ai website, the Claude desktop app or the Claude mobile apps. There is no supported API for that, and Nexus will not scrape pages, extract session cookies, or call undocumented endpoints.
* Usage/cost figures shown by Nexus come only from Agent SDK results for tasks Nexus started; subscription usage is not visible.

## 4. Hook monitoring scope
* Hooks are installed only with the user's explicit consent, per project or user settings, and can be removed with one command (`nexus-agent hooks uninstall <project>`, implemented in Phase 3).
* The hook payload is reduced on the agent before anything is sent: event type, session id (hashed), project label chosen by the user (not the path), tool name, timestamps, status. File contents, prompts and full tool input/output stay on the machine unless the profile opts into short redacted excerpts.

## 5. Revocation of compromised credentials
* API key compromised → revoke it in the Anthropic Console (or IAM for Bedrock/Vertex), then replace it on the agent (`nexus-agent profile set-key`). Nexus never had a copy anywhere else.
* Device compromised → revoke the device on the agent (removes its key and hub grant; docs/security.md §8). The device never had Claude credentials.
