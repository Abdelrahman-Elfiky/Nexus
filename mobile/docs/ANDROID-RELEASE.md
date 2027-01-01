# Android release signing

A release build is signed with YOUR key, read from `android/key.properties`. That file and any keystore (`*.jks`, `*.keystore`) are git-ignored; never commit them,
paste them into chat, or put them in a build log. Debug builds do not need any of this. A release build without it fails with "Release signing is not configured";
it never falls back to the debug key.

## One-time setup (on your own machine)
1. Create a keystore somewhere OUTSIDE the repository (keep a backup: with a lost key you can no longer update the app, unless you use Play App Signing):

       keytool -genkey -v -keystore C:\Keys\nexus-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias nexus-upload

   `keytool` asks for the passwords and your details itself.
2. Create `android/key.properties` (this exact shape; replace the placeholders):

       storeFile=C:/Keys/nexus-upload.jks
       storePassword=<your keystore password>
       keyAlias=nexus-upload
       keyPassword=<your key password>

   `storeFile` may be absolute (use `/` on Windows) or relative to `android/app`.
3. Build: `flutter build appbundle --release --dart-define=NEXUS_API_ORIGIN=https://<your stable hostname>` (or `apk`).

Notes: the release manifest declares INTERNET (HTTPS to the backend only; cleartext HTTP exists only in debug builds). The application id (`app.nexus.nexus_mobile`) and the sign-in
redirect (`app.nexus.mobile://oauth2redirect`) are unchanged. A release build is signed with a different key than the installed development app, so it cannot update that app in place; this is expected.
