# Security fixes (phase P1S)

Two parts, kept apart on purpose: **what is implemented and tested**, and **what still is not protected**.

## Implemented and tested

"Tested" means an automated test on this Windows machine. It does not mean independently reviewed.

| Control | Where (`services/agent/src/` unless said) | Tests (`services/agent/test/` unless said) |
|---|---|---|
| Commands expire (60 s change/sensitive, 120 s read) by the Core's clock | `security/command-gate.ts`, `rpc.ts` | `p1s.test.ts` |
| Expiry is checked again where the work really starts: after the task queue, after the credential is read, after the SDK is loaded, inside connector actions after any wait | `claude/tasks.ts`, `claude/runner.ts`, `claude/sdk-runner.ts`, `agent.ts`, `connectors/types.ts` | `p1s2.test.ts` |
| A command id executes once, also across restarts. The only second presentation accepted is the identical command using its own approval | `security/command-gate.ts`, `rpc.ts` | `p1s.test.ts`, `p1s2.test.ts` |
| An approval is bound to command id, principal, method, exact parameters and expiry; single use; never outlives the command | `security/approvals.ts` | `p1s2.test.ts`, `security.test.ts`, `integration.test.ts` |
| **The requester never approves.** Every destructive or sensitive action needs a decision from another paired admin device or the passphrase on the Core; `local` ones only the passphrase. An approver that is revoked or demoted before use no longer counts. A device that started a task cannot allow its tool requests | `security/approvals.ts`, `rpc.ts`, `claude/tasks.ts` | `p1s3.test.ts`, `integration.test.ts` |
| The approver is shown every parameter; a request too long to show in full is refused | `rpc.ts` | `p1s3.test.ts` |
| An identical repeat of a command id returns the recorded result (encrypted in `state.json`, kept until the command would have expired) and never runs twice; anything else under that id is `replayed` | `security/command-gate.ts`, `rpc.ts` | `p1s3.test.ts`, `p1s.test.ts` |
| State is created only by `init` and `state reset`; losing both files stops the agent | `state.ts`, `cli.ts` | `p1s3.test.ts`, `cli-process.test.ts` |
| Revoked device ids are also kept in the OS secret store and re-applied at every start | `security/revocations.ts` | `p1s3.test.ts` |
| The old `claude-activity` and `command-execution` modules are off by default | `config.ts`, `modules/claude-activity.ts`, `agent.ts` | `p1s3.test.ts`, `cli-process.test.ts` |
| Passphrase entry at a real terminal (Windows pseudo console): hidden, editable, mismatch and wrong entries refused | `cli.ts` | `cli-tty.test.ts`, `tools/tty-passphrase-test.py` |
| `grant.set`, `grant.list`, `approval.decide` for paired **admin** devices. MCP clients can only file a request; they reach no grant or approval operation | `security/grants.ts`, `agent.ts`, `mcp-gate.ts`, `local-api.ts` | `p1s2.test.ts` |
| AI access per MCP client and source, default `schema`; `aggregates`/`rows` last at most 24 h; `hidden` looks like "not found"; revoking a token drops its grants and requests | same | `p1s2.test.ts` |
| `agent.json` must carry a seal made with a key in the OS secret store; a hand edit is refused until `config approve` | `security/config-seal.ts`, `cli.ts` | `p1s2.test.ts`, `cli-process.test.ts` |
| `state.json` is HMAC authenticated and numbered; edits, truncation, deletion of one file and an older copy are refused, and the files are left as found | `state.ts` | `p1s2.test.ts`, `cli-process.test.ts` |
| Nothing from the Hub mailbox is executed; replies are not queued; tasks still queued at restart expire | `link.ts`, `claude/tasks.ts` | `attacks.test.ts`, `at-rest.test.ts` |
| Closed parameter schema on every Core method, connector action and connector query | `agent.ts`, `connectors/` | `p1s.test.ts` |
| Admin passphrase: salted scrypt, growing delay that survives restarts, one check at a time, fail closed | `security/admin.ts`, `local-api.ts`, `cli.ts` | `p1s.test.ts`, `cli-process.test.ts` |
| MCP tokens: hashed, expiring, three roles with no administrative permission | `security/mcp-tokens.ts`, `mcp-gate.ts` | `p1s.test.ts` |
| Closed Hub enrolment, account isolation, revocation, replay and rate limits | `services/hub/src/` | `services/hub/test/enrolment.test.ts` |
| Shared vectors for Hub enrolment frames and every method, tool and query input | `protocol/test-vectors/contracts-v1.json` | TypeScript and Dart |

MCP tool calls are checked but **not executed**. A permitted read answers `501`; `action_request` files a
pending approval (`202`) and runs nothing even if approved. Execution is phase P3.

### Which CLI commands need the passphrase

