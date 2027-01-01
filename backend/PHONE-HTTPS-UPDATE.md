# In-place phone update to the HTTPS origin (procedure and recovery)

Build: `mobile\build\app\outputs\flutter-apk\app-debug.apk` (origin and OAuth audience are the tunnel origin and `<origin>/api/mobile`).

Pre-checks (phone attached, nothing changed):
1. `adb devices` shows <phone-serial>.
2. `adb shell dumpsys package app.nexus.nexus_mobile` -> versionCode/signing present.
3. `apksigner verify --print-certs` of the new APK: certificate SHA-256 must equal the installed package's. If they differ, STOP (installing would force an uninstall and lose data).
4. Optional safety: `adb backup` is not relied on; app data stays because `install -r` keeps it.

Update: `adb -s <phone-serial> install -r app-debug.apk` (never `uninstall`, never `pm clear`).

Expected after update: stored sign-in has the OLD audience; the backend rejects it (401). The app then shows signed out; sign in once (Google) to get a token for the new audience. Dashboards and uploaded sources live on the backend and are untouched.

Recovery: if sign-in is refused because Clerk rejects the new `resource`, the app is unchanged functionally; reinstalling the previous APK with `install -r` (same signature) restores the USB-localhost build. Nothing on the backend needs rollback.

Then (user): unplug USB, open the app over HTTPS, grant consents T0->T3 in the app, approve shares.
