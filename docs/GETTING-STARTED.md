# Getting started on a clean Windows computer

This is the complete, ordered procedure. **Part A** needs no account and no secret and proves the code builds and passes its tests on your machine.
**Part B** connects your own Clerk application and a public address so a phone can really sign in.
Read [NETWORK.md](NETWORK.md) first if you are wondering how a phone reaches a backend: it cannot reach anyone else's computer, and GitHub does not host the backend.

## 0. Requirements

| Tool | Version | Why |
|---|---|---|
| Windows | 10 or 11, x64 | The backend protects its Clerk secret with Windows DPAPI. The backend does **not** run on Linux/macOS. |
| Git | 2.40+ (tested 2.45) | Clone |
| Node.js | **22.14.x** (`>=22.14.0 <23`, see `backend/.node-version`) | Backend |
| npm | 10.x (ships with Node 22) | Backend dependencies |
| Flutter | **3.50.1 stable** (Dart 3.14; `mobile/pubspec.yaml` needs `sdk: ^3.14.0`) | Mobile app |
| JDK | **17** | Android Gradle build |
| Android SDK | `ANDROID_HOME` set; platform-tools, a recent platform (API 34–36), build-tools 36.0.0 | APK build; licences accepted (`flutter doctor --android-licenses`) |
| CMake 3.22.1 (Android SDK Manager) | optional | `flutter build apk` asks for it; `mobile\scripts\build-phone-apk.ps1` skips that empty native step |
| A free Clerk account | Part B only | Sign-in |
| `cloudflared` | optional, Part B | Free public HTTPS tunnel: `winget install --id Cloudflare.cloudflared` |
| ~8 GB free disk | | Gradle + Flutter caches. If your `C:` drive is small, point `PUB_CACHE`, `GRADLE_USER_HOME`, `TEMP` at another drive. |

`scripts\check-prereqs.ps1` checks all of this and changes nothing.

## Part A — build and test (no accounts, no secrets)

```powershell
git clone https://github.com/Abdelrahman-Elfiky/Nexus.git
cd Nexus
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-prereqs.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

`setup.ps1` runs `npm ci` (versions locked in `backend/package-lock.json`), restores the pinned Clerk browser package (`@clerk/clerk-js` 6.50.5, refused unless its SHA-512 matches
`backend/scripts/clerk-pin.mjs`), and runs `flutter pub get` (versions locked in `mobile/pubspec.lock`). `test-all.ps1` runs the repository check, the backend suite
(`npm test`), `flutter analyze` and `flutter test`. Add `-SkipMobile` to either script to work on the backend alone.

A plain `flutter build apk --debug` inside `mobile` (no `--dart-define`) produces a **development** APK that talks to `localhost:8787` (useful with `adb reverse`, see [NETWORK.md](NETWORK.md) option C).
It is not distributable. The scripts below always embed a backend origin, and a **release** build without a valid `https` origin refuses to start (it shows a configuration screen and makes no request).

## Part B — connect your own backend

### B1. Create your Clerk development application (free)
Follow [backend/CLERK-SETUP.md](../backend/CLERK-SETUP.md) (application, Organizations, OAuth scopes, MCP server entry) and [backend/NATIVE-AUTH.md](../backend/NATIVE-AUTH.md)
(the `nexus-mobile` JWT template whose `aud` claim is `nexus-mobile-native-v1`). Stay on the **Development** instance. Do not enable paid features.
You end up with three public values: the **publishable key** (`pk_test_…`), an OAuth **client id** for the mobile app, and (optional) a script client id.

### B2. Put the public values in `backend\config.json`
See [CONFIGURATION.md](CONFIGURATION.md). The file in the repository contains placeholders on purpose; every script refuses to run while they are still there.

### B3. Store your Clerk secret key on this machine
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File backend\scripts\set-secret.ps1
```
Paste the `sk_test_…` key at the hidden prompt. It is saved to `backend\secrets\clerk-secret.dpapi`, encrypted for **your Windows user on this computer** (git-ignored; it cannot be
copied to another machine or user). Never put the key in a file, chat or environment variable. Production keys are refused.

### B4. Start the backend and a free public tunnel
```powershell
winget install --id Cloudflare.cloudflared
powershell -NoProfile -ExecutionPolicy Bypass -File mobile\scripts\start-public-test.ps1
```
The script starts a Cloudflare Quick Tunnel (no account; **a new address every time**), starts the backend with `NEXUS_PUBLIC_ORIGIN` set to it, checks the public address answers
(`/.well-known/oauth-protected-resource/mcp` → 200, unauthenticated `/mcp` → 401) and prints the origin, for example `https://something.trycloudflare.com`.
Logs go to `backend\.state\`. Stop both with the `Stop-Process` line it prints.

Alternative for a stable address: a free Tailscale account with Funnel — see [NETWORK.md](NETWORK.md).

### B5. Register the origin with Clerk
In the Clerk dashboard, the MCP server entry and the mobile OAuth audience use `<origin>/mcp` and `<origin>/api/mobile`. Update them when the origin changes
(procedure: [backend/RUNBOOK-RUNTIME.md](../backend/RUNBOOK-RUNTIME.md) "New address").

### B6. Build the APK for that origin
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-apk.ps1 -Origin https://<your origin>
```
It reads only public values from `backend\config.json`, refuses placeholders, `localhost`, non-`https` origins and secret keys, and writes
`mobile\build\app\outputs\flutter-apk\app-debug.apk`. `-Release` additionally needs your own signing key (`mobile\docs\ANDROID-RELEASE.md`); without it the build stops with an explanation and
**never** falls back to the debug key.

If Gradle reports that CMake 3.22.1 is missing, install it from the Android SDK Manager, or build with `mobile\scripts\build-phone-apk.ps1 -Origin https://<your origin>` (it skips the
empty native step and can update an installed app in place).

### B7. Install and use
Enable USB debugging on the phone, then `adb install -r mobile\build\app\outputs\flutter-apk\app-debug.apk` — or copy the file to the phone and open it. Open Nexus, sign in with a user
from **your** Clerk application, and use the dashboards. A release build shows a clear configuration message instead of starting if it has no valid https backend address.

### B8. Claude (optional)
Add `https://<your origin>/mcp` as a custom connector in Claude (Settings → Connectors), or use [../claude-connector](../claude-connector) for a locked-down Claude Code workspace.
Full flow: [backend/CLAUDE-MCP-INTEGRATION.md](../backend/CLAUDE-MCP-INTEGRATION.md) and [mobile/docs/END-TO-END-TEST-RUNBOOK.md](../mobile/docs/END-TO-END-TEST-RUNBOOK.md).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `backend\config.json still holds placeholders` | Do B1–B2. |
| Server exits at start with a DPAPI or "secret" error | B3 was not run by this Windows user on this computer. |
| App says "This build has no backend address" | A release build made without `NEXUS_API_ORIGIN`; rebuild with `scripts\build-apk.ps1 -Origin …`. |
| App says `NEXUS_API_ORIGIN must be an https address in a release build` | Release builds refuse `http`/localhost by design. |
| Phone cannot sign in after restarting the tunnel | The tunnel address changed: repeat B4–B6 (rebuild and reinstall). |
| `flutter` cannot write to `C:` (disk full) | Set `PUB_CACHE`, `TEMP`, `TMP`, `GRADLE_USER_HOME` to another drive before building. |
| `flutter build apk` fails at CMake | Install CMake 3.22.1 in the SDK Manager or use `build-phone-apk.ps1`. |
