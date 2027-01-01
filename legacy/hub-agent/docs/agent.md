# Nexus Agent (Phases 3–4)

The agent runs **next to the user's projects** (a Windows/macOS laptop, or a container/VM the user controls) and is the only
component that ever touches project files or Claude credentials. It connects *outbound* to a hub, pairs with the user's
devices, and answers authenticated, role-checked requests. Package: `services/agent` (`@nexus/agent`, Node ≥ 22.13).
The agent is independent of the Flutter app: any client that speaks `docs/protocol.md` can drive it (the test-suite does exactly that).

Status of each claim below is stated explicitly: **tested**, **tested on Windows only**, or **written, not tested**.

## 1. Architecture

```
 phone/app ──E2E──▶ hub (untrusted relay) ──E2E──▶ AGENT ──▶ Claude (Agent SDK / hooks)
                                                     │  ├─ ProjectGuard (allowlist, traversal/symlink checks, deny-list)
                                                     │  ├─ RpcRouter (device → role → approval → handler, every call audited)
                                                     │  ├─ TaskManager + ProfileManager (credentials per profile)
                                                     │  ├─ HookMonitor (Claude Code session metadata)
                                                     │  ├─ ConnectorRegistry (dashboards: json-file, http-json, custom)
                                                     │  └─ CommandPolicy (declared commands only, no shell)
                         127.0.0.1 only ◀── LocalApi ◀── nexus-agent CLI, nexus-hook relay
```

| Module | File(s) | Purpose |
|---|---|---|
| Hub link | `src/link.ts` | `HubClient` wrapper; pairing; live sessions (forward-secret) and sealed messages; replay guards; grant reconciliation; durable-event outbox |
| RPC | `src/rpc.ts`, `src/agent.ts` | One dispatch path for every method: device known & not revoked → method exists → role → `sessionOnly` → destructive approval → handler. Errors are whitelisted; everything is audited |
| Security | `src/security/*` | `paths.ts` (project guard), `redact.ts`, `roles.ts`, `approvals.ts` |
| Claude | `src/claude/*` | `profiles.ts`, `tasks.ts`, `sdk-runner.ts`, `runner.ts` (mock), `hooks.ts` |
| Connectors | `src/connectors/*` | Extensible dashboards (§6) |
| Exec | `src/exec/commands.ts` | Declared commands only (§4) |
| State | `src/state.ts`, `src/audit.ts`, `src/secrets.ts`, `src/home.ts` | Devices/tasks/replay state, authenticated audit log, secret stores |
| Entry points | `src/cli.ts` (`nexus-agent`), `src/hook-relay.ts` (`nexus-hook`), `src/local-api.ts` | CLI + loopback control API |

### Local and cloud: one core
The same `Agent` class runs in both. Only the *deployment* differs:

| | Local (Windows / macOS) | Cloud (user-controlled VM/container) |
|---|---|---|
| Process | `nexus-agent run` in the user session (Task Scheduler at logon / launchd LaunchAgent) | `nexus-agent run` as container entrypoint, non-root uid 10001 |
| Secrets | Windows DPAPI (CurrentUser) · macOS: `0600` file (Keychain not implemented) | Docker secrets at `/run/secrets/nexus_<ref>` or `NEXUS_SECRET_<REF>`, else `0600` file on the `/data` volume |
| Claude Code sessions | Monitored through hooks (`hooks install`) | Normally none; API tasks only |
| Isolation | The user's own account | **One container + one volume + one secret set per user.** Nothing is shared between agents |
| Network | outbound `wss` to hub only | outbound `wss` only; **no published ports**; local API binds container loopback |

Several agents can run on one machine (separate `--home`) and one phone can pair with many agents (tested: 3 agents, 2 users, isolation both ways).

## 2. Security controls (all enforced in code; test references in §9)

