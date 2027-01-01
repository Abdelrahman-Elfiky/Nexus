# Builds the Nexus Android APK from a clean checkout, for ANY machine and ANY backend. Nothing here is specific to one developer or one phone.
#   .\scripts\build-apk.ps1 -Origin https://<your-backend-host> -ClerkPublishableKey pk_test_...   [-Release]
# Public values only: the Clerk PUBLISHABLE key (pk_...) and the backend's https origin. Never pass a secret key (sk_...): the script refuses it.
# Debug (default) needs no signing setup. -Release needs android/key.properties (see docs/ANDROID-RELEASE.md) and stops with an explanation without it.
# Prerequisites: Flutter on PATH, Android SDK (flutter doctor), JDK 17. Run `flutter pub get` once first; it writes android/local.properties for this machine.
param(
  [Parameter(Mandatory)][string]$Origin,
  [Parameter(Mandatory)][string]$ClerkPublishableKey,
  [string]$OAuthClientId = '',
  [switch]$Release
)
$ErrorActionPreference = 'Stop'
if ($Origin -notmatch '^https://[a-z0-9.-]+(:\d+)?$') { throw 'Origin must be an https origin with no path, for example https://nexus.example.com' }
if ($Origin -match '^https://(localhost|127\.|\[::1\])') { throw 'Origin must be the public address of the backend, not this machine.' }
if ($ClerkPublishableKey -match '^sk_') { throw 'That is a Clerk SECRET key. Never put it in an app. Use the publishable key (pk_...).' }
if ($ClerkPublishableKey -notmatch '^pk_(test|live)_[A-Za-z0-9+/=_-]+$') { throw 'ClerkPublishableKey must look like pk_test_... or pk_live_...' }
$b64 = $ClerkPublishableKey.Substring(8)
$issuerHost = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64 + ('=' * ((4 - $b64.Length % 4) % 4)))).TrimEnd('$')
if ($issuerHost -notmatch '^[a-z0-9.-]+\.[a-z]{2,}$') { throw 'The publishable key does not decode to a Clerk host.' }
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $repo
$defines = @("NEXUS_API_ORIGIN=$Origin", "NEXUS_CLERK_PUBLISHABLE_KEY=$ClerkPublishableKey", "NEXUS_OAUTH_ISSUER=https://$issuerHost", "NEXUS_OAUTH_AUDIENCE=$Origin/api/mobile")
if ($OAuthClientId) { $defines += "NEXUS_OAUTH_CLIENT_ID=$OAuthClientId" }
$flags = $defines | ForEach-Object { "--dart-define=$_" }
$mode = if ($Release) { '--release' } else { '--debug' }
$ErrorActionPreference = 'Continue' # flutter writes warnings to stderr
flutter pub get
if ($LASTEXITCODE -ne 0) { throw 'flutter pub get failed' }
flutter build apk $mode @flags
if ($LASTEXITCODE -ne 0) { throw "flutter build apk failed (exit $LASTEXITCODE). If it says CMake 3.22.1 is missing, install it from the Android SDK Manager, or use scripts/build-phone-apk.ps1 which skips that step." }
$ErrorActionPreference = 'Stop'
$apk = Join-Path $repo ("build\app\outputs\flutter-apk\app-" + $(if ($Release) { 'release' } else { 'debug' }) + ".apk")
$f = Get-Item $apk
"APK: $apk ($($f.Length) bytes, $($f.LastWriteTime.ToString('s')))"
"Backend origin built in: $Origin"
"Install on a phone with USB debugging:  adb install -r `"$apk`"   (or copy the file to the phone and open it)"
