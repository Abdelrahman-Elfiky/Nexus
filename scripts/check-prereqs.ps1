# Checks the tools Nexus needs on this machine. Changes nothing. Exit code 1 when something required is missing.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-prereqs.ps1 [-SkipMobile]
param([switch]$SkipMobile)
$ErrorActionPreference = 'Continue'
$failed = $false
function Report($name, $ok, $detail, $required = $true) {
  $tag = if ($ok) { 'OK     ' } elseif ($required) { 'MISSING' } else { 'optional' }
  "{0,-8} {1,-22} {2}" -f $tag, $name, $detail
  if (-not $ok -and $required) { $script:failed = $true }
}
function First($cmd) { $c = Get-Command $cmd -ErrorAction SilentlyContinue; if ($c) { $c.Source } else { $null } }

if ($env:OS -ne 'Windows_NT') { Report 'Windows' $false 'the backend stores its Clerk secret with Windows DPAPI and only runs on Windows' }
else { Report 'Windows' $true ([Environment]::OSVersion.VersionString) }

$node = First 'node'
if ($node) { $v = (& node --version).TrimStart('v'); $ok = ([version]$v -ge [version]'22.14.0') -and ([version]$v -lt [version]'23.0.0'); Report 'Node.js' $ok "$v (need >=22.14.0 and <23)" }
else { Report 'Node.js' $false 'not found. Install Node 22.14.x (https://nodejs.org)' }
Report 'npm' ([bool](First 'npm')) $(if (First 'npm') { (& npm --version) } else { 'comes with Node.js' })
Report 'git' ([bool](First 'git')) $(if (First 'git') { (& git --version) } else { 'https://git-scm.com' })

if (-not $SkipMobile) {
  $fl = First 'flutter'
  Report 'Flutter' ([bool]$fl) $(if ($fl) { ((& flutter --version 2>$null | Select-Object -First 1) -join ' ') } else { 'not found on PATH. Need Flutter 3.50.x (Dart 3.14): https://docs.flutter.dev/get-started/install/windows/mobile' })
  # Gradle uses JAVA_HOME first, so check that one (an old `java` earlier on PATH does not matter when JAVA_HOME is right).
  $java = if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME 'bin\java.exe'))) { Join-Path $env:JAVA_HOME 'bin\java.exe' } else { First 'java' }
  $jv = if ($java) { (& $java -version 2>&1 | Select-Object -First 1) } else { $null }
  Report 'JDK 17' ([bool]($jv -and "$jv" -match '"17\.')) $(if ($jv) { "$jv (need 17; found via $(if ($env:JAVA_HOME) { 'JAVA_HOME' } else { 'PATH' }))" } else { 'not found. Install a JDK 17 and set JAVA_HOME' })
  $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
  Report 'Android SDK' (Test-Path (Join-Path $sdk 'platforms')) "$sdk (set ANDROID_HOME if it lives elsewhere; run 'flutter doctor --android-licenses' once)"
  Report 'adb' ([bool]((First 'adb') -or (Test-Path (Join-Path $sdk 'platform-tools\adb.exe')))) 'needed only to install the APK from this computer' $false
}
Report 'cloudflared' ([bool](First 'cloudflared')) "needed only for the free public tunnel: winget install --id Cloudflare.cloudflared" $false
$free = (Get-PSDrive -Name (Get-Location).Drive.Name -ErrorAction SilentlyContinue).Free
if ($free) { Report 'Disk space' ($free -gt 8GB) ("{0:N1} GB free on this drive (an Android build needs several GB)" -f ($free / 1GB)) $false }
""
if ($failed) { 'Some required tools are missing. See docs/GETTING-STARTED.md.'; exit 1 } else { 'All required tools are present.'; exit 0 }
