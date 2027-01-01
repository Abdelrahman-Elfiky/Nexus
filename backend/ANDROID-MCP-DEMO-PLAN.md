# Android MCP demonstration: assessment and plan (no implementation yet)

Date: 2026-12-23. Status: **assessment only. Nothing was built, installed, committed or changed in either project.** Mobile-auth M2+ stays paused. Approved architecture decisions are untouched; the dev authentication below is a clearly separate, throw-away stand-in.

## 1. What I verified (read-only)

### Backend `backend`
- **MCP works end to end today** (official-client tests, 460 tests, 4 of 5 runs green; one known flaky test). `/mcp` is Streamable HTTP, read-only, exactly two tools offered: `destination_list` (id, name, aliases, description, group names, mode, host) and `nexus_status` (connected + code). Write tools are on no surface (enforced at startup by `src/tool-registry.mjs`).
- **The server listens on loopback only** (`127.0.0.1` and `::1`, `src/app.mjs` `listen`). A phone cannot reach it over Wi-Fi as it stands.
- **Authentication is Clerk only** (`src/server.mjs`: real Clerk verifiers, real membership lookups). Nothing lets a phone obtain a token today. The test suite uses offline verifiers with a throw-away key (`test/helpers.mjs`); that pattern is the safe basis for a dev mode.
- **MCP tools return `consent_required` until a person grants consent**, and a grant requires (a) the organization's sharing switch ON, (b) a held instance lock, (c) a verified browser-session token calling `/api/consent` from the server's own origin, (d) the client having been seen by `/mcp` first (`src/consent.mjs`, `src/tools.mjs`). **This collides with "egress and sharing remain OFF"; see decision D-1.**
- Origin rule: any request with an `Origin` header is refused on `/mcp`. A native client sends none, so this is fine.
- Android-relevant: the token audience must equal the MCP address `http://localhost:8787/mcp` (`config.json` port 8787).

### Flutter app `mobile`
- Builds and has tests; **no network code at all** (README: "makes no network requests"). Runs on synthetic demo dashboards. Git: 3 commits, one untracked scratch test (`test/zz_shots_test.dart`, left alone).
- Clean seams already exist: `DashboardRepository`, `AppScope` (service wiring), `LoadStatus {loading, ready, empty, offline, error}`, `OfflineException`, `RepositoryException` (safe message, never bodies). The Integrations screen currently says "This build cannot connect to any source".
- Android: debug manifest already has `INTERNET`; the **main manifest has none**, so a release build cannot use the network at all (good default). No cleartext/network-security config exists. `allowBackup=false`.
- A debug APK exists in `build/` (age unknown, not trusted). No new package is needed: `dart:io HttpClient` is in the SDK; no token storage is needed if tokens live in memory only.

### This PC and toolchain
- Flutter 3.50.1 (Dart 3.14) at `C:\src\flutter`; Android SDK at `%LOCALAPPDATA%\Android\Sdk` (platforms 34-36, build-tools 35/36, platform-tools with `adb`); `JAVA_HOME` = JDK 17 (the `java` on PATH is 10, Gradle should use JAVA_HOME; to confirm). CMake 3.22.1 is **not** in the SDK, so the README's Gradle fallback command is needed.
- PC Wi-Fi address <lan-ip> (/24). **`adb devices` shows no phone attached right now.** Phone model, Android version and cable are unknown to me.
- Not yet verified: `flutter doctor`, that the APK builds today, that Gradle picks JDK 17.

## 2. Shortest safe path (recommended design)

**Transport: USB (or Android "Wireless debugging") plus `adb reverse tcp:8787 tcp:8787`.** The phone then reaches the PC server as `http://localhost:8787` through the debug bridge. Consequences: the backend stays on loopback (no new listening address, no Windows firewall rule, nothing on the LAN or internet), the token audience `http://localhost:8787/mcp` stays valid unchanged, and no change to `src/app.mjs` is needed. Wireless debugging satisfies "over the local network" without exposing the server. Direct Wi-Fi access to the server (bind to <lan-ip>, firewall rule, audience/Host changes) is the larger, riskier alternative and is **not** recommended for a first demo.

