# Plan: macOS Keychain secret backend

**Status: not implemented, nothing here has been run on a Mac. Nexus does not claim macOS security
parity with Windows.**

## Today's gap

On macOS the agent uses `FileSecretStore`: files with mode 0600 under
`~/Library/Application Support/Nexus/agent/secrets`. API keys, the agent identity, `state-key` and
`audit-key` are readable by any process of the same user and by anyone holding a copy or backup of
that directory. So on macOS, prompt encryption only protects `state.json` copied *without* `secrets/`,
and the audit log's tamper evidence only holds against someone who cannot read `secrets/`.

## Design

A `KeychainSecretStore implements SecretStore` (`services/agent/src/secrets.ts`):

- Generic-password items, service `io.nexus.agent.<hash of agent home>`, account = secret ref, so
  several agent homes do not collide. Login keychain.
- `has()` must look up attributes only, never read the value.
- Secrets never appear in process arguments. Candidate mechanisms, to be decided on the Mac:
  1. `/usr/bin/security -i`, commands fed on stdin. No build step. To verify: quoting, maximum length,
     exit codes. Limitation: the item's access list trusts `security`, so other processes of the user
     can read it through the same tool.
  2. A small Swift helper over `SecItem*`, spoken to over stdin/stdout. Per-application access control,
     but needs Xcode command-line tools to build and a stable code signature (ad-hoc signatures change
     per build and re-prompt). Preferred for release if a signing identity is available.
- Fail closed: if the keychain is locked or access is denied, the agent refuses to start with a clear
  message. It must never fall back to the file store silently.
- `defaultSecretStore`: `darwin` → Keychain (still wrapped by `EnvSecretStore` for explicit
  environment/`/run/secrets` overrides). Windows (`DpapiSecretStore`) is not touched.

## Migration

On first start, for each `*.secret` file: write to Keychain, read back and compare, only then delete
the file. Any mismatch aborts and keeps the files. Deleting is not secure erasure (APFS snapshots,
Time Machine): tell the user to rotate API keys.

## Acceptance tests (all on a real Mac)

1. set/get/has/delete round trip, unicode and 4 KiB values.
2. No secret in `ps` output during operations; none left under the agent home.
3. Locked keychain and denied access → agent does not start, nothing overwritten.
4. launchd user agent after reboot can read the items (LaunchAgent, not LaunchDaemon; headless/SSH
   sessions may find the login keychain locked — document the outcome).
5. Migration from files, including an interrupted migration.
6. Full agent suite, plus the `ProjectGuard` cases on a case-insensitive APFS volume.

Only after these pass may the documentation say macOS secrets are OS-protected.
