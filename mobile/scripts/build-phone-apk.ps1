# Builds the debug APK for a given PUBLIC HTTPS origin (the same build the approved wrapper makes, with the origin as a parameter), checks
# that it can update the installed app in place, and installs only with -Install. Public values only: the Clerk publishable key is read from the
# backend config and passed to the build, never printed.
#   .\scripts\build-phone-apk.ps1 -Origin https://<name>.trycloudflare.com [-Install]
# Never uninstalls, never clears data, never signs anything with a different key (it stops instead).
param(
  [Parameter(Mandatory)][string]$Origin,
  [string]$BackendConfig = (Join-Path $PSScriptRoot '..\..\backend\config.json'),
  [string]$Sdk = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }),
  [string]$Serial = '',
  [switch]$Install
)
$ErrorActionPreference = 'Stop'
if ($Origin -notmatch '^https://[a-z0-9.-]+(:\d+)?$') { throw 'Origin must be an https origin with no path, for example https://name.trycloudflare.com' }
$cfg = Get-Content $BackendConfig -Raw | ConvertFrom-Json
$host64 = $cfg.publishableKey.Substring(8)
$issuerHost = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($host64 + ('=' * ((4 - $host64.Length % 4) % 4)))).TrimEnd('$')
if ($issuerHost -notmatch '^[a-z0-9.-]+\.clerk\.accounts\.dev$') { throw 'issuer host is not a Clerk development host' }
if ($issuerHost -like 'example-*') { throw 'backend\config.json still holds the placeholder Clerk values. Put your own Clerk development values there first (docs/GETTING-STARTED.md).' }
$clientId = $cfg.mobile.clientIds[0]
$defines = @(
  "NEXUS_OAUTH_ISSUER=https://$issuerHost",
  "NEXUS_OAUTH_CLIENT_ID=$clientId",
  "NEXUS_OAUTH_AUDIENCE=$Origin/api/mobile",
  "NEXUS_API_ORIGIN=$Origin"
) | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_)) }
Set-Location (Join-Path $PSScriptRoot '..\android')
$skip = foreach ($abi in 'arm64-v8a', 'armeabi-v7a', 'x86_64') { foreach ($t in 'configureCMakeDebug', 'buildCMakeDebug') { '-x'; ":app:$t[$abi]" } }
$ErrorActionPreference = 'Continue' # gradle writes warnings to stderr
.\gradlew.bat assembleDebug '-Pkotlin.incremental=false' "-Pdart-defines=$($defines -join ',')" @skip
$code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($code -ne 0) { throw "build failed (gradle exit $code)" }
$apk = (Resolve-Path (Join-Path $PSScriptRoot '..\build\app\outputs\flutter-apk\app-debug.apk')).Path
$f = Get-Item $apk
"APK $apk $($f.Length) bytes $($f.LastWriteTime.ToString('s'))"
$apksigner = Join-Path $Sdk 'build-tools\36.0.0\apksigner.bat'
$newCert = (& $apksigner verify --print-certs $apk | Select-String 'SHA-256 digest').ToString().Split(':')[-1].Trim()
"New APK signing certificate SHA-256: $newCert"
$adb = Join-Path $Sdk 'platform-tools\adb.exe'
$devs = & $adb devices
if (-not $Serial) { $first = $devs | Select-String '^(\S+)\s+device$' | Select-Object -First 1; if ($first) { $Serial = $first.Matches[0].Groups[1].Value } }
if (-not ($devs | Select-String "^$Serial\s+device")) { "Phone $Serial is not connected through adb: nothing was installed. The APK above is ready."; return }
$pm = (& $adb -s $Serial shell pm path app.nexus.nexus_mobile | Select-Object -First 1)
if (-not $pm) { "The app is not installed on the phone: a first install is the user's decision. Nothing installed."; return }
$remote = $pm -replace '^package:', ''
$tmp = Join-Path $env:TEMP 'nexus-installed-base.apk'
& $adb -s $Serial pull $remote $tmp | Out-Null
$oldCert = (& $apksigner verify --print-certs $tmp | Select-String 'SHA-256 digest').ToString().Split(':')[-1].Trim()
Remove-Item $tmp -ErrorAction SilentlyContinue
"Installed app signing certificate SHA-256: $oldCert"
if ($oldCert -ne $newCert) { "CERTIFICATES DIFFER: installing would force an uninstall and lose the app's data. Nothing installed."; return }
"Certificates match (package app.nexus.nexus_mobile)."
if ($Install) { & $adb -s $Serial install -r $apk } else { "Run again with -Install to update in place; the app's data is kept." }