**Dev-only backend entry: new file `src/dev-mobile-server.mjs`** (never imported by `server.mjs` or `app.mjs`; refuses to start unless `NEXUS_DEV_MOBILE=1`, loopback port, and not production):
- generates a fresh RSA key per run **in memory only** (revocation = stop the process; all tokens die);
- own temporary data directory under `.state/dev-mobile-*` (never `data/store.json`, never `data/egress-switches.json`), synthetic org/user and 3-4 synthetic destinations, no AI provider configured, instance lock held;
- wraps `createApp` in a small handler adding one extra route, `POST /dev/pair`: an 8-character one-time pairing code printed only on the PC console (5 min, single use, 5 attempts, then locked) returns a **15-minute MCP token** (`at+jwt`, read scope only, client id `nexus-mobile-dev`) and a **15-minute session token** (needed because consent is a human action from a session, exactly as in the real design);
- the real consent layer, real authorization, real tool registry and real tenant isolation are used unchanged. Only the identity source differs.

**Auth flow on the phone:** type the pairing code shown on the PC, receive the two short-lived tokens, hold them in memory only (app restart = pair again; no secure storage and no persisted secret in this milestone). Tokens are not in source, not in logs, not in screenshots.

**Flutter side:** a debug-only connection feature, compiled out of release (`kDebugMode`/`assert` gate plus the release manifest has no INTERNET permission and no cleartext config, which I will verify on the built release APK).

## 3. Decisions I need from you (before any code)

- **D-1 (the important one): the sharing switch.** MCP results cannot be returned without a consent grant, and a grant needs the organization switch ON. Proposal: the switch is turned ON **only inside the dev server's own throw-away data directory for its synthetic organization**; `data/` (the real store and switches file) stays untouched with sharing OFF; no provider exists so nothing can reach Claude/Anthropic; the only recipient is your phone via the debug bridge. This is a deliberate, scoped exception to "egress and sharing remain OFF" and I will not do it without your explicit yes. The alternatives (a consent bypass for the phone, or a new non-MCP read route) would weaken the consent layer or stop being MCP, so I advise against them.
- **D-2:** USB cable with `adb reverse` (recommended, simplest) versus Wireless debugging with `adb reverse` (same security, needs Android 11+ and pairing). Also tell me the phone model and Android version.
- **D-3:** OK to add the new Flutter files and a **debug-only** cleartext allowance for `localhost` (no other host) in `android/app/src/debug/`. Nothing in `main/` or `release` changes.

## 4. Milestones (each ends with something visible on the phone)

**D0. Phone and toolchain, no code (~30 min).** Enable Developer options and USB debugging, connect, `adb devices` shows the phone, `flutter doctor`, build the **existing** debug APK with the README Gradle command, install it. *Visible: the current Nexus demo app (synthetic dashboards) runs on your phone.* Gate: if the build or install fails, we fix the toolchain before anything else. No source change.

**D1. Dev backend and a reachable address.** Create `src/dev-mobile-server.mjs`, `test/dev-mobile.test.mjs` (pairing success, single use, expiry, lockout, wrong code, tokens rejected by a normal server, `server.mjs`/`app.mjs` contain no dev route, startup refused without the env flag or on a non-loopback port), runbook `DEV-MOBILE-DEMO.md`. Start it, run `adb reverse`. *Visible: the phone's browser opens `http://localhost:8787/.well-known/oauth-protected-resource` and shows the Nexus metadata JSON; the PC console shows the pairing code.*

**D2. Connection screen and states.** Flutter: `lib/features/connection/` (domain: `ConnectionState`; data: `DevPairingClient`, `HttpMcpClient` on `dart:io`; presentation: connect screen), wire in `scope.dart`/`main.dart`, link from the Account or Integrations screen, debug network-security config. States: *Not connected, Connecting, Connected, Wrong or expired code, Backend unreachable, Session expired*. *Visible: you enter the code and the screen shows Connected; stop the server and it shows Unreachable; a wrong code shows a clear refusal.*

**D3. MCP read-only tools on screen.** `lib/features/mcp/`: `McpClient` (JSON-RPC `initialize`/`tools/list`/`tools/call`, only these two tool names allowed client-side), a "Backend tools" screen with `nexus_status` and `destination_list` buttons, loading/empty/error states, and the **consent prompt** (state `consent_required` shows a plain explanation and a Grant button that calls `/api/consent` as the person; Revoke button). *Visible: tap Run on `nexus_status` and see the real response; tap `destination_list` and see the synthetic destinations returned by the server; Revoke makes the next call show consent required again.*