| Needs the admin passphrase | Why |
|---|---|
| `project add`, `profile add`, `profile set-key` (agent stopped) | widen what files, credentials and models are reachable |
| `hooks install`, `hooks uninstall` | change a project's Claude Code settings |
| `config approve` (agent stopped) | accepts commands, connectors, hub address and policy edited by hand |
| `state reset` (agent stopped) | discards paired devices, tokens and grants |
| `enrol`, `passphrase change`, `pair`, `revoke`, `approve`, `deny`, `grant`, `mcp-token create/revoke`, `stop`, `retire` | identity and permissions |
| `run --allow-elevated`; `init` once a passphrase exists | removes a safety default |

No passphrase: the very first `init` and `passphrase set` (nothing to protect yet), plain `run` (refuses an
unsealed config), and the read-only `status`, `devices`, `approvals`, `grants`, `mcp-token list`,
`identity`, `audit-verify`. A project path, command or connector cannot be changed without either the
passphrase or `config approve`.

## Remaining limitations

**Software running as the same Windows user, or as administrator, is not stopped.** It can use DPAPI as you,
so it can read the state, config, audit and admin-verifier secrets and then: re-sign an edited `state.json`
or `agent.json`; replace the passphrase verifier; delete it and set a new passphrase; or read the passphrase
as you type it. The integrity checks detect accidental corruption and edits by anything that can write the
files but cannot use your secret store (another OS user with write access, a sync or restore tool, a careless
hand edit). A separate OS account is deferred until after the first release.

Other limits:

* Rollback and deletion: see the next section.
* A crash between the two writes of the very first save is tolerated by accepting an anchor-less file numbered 1.
* A recorded result is not available after a crash during execution or if it exceeds 128 KiB; the repeat
  answers `outcome_unknown` and still does not run.
* Approval needs a second identity: with one admin phone, use the passphrase on the PC. Either way it must
  happen within the command's 60 s. Separation is between identities, not people: **two admin devices
  controlled by the same person do not provide independent human approval.**
* `approval.decide` is a single command from the approving device, with no per-command signature beyond the
  authenticated end-to-end session.
* A paired device is not notified of a pending MCP request; it has to read `approval.list` (120 s window).
* Once running, expiry does not stop work: it limits when work may **start**.
* An installation made before this change needs `config approve` and `state reset` (devices pair again).
* On Windows each new secret read starts PowerShell (DPAPI), so CLI commands take several to tens of seconds.
* The frozen modules are still in the code base. Disabling them does not remove Claude Code hooks already
  installed in projects (their events are refused) or stored task history.
* Without TLS the network sees metadata (who talks to whom, when, sizes).
* The Flutter app does not exist; push providers and any real network deployment are untested.

## State loss, restore and recovery

| What happens | Detected | Result |
|---|---|---|
| State edited or damaged, or one of the two files deleted | yes | agent refuses to start; files left as found |
| Older `state.json` put back over a newer anchor | yes | same |
| Both files deleted | yes (the agent never creates state on its own) | same |
| Older copies of **both** files put back | **no** | the old devices' roles, MCP tokens and grants return; revoked **devices** stay revoked |
| Whole home folder (state and secrets) restored from a backup | **no** | everything returns to that time, revocations included |
| Home folder deleted | it is a new installation | new identity: the Hub must enrol it and every device must pair again; no old trust survives |

**Recovery** (owner only): stop the agent, run `nexus-agent state reset`, type the admin passphrase. Old files
are kept with a `.rejected-<time>` suffix. Devices, MCP tokens and grants are gone: pair every device again.
Revocations are kept. Without a passphrase or with unreadable secrets, recovery is not possible: delete the
home folder and install again.

**After restoring any backup, treat it as untrusted:** run `state reset`, and re-check the revoked list.

**What cannot be done under this threat model:** anything that runs as your Windows user can read, replace
or delete every file and DPAPI secret the agent has. So no local record can prove it is the newest one, and
revocation records cannot be protected against such software. That needs something this user cannot rewrite
(a TPM counter, a service under another account, or a remote witness). None is implemented.

## Not testable in this environment

* macOS and Linux (secret store, terminal input, permissions).
* A person typing in a real console window or Windows Terminal (the test drives a pseudo console).
* A second Windows user or an administrator attacking the files.
* A real network, the Flutter app, push providers, the real Claude SDK.

## Outstanding: direct LAN listener (phase P5)

The listener does not exist, so **LAN security is not verified**. Before it may be called secure, these must exist and pass:

1. Unauthorized connections: unknown key, revoked device, wrong signature, a device of another account, a connection that never authenticates.
2. Peer identity: the app rejects a Core whose key differs from the one pinned at pairing, and the reverse.
3. Malformed input: invalid JSON, oversized and fragmented frames, unknown frame types, data before the handshake, bad AEAD tags.
4. Replay: recorded handshake, recorded session frames, a command re-sent over a new session or the other path (Hub vs LAN).
5. Command lifetime: the same expiry boundaries as above over the listener.
6. Abuse: connection floods, slow senders, many half-open handshakes, per-IP and global limits.
7. Exposure: it binds only to the chosen interface, is off by default, and refuses public interfaces.
8. Browser access: requests carrying `Origin`, wrong `Host`, DNS rebinding.
