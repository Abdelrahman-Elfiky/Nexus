# Builds the Nexus Android APK for YOUR backend. Reads only public values from backend\config.json; refuses placeholders, localhost and secret keys.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-apk.ps1 -Origin https://<your public backend host> [-Release]
# Debug (default) needs no signing setup. -Release needs mobile\android\key.properties (docs\ANDROID-RELEASE: mobile\docs\ANDROID-RELEASE.md).
# Prerequisites: scripts\check-prereqs.ps1. Output: mobile\build\app\outputs\flutter-apk\app-debug.apk (or app-release.apk).
param(
  [Parameter(Mandatory)][string]$Origin,
  [switch]$Release
)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
$cfg = Get-Content (Join-Path $repo 'backend\config.json') -Raw | ConvertFrom-Json
$clientId = @($cfg.mobile.clientIds)[0]
if ("$($cfg.publishableKey)" -notmatch '^pk_test_' -or "$clientId" -match 'REPLACE_WITH') { throw 'backend\config.json still holds placeholders. Fill in your own Clerk values first (docs\CONFIGURATION.md).' }
$b64 = $cfg.publishableKey.Substring(8)
$issuerHost = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64 + ('=' * ((4 - $b64.Length % 4) % 4)))).TrimEnd('$')
if ($issuerHost -like 'example-*') { throw 'backend\config.json still holds the placeholder Clerk publishable key.' }
$args = @('-Origin', $Origin, '-ClerkPublishableKey', $cfg.publishableKey, '-OAuthClientId', $clientId)
if ($Release) { $args += '-Release' }
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'mobile\scripts\build-apk.ps1') @args
if ($LASTEXITCODE -ne 0) { throw "APK build failed (exit $LASTEXITCODE)" }