1. **Standard user only.** `isElevated()` uses the absolute path `System32\whoami.exe` (never PATH) and checks the High/System integrity SIDs; on POSIX `uid 0`. The agent refuses to start elevated unless `--allow-elevated`, and **fails closed** when the level cannot be determined. Services are Task Scheduler "RunLevel Limited" / launchd LaunchAgent / systemd *user* unit — never SYSTEM/root daemons.
2. **Data stays local.** Hub and app receive only: task id/title/status/progress (≤120 chars, redacted, absolute paths replaced by `<project>`/`~`), cost/turns, session metadata, approval summaries (first line of a command / project-relative path), connector data. **Prompts are never sent back**, not even as a derived title (an explicit title must come from the requesting app). File contents leave only through `project.readExcerpt`, which is opt-in per project, ≤16 KiB, text-only and redacted.
3. **Credentials.** There is no protocol message that accepts or returns a credential. Keys are entered on the machine (`profile set-key`, stdin), stored in the OS secret store, and injected only into the environment of the task of *that* profile. Task environments are built from an allow-list (`minimalEnv`), so the agent's own environment (other keys, tokens) never reaches Claude, commands or connectors.
4. **Project allowlist.** Only registered projects are reachable. `ProjectGuard` rejects absolute/UNC/drive paths, `..` (any, even if it stays inside), `:` (drive/ADS), wildcards, control chars, trailing dot/space, reserved device names (`NUL`, `CON`…), 8.3 short names — **on every OS** — and then re-checks the *real path* of the target (or its nearest existing ancestor), so symlinks and Windows junctions that leave the project are refused (tested with a real junction). Case-insensitive on Windows/macOS. A deny-list blocks `.env*`, keys/certs, `.git`, `.ssh`, `.aws`, `credentials*`, `secrets*`, `.npmrc`, `settings.local.json`, … even inside the project; denied entries are also hidden from listings.
5. **Destructive/sensitive actions need explicit approval.** `confirm` flow: the first call returns `approval_required` with an approval id and a human summary; a second call with `confirm` consumes it. Approvals are bound to *device + method + exact params*, single-use, expire after 120 s. Two modes: `device` (the same device confirms — used for e.g. a command marked destructive) and **`local`** (must be approved on the agent machine with `nexus-agent approve <id>`; used by default for `agent.shutdown` and `device.revoke`, so a stolen phone cannot shut the agent down or remove other devices by itself).
6. **No remote shell.** There is no exec/shell method. `command.run` runs only commands *declared in the agent config* (`argv` array, fixed cwd = project root, `shell:false`, timeout, 256 KiB output cap). Extra caller arguments are allowed only if the spec sets `maxArgs` + a full-match `argPattern`, may not start with `-`, and are **never** accepted for shells/interpreters (`cmd`, `powershell`, `bash`, `python`, `node`, …).
7. **Redaction.** `redactString/redactValue` run on every outbound event, log line, audit entry and connector payload: PEM keys, Anthropic/OpenAI/AWS/GCP/GitHub/Slack/Stripe keys, JWTs, bearer tokens, URL credentials, `password=`-style assignments, secret-named keys (snake/kebab/camelCase), and 32+-char high-entropy strings.
8. **Every request is authenticated and authorized.** A message from the hub is trusted only after: sender is a paired, non-revoked device; the sealed signature / live-session AEAD verifies; replay guards pass (persisted for sealed messages); the method exists; the device's **current** role suffices (role changes apply on the next request); parameters validate. Being "connected" grants nothing.
9. **Revocation and shutdown.** `device.revoke` is immediate: the live session is dropped, the key is remembered as revoked (re-pairing refused, handshake refused, sealed messages dropped *even if the hub still routes them*), the hub grant is removed (deferred and reconciled after an outage). `agent.shutdown` cancels tasks, denies pending permission prompts and exits; `retire` additionally deletes the hub registration and the identity.
10. **Local control API** (`127.0.0.1`, random port in `runtime.json`): two separate 256-bit tokens (control / hook-only), constant-time comparison, `Host` must be loopback, **any `Origin` header is refused** (a web page in the user's browser cannot call it), 64 KiB body cap.
11. **Audit log.** JSONL, redacted, never contains prompts or file contents. Every line carries an HMAC-SHA256 (key `audit-key` in the secret store) chained to the previous one; `audit.log.anchor` holds an authenticated copy of the newest sequence number and HMAC.
    * **Detected** (against someone who can write the files but not read the key): edited, reordered or removed lines, truncated tail, emptied file, forged or deleted anchor, log and anchor both deleted, a chain rewritten with another key. At start the agent verifies the log; on failure it renames the files to `*.broken-<time>`, records `audit.integrity_failure` in the new log and warns. `audit-verify` exits non-zero and reports the number of recorded incidents.
    * **Not detected:** anyone who can use the key (on Windows: any program running as the same user, since DPAPI is per user; administrators; malware) can rewrite everything. Restoring an *older* log together with its older anchor passes, unless you compare against a head noted elsewhere: `status` shows `auditHead`, and `audit-verify --expect <seq>:<hash>` checks that it is still in the log. Nothing is shipped off the machine automatically. Deleting log, anchor **and** key looks like a fresh install.
    * A crash between writing a line and the anchor is accepted; a half-written last line (power loss) is reported as `bad_line`. A log written by the Phase 3 build (unkeyed chain) is reported once and preserved the same way.
12. **Prompts and task text at rest.** A prompt is kept only while its task is *queued* (so it survives a restart); it is deleted when the task starts. In `state.json` the prompt, title, summary and error are AES-256-GCM encrypted (key `state-key` in the secret store), bound to task id, profile, project and queued state. A record that does not decrypt, or a plaintext prompt from an older build, is marked failed and never executed. No SDK session transcript is written (`persistSession: false`, auto memory disabled).
    * Protection = protection of the key: DPAPI on Windows (another user or a copied disk cannot decrypt; programs running as you can). **On macOS/Linux the key is a `0600` file in the agent home, so it only protects a copy of `state.json` without `secrets/`.** If the key is lost, saved titles/summaries become unreadable. Overwritten plaintext from older builds may remain in free disk space or backups. The Claude API itself receives the prompt, and Claude Code hooks or your own tools may keep their own copies.

## 3. Claude integration

| Mode | What it is | Status |
|---|---|---|
| **API task** (`task.start`) | Official `@anthropic-ai/claude-agent-sdk` `query()`; `permissionMode: "default"`, `settingSources: []` (the user's/project's Claude settings and hooks are *not* loaded), `cwd` = project, `env` = profile env only, `canUseTool` → Nexus approvals | Code written against the documented SDK types; **tested only with a fake `query()` injected at the SDK boundary** (`sdkQuery`). The **SDK is not installed** and no real API call was made (no credentials, by decision). |
| **Mock runner** | `provider: "mock"` profile; scripted steps/tool permissions/failures for demos and tests. Always reported as `mock: true` — never presented as Claude | Tested |
| **Claude Code session monitoring** | `nexus-agent hooks install <project>` merges hook entries into `<project>/.claude/settings.local.json` (idempotent, keeps other settings, `hooks uninstall` removes only its own). The relay (`nexus-hook`) forwards only `hook_event_name, session_id, cwd, tool_name, message, source, reason, notification_type` to the loopback API, exits 0 always, 2 s timeout | Tested with the real relay process on Windows. Not tested against a real Claude Code process. |
| Bedrock / Vertex profiles | Env mapping (`CLAUDE_CODE_USE_BEDROCK/VERTEX`) | Written, **untested** |

API tasks vs. existing sessions are different things in the protocol: tasks are `task.*` (Nexus starts and owns them, cost reported); sessions are `session.*` (observed only, Nexus cannot drive them). No claude.ai subscription auth, cookie extraction or undocumented endpoint is used (see `claude-integration.md`).

**Tool policy for API tasks.** Every tool call is decided by a `PreToolUse` hook (`onFailure: "block"`, timeout longer than the permission timeout), because the SDK approves some calls (such as reads in the working directory) without ever calling `canUseTool`. Order:
1. `denyTools`;
2. every path argument goes through `ProjectGuard` (real path, links, secret-file deny-list); `..` and absolute or `~` file patterns are refused;
3. `Bash` and `Grep` are always sent to a person, whatever `autoApproveTools` says (their reach cannot be checked from the arguments);
4. `autoApproveTools`;
5. a `task.permission` event to operators (durable); answer with `task.permission.respond`, list open ones with `task.permission.list`; **silence for `permissionTimeoutSec` = deny**, cancelling the task denies at once.

This is an application-level check, not an OS sandbox: a `Bash` command you approve can do anything your user can. Hook behaviour is as documented by Anthropic and has **not been observed with the real SDK**; `onFailure` needs SDK ≥ 0.3.317.

**Progress and cost.** `task.updated` / progress events carry status, tool name, turn count and cost. The model's text is deliberately not streamed to the hub or app. `usage.summary {days}` returns tasks, cost and tokens per profile (90 days kept), also shown on the `claude-overview` dashboard. Costs are the SDK's estimate; tasks interrupted by a crash are not counted.

## 4. Commands
```jsonc
// agent.json → commands
{ "id": "tests", "label": "Run tests", "project": "repo", "argv": ["npm", "test"], "minRole": "operator", "timeoutSec": 600 }
{ "id": "clean", "label": "Delete build", "project": "repo", "argv": ["npm", "run", "clean"], "destructive": true }   // → approval flow
```
Output is returned (redacted tail) only if the project has `excerpts: true`; otherwise only exit code, duration and size.

## 5. Offline behaviour
* Requests sent while the agent is offline are **never executed**: commands need a live session and expire within 60–120 s ([protocol.md §8](protocol.md)).
* Events produced while the hub is unreachable and marked *durable* (terminal task states, permission requests) are kept in an outbox and sent after reconnect; events for an offline phone go out as sealed messages. Progress events are live-only by design.
* Tasks persisted in `state.json`: after a crash/restart, `running` → `interrupted` (reported), `queued` → failed as expired (send it again).
* Hub outage: the client reconnects with backoff, re-reconciles grants, and the paired phone keeps working through sealed messages until a new live session is negotiated (tested by killing and restarting a real hub on the same port/db).

## 6. Connectors (dashboards)
A connector declares: **data access** (`read`), **actions** (name, min role, destructive/approval, validation, summary), **permissions** (`readRole`), **subscriptions** (push on change), **dashboard metadata** (NDS widgets, see `PROJECT_PLAN.md` §4.1) and a **transformation** (`fields` map → compact mobile payload). Nothing is hard-coded: `ConnectorRegistry.register({type, create})` adds a type; the built-ins are `claude-overview`, `agent-status`, `json-file` (project-confined, re-checked on every read, ≤256 KiB), and `http-json` (agent-side fetch; secret header from the secret store; credentials in URLs refused; redirects refused; ≤1 MiB). All connector output is redacted and capped at 64 KiB.

## 7. CLI
Data sources (`source …`) are described in [core.md](core.md); their security in [security-p2.md](security-p2.md).
Task control, profiles, Claude Code hooks and declared commands belong to **frozen modules that are off by default**; the sections about them apply only after `module enable`.
Set the passphrase right after `init`: changes to projects, profiles and hooks require it ([which commands](security-p1s.md)).
```
nexus-agent init --hub-url wss://… --hub-name <name> --name <agent name>
nexus-agent project add <id> <abs path> [--label x] [--excerpts]   # agent stopped; passphrase
nexus-agent profile add <id> --provider anthropic|bedrock|vertex|mock --projects a,b [--model m]
nexus-agent profile set-key <id>          # key read from stdin; stored encrypted; never echoed
nexus-agent passphrase set|change         # agent stopped; required for every administrative change
nexus-agent enrol                         # agent stopped; redeem the Hub operator's one-time code
nexus-agent mcp-token create <name> --role observer|reader|editor [--values] [--ttl <sec>] | list | revoke <id>
nexus-agent run                           # foreground (use windows-task.ps1 / launchd / systemd to autostart)
nexus-agent pair [--role viewer|operator|admin]   # prints a code; you compare the 6-digit SAS in the terminal
nexus-agent devices | revoke <id> | approvals | approve <id> | deny <id>
nexus-agent hooks install|uninstall <project>                      # passphrase
nexus-agent module enable|disable claude-activity|command-execution   # off by default (agent stopped; passphrase)
nexus-agent config approve                # accept a hand-edited agent.json (agent stopped; passphrase)
nexus-agent state reset                   # set aside state that failed its integrity check (passphrase)
nexus-agent grant <tokenId> <sourceId> hidden|schema|aggregates|rows [--ttl <sec>] | grants
nexus-agent status | stop | retire | identity | audit-verify
```
Global `--home <dir>` (default `%LOCALAPPDATA%\Nexus\agent`, `~/Library/Application Support/Nexus/agent`, `$XDG_CONFIG_HOME/nexus-agent`).

## 8. Platform status and honest limitations

| Item | Windows (this machine) | macOS | Linux / Docker |
|---|---|---|---|
| Code paths (`ProjectGuard`, DPAPI, privilege, CLI) | **Tested** (unit + real processes + real DPAPI + real junction) | Written; **never executed on a Mac** | Written; Docker not installed here → **Dockerfile/compose/systemd unit untested** |
| Secret store | DPAPI CurrentUser — tested | `0600` file in a `0700` dir. **Keychain backend not implemented** ([plan](macos-keychain.md)). Weaker than DPAPI: protected by file permissions only | `0600` file / Docker secrets (path logic unit-tested; not in a container) |
| Elevation check | Tested | `uid==0` (unverified on macOS) | `uid==0` |
| Path guard | Junction/symlink/ADS/reserved-name cases tested | Case-insensitive file systems handled by `isInside`. **Unicode normalization (APFS NFC/NFD) is not handled and untested** — needs a Mac | POSIX symlinks go through the same `realpath` logic; not run on Linux |
| Autostart | `windows-task.ps1` (written; **not run**) | `io.nexus.agent.plist` (**untested**) | `nexus-agent.service` (**untested**) |
| Hooks | Relay tested; real Claude Code not tested | Same (paths use `node` + `dist/hook-relay.js`) | same |
| CI | Matrix `ubuntu/windows/macos` written in `ci.yml`; **never run** (no GitHub repo yet, D5). It is how macOS would first get tested. | | |

Other known gaps (also in `PROJECT_PLAN.md` §11):
* Real Agent SDK path unverified end-to-end: SDK message shapes follow the official docs, but no real run happened. **Install the SDK deliberately** (`pnpm add @anthropic-ai/claude-agent-sdk` in `services/agent`; ≈315 MB platform binary) and run one task with a real key before relying on it. Until then API tasks fail with `sdk_missing` and an actionable message (tested).
* Bedrock/Vertex profiles untested. Cost caps (`maxBudgetUsd`) not implemented.
* `claude-overview` dashboard is data only; the NDS renderer is Phase 5/6.
* Pairing over LAN with TLS pinning is still not implemented (Phase 2 gap).
* Local API listens on TCP loopback; any local process of the same user can read `runtime.json`, but needs the 0600 token file to use it. Named pipes / Unix sockets with ACLs would be tighter (future).
* Audit-log tamper evidence has the limits listed in §2.11.
* Queued prompts are encrypted at rest with the limits listed in §2.12.
* The agent trusts the machine it runs on (see `security.md` §9).

## 9. Test inventory (`services/agent/test`, 121 tests)

| File | What it proves |
|---|---|
| `security.test.ts` (54) | Path guard (traversal, UNC/drive/ADS/reserved/8.3, junction escape, deny-list, listing, excerpts), redaction (11 secret formats + structures), roles, approval binding/expiry/local, command policy (declared only, arg validation, shells refused, env scrubbed, timeout), elevation refusal + real non-elevated check, audit chain + tamper detection, secret stores incl. **real DPAPI**, config validation |
| `claude.test.ts` (14) | SDK runner against a **fake** `query()` (isolation options, result mapping, abort, missing SDK), profile credential separation, task manager, path-confined tool permissions, hooks (monitor + installer), connectors (json-file, http-json with local server, custom type, caps) |
| `integration.test.ts` (21) | Real hub + real agent + scripted app: authentication, wrong-hub refusal, pairing (SAS, single-use, wrong proof, expiry, rejection), RPC over live session and sealed, role enforcement, validation, task lifecycle, 8 concurrent tasks within limit, cancel, errors, permission flow, destructive approval (device + local), no remote shell |
| `attacks.test.ts` (22) | Revocation (live session, sealed, hub-forgetful, offline-hub reconciliation, retire, shutdown), replay (sealed, session, hub re-delivery), tampering, forgery, unknown sender, stale timestamp, multi-user/multi-agent isolation, per-profile credentials, outage + reconnect, offline task recovery, offline-phone event delivery, crash recovery, **nothing secret reaches hub or app** |
| `cli-process.test.ts` (10) | Real `node dist/cli.js` processes on Windows: init, DPAPI storage, key via stdin, run as standard user, local API (token/Origin/Host), terminal pairing with SAS, phone controls the running process, hook relay, local approval of shutdown, audit log intact |

The Claude model itself is never contacted by any test.
