# Runs every offline check. No account, secret or network is needed (after scripts\setup.ps1). Stops at the first failure.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-all.ps1 [-SkipMobile]
param([switch]$SkipMobile)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
function Step($name, [scriptblock]$body) { ""; "=== $name"; & $body; if ($LASTEXITCODE -ne 0) { throw "FAILED: $name (exit $LASTEXITCODE)" } }

Step 'Repository completeness and secret scan' { Push-Location $repo; try { node scripts/check-repo.mjs } finally { Pop-Location } }
Step 'Backend tests (node --test)' { Push-Location (Join-Path $repo 'backend'); try { npm test } finally { Pop-Location } }
if (-not $SkipMobile) {
  Step 'Mobile: flutter analyze' { Push-Location (Join-Path $repo 'mobile'); try { flutter analyze } finally { Pop-Location } }
  Step 'Mobile: flutter test' { Push-Location (Join-Path $repo 'mobile'); try { flutter test } finally { Pop-Location } }
}
""
'All checks passed.'
