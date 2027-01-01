# Builds and (optionally) installs the DEBUG app with real sign-in configured. Public values only: nothing secret is read, written or built in.
#   .\scripts\build-signin-debug.ps1 -ClientId <the OAuth client id Clerk shows for the "Nexus mobile" application> [-Install]
# DEVELOPMENT ONLY: the audience is localhost, so this build only works against a backend on the same machine (emulator or adb reverse). Use scripts\build-apk.ps1 for anything you hand to another phone.
# The issuer comes from the publishable key in backend\config.json (a public value); the audience is this backend's mobile audience.
param(
  [string]$ClientId = '',
  [string]$BackendConfig = (Join-Path $PSScriptRoot '..\..\backend\config.json'),
  [string]$Adb = (Join-Path $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }) 'platform-tools\adb.exe'),
  [switch]$Install
)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content $BackendConfig -Raw | ConvertFrom-Json
$host64 = $cfg.publishableKey.Substring(8)
$issuerHost = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($host64 + ('=' * ((4 - $host64.Length % 4) % 4)))).TrimEnd('$')
if ($issuerHost -notmatch '^[a-z0-9.-]+\.clerk\.accounts\.dev$') { throw 'config.json: the publishable key does not name a Clerk development instance' }
$defines = @(
  "NEXUS_OAUTH_ISSUER=https://$issuerHost",
  "NEXUS_OAUTH_CLIENT_ID=$ClientId",
  "NEXUS_OAUTH_AUDIENCE=http://localhost:$($cfg.port)/api/mobile",
  "NEXUS_CLERK_PUBLISHABLE_KEY=$($cfg.publishableKey)"
) | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_)) }
Set-Location (Join-Path $PSScriptRoot '..\android')
# The three native CMake tasks are skipped exactly as in the project's usual debug build.
$skip = foreach ($abi in 'arm64-v8a', 'armeabi-v7a', 'x86_64') { foreach ($t in 'configureCMakeDebug', 'buildCMakeDebug') { '-x'; ":app:$t[$abi]" } }
.\gradlew.bat assembleDebug "-Pkotlin.incremental=false" "-Pdart-defines=$($defines -join ',')" @skip
if ($LASTEXITCODE -ne 0) { throw 'build failed' }
$apk = Join-Path $PSScriptRoot '..\build\app\outputs\flutter-apk\app-debug.apk'
Write-Host "Built $apk"
if ($Install) { & $Adb install -r $apk }
