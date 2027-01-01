# Runs every automated test suite in the repository. Exit code is non-zero if any suite fails.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$failed = @()

Push-Location $root
try {
    Write-Host '== TypeScript: build (protocol, hub, then agent) ==' -ForegroundColor Cyan
    pnpm -r run build;     if ($LASTEXITCODE -ne 0) { $failed += 'ts-build' }

    Write-Host '== TypeScript: typecheck + tests (protocol, hub, agent) ==' -ForegroundColor Cyan
    pnpm -r run typecheck; if ($LASTEXITCODE -ne 0) { $failed += 'ts-typecheck' }
    pnpm -r run test;      if ($LASTEXITCODE -ne 0) { $failed += 'ts-test' }

    Write-Host '== Dart: nexus_protocol ==' -ForegroundColor Cyan
    Push-Location packages/nexus_protocol
    dart analyze --fatal-infos; if ($LASTEXITCODE -ne 0) { $failed += 'dart-analyze' }
    dart test;                  if ($LASTEXITCODE -ne 0) { $failed += 'dart-test' }
    Pop-Location
} finally {
    Pop-Location
}

if ($failed.Count -gt 0) { Write-Host "FAILED: $($failed -join ', ')" -ForegroundColor Red; exit 1 }
Write-Host 'All suites passed.' -ForegroundColor Green
