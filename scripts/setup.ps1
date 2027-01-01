# Installs the locked dependencies. Needs the network. Creates no account and stores no secret.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1 [-SkipMobile]
param([switch]$SkipMobile)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
$sw = if ($SkipMobile) { @('-SkipMobile') } else { @() }
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'check-prereqs.ps1') @sw
if ($LASTEXITCODE -ne 0) { throw 'Prerequisites are missing (see above).' }

Push-Location (Join-Path $repo 'backend')
try {
  'Backend: npm ci (locked versions from package-lock.json)'
  npm ci
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
  'Backend: restoring the pinned Clerk browser package (verified by SHA-512)'
  node scripts/setup-clerk.mjs
  if ($LASTEXITCODE -ne 0) { throw 'setup-clerk failed' }
  node scripts/setup-clerk.mjs --check
  if ($LASTEXITCODE -ne 0) { throw 'Clerk package check failed' }
} finally { Pop-Location }

if (-not $SkipMobile) {
  Push-Location (Join-Path $repo 'mobile')
  try {
    'Mobile: flutter pub get (locked by pubspec.lock)'
    flutter pub get
    if ($LASTEXITCODE -ne 0) { throw 'flutter pub get failed' }
  } finally { Pop-Location }
}
''
'Setup finished. Next: scripts\test-all.ps1, then docs\GETTING-STARTED.md to connect a real Clerk application.'
