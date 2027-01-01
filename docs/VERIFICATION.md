# Verification status

What was actually run, on what, and what was **not**. Nothing here is simulated. Dates and machine: a Windows 11 PC, standard user, Node 22.14.0, npm 10.9.2, Flutter 3.50.1, JDK 17, Android SDK (build-tools 36.0.0), working from a **fresh `git clone`** of this repository into an empty folder.

## Passed

| Check | Result |
|---|---|
| `node scripts/check-repo.mjs` (required files, forbidden files, secret patterns, personal paths/hosts, placeholder config, https-only release guard present) | passed, 685 files |
| `scripts\check-prereqs.ps1` | passed (JDK is found through `JAVA_HOME`) |
| `scripts\setup.ps1` (`npm ci` in `backend`, `setup-clerk`, `flutter pub get` in `mobile`) | exit 0 |
| Backend suite `npm test` (`node --test`) | 787 tests: 786 pass, 1 skipped (needs customer CSV files that are not in the repository), 0 fail - on the last of several full runs (see the note below) |
| `flutter analyze` in `mobile` | no issues |
| `flutter test` in `mobile` | 406 tests passed, 7 skipped by the tests themselves, 0 fail |
| Android **debug** APK via `mobile\scripts\build-apk.ps1 -Origin https://<test origin>` | built (about 161 MB); the test origin and OAuth client id are present in the compiled Dart code; `localhost:8787` is not; the manifest has the INTERNET permission; signed with the Android debug key |
| Release build **without** `android/key.properties` | fails with a clear message; it never falls back to the debug key |
| Release build/`build-apk` guards | placeholder config refused; `https://localhost…` refused; a `sk_…` secret key refused |
| Release app with no `NEXUS_API_ORIGIN` or an `http` origin | refuses to start (covered by `release_backend_config_test.dart`) |

Problems found by this run and fixed in the repository: an old `java` on `PATH` hid the JDK 17 that Gradle uses; two backend tests read the git-ignored `backend/data` folder that does not exist after a clone; one SQLite timing limit was too tight when the whole suite runs in parallel (it passes alone in about 45 ms); one unused import in a Flutter test.

Reliability note (honest): the backend suite is load-sensitive when it runs all test files in parallel. Across the full runs in the clean clone the failure counts were: 77 (packages missing, before `npm ci`), 4, 1, 3, 1 and finally 0. Every failing test passed when run alone. Causes found and fixed: a missing git-ignored `backend/data` folder (2 tests), a wall-clock limit on the SQLite point-change test (now 250 ms; it takes about 10-45 ms alone), and an unhandled socket error in the `supervisor-runtime` foreign-port test. `laptop-sources` failed once under load and passed alone; it was not changed. If a test fails on a busy machine, re-run that file alone (`node --test test/<file>`) before treating it as a real failure.

## NOT tested (do not assume these work)

- **A second phone connecting to a backend.** No second phone, no second developer's Clerk application and no public tunnel were used. The network path in [NETWORK.md](NETWORK.md) is documented from the code and from the maintainer's own setup, not proven for a new developer.
- **Real sign-in with Clerk** from a build made from this repository (the repository ships placeholders instead of a real Clerk instance).
- **A signed release APK**: no keystore exists in the repository or was created.
- **Claude connecting to the MCP endpoint from this repository's `claude-connector/` folder.** The hook command in `claude-connector/.claude/settings.json` (`$CLAUDE_PROJECT_DIR` form) has not been run in a live Claude session.
- **The GitHub Actions workflow** `.github/workflows/ci.yml`: written, never run on GitHub.
- **The `legacy/hub-agent` pnpm test suite** (first-generation code, kept for reference and for `backend/scripts/sync-vendor.mjs`).
- **macOS / Linux**: the backend is Windows-only (its Clerk secret is protected with Windows DPAPI).

## Repeat it yourself

```powershell
git clone https://github.com/Abdelrahman-Elfiky/Nexus.git
cd Nexus
powershell -ExecutionPolicy Bypass -File scripts\check-prereqs.ps1
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```