**D4. Hardening and sign-off checklist.** Release-build check (no INTERNET permission, no cleartext config, dev code absent), docs, full backend suite plus Flutter `analyze`/`test`, final review. *Visible: the checklist below all green, and a screenshot-free demo script you can follow.*

## 5. Files that will change

`backend` (all new; **no existing source touched**): `src/dev-mobile-server.mjs`, `test/dev-mobile.test.mjs`, `DEV-MOBILE-DEMO.md`. (`package.json` is not changed; run with `node` and the env flag.)

`mobile`: new `lib/features/connection/**`, `lib/features/mcp/**`, tests under `test/`, `android/app/src/debug/res/xml/network_security_config.xml`; **edited**: `lib/app/scope.dart`, `lib/main.dart`, one entry point in `lib/features/account/presentation/account_screen.dart` (or Integrations screen), `android/app/src/debug/AndroidManifest.xml`. `pubspec.yaml` unchanged (no packages). `main` and `release` Android manifests unchanged.

## 6. Exact commands (to be confirmed at D0/D1; nothing has been run)

PC, backend (new terminal, repo root):
```powershell
$env:NEXUS_DEV_MOBILE = "1"; node src/dev-mobile-server.mjs   # prints the one-time pairing code on this console only
```
Bridge and install (platform-tools on PATH or full path `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`):
```powershell
adb devices
adb reverse tcp:8787 tcp:8787
```
Build (from `mobile\android`, README fallback because CMake is missing):
```powershell
.\gradlew.bat assembleDebug -x ":app:configureCMakeDebug[arm64-v8a]" -x ":app:buildCMakeDebug[arm64-v8a]" -x ":app:configureCMakeDebug[armeabi-v7a]" -x ":app:buildCMakeDebug[armeabi-v7a]" -x ":app:configureCMakeDebug[x86_64]" -x ":app:buildCMakeDebug[x86_64]"
adb install -r ..\build\app\outputs\flutter-apk\app-debug.apk
```
Stop: close the server console (tokens die with it), then `adb reverse --remove tcp:8787`.

## 7. Security checks that must pass before you use the app

1. Server bound to loopback only (`netstat` shows no `0.0.0.0` or `<lan-ip>` listener on 8787); no firewall rule added.
2. `data/store.json` hash unchanged (`c5c6adcc...`), no `data/egress-switches.json`; the dev server wrote only under `.state/dev-mobile-*`.
3. No provider configured; log shows no outbound connection (no Clerk, no Anthropic call).
4. Dev entry refuses to start without `NEXUS_DEV_MOBILE=1`; `server.mjs` and `app.mjs` contain no reference to it (test-enforced).
5. Pairing code single use, 5 min, lockout after 5 wrong tries; tokens expire in 15 min, stop on server restart.
6. A token from the dev server is rejected by a normal server (different key); the OAuth token cannot call browser routes and the session token cannot call `/mcp` (the existing route matrix still passes unchanged).
7. `tools/list` returns exactly `destination_list` and `nexus_status`; the app refuses any other tool name client-side; no write route is ever called.
8. Source scan: no token, key or secret literal in either repo; tokens never logged or persisted; `git status` shows only the intended files.
9. Release APK: no `INTERNET` permission, no cleartext config, no dev classes; debug APK is the only one that can connect.
10. Full backend suite and Flutter analyze/test green (known flaky test reported honestly).
11. Consent: calls return `consent_required` before the person grants and again after Revoke.

## 8. Risks and unknowns (stated, not hidden)
- Phone model, Android version, cable/wireless support unknown; no device is attached at the moment.
- The existing APK and Gradle/JDK 17 build are unverified; D0 exists to find out.
- Whether a plain JSON POST to `/mcp` without an `initialize` handshake is accepted is evidenced by the route matrix (`tools/list` returned 200 for a valid token), but the client will be tested against the real server in D3 before I claim it works.
- Wireless debugging disconnects occasionally; USB is more reliable.
- The dev token flow is a stand-in; when M2+ mobile auth is approved the connection feature is retargeted at the real sessions, and `dev-mobile-server.mjs` is deleted.

## 9. Stop point
Nothing implemented. Waiting for your answers to D-1, D-2, D-3 and your approval to start **D0 and D1 only**.
