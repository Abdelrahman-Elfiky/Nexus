# Starts the Nexus backend on this computer (foreground). Needs your own Clerk values in backend\config.json and your Clerk
# secret key stored once with backend\scripts\set-secret.ps1. Nothing secret is read from a .env file.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-backend.ps1 [-Origin https://<your public host>]
# Without -Origin the backend listens for local use only (MCP resource http://localhost:8787/mcp); a phone cannot reach that.
param([string]$Origin = '')
$ErrorActionPreference = 'Stop'
$backend = Resolve-Path (Join-Path $PSScriptRoot '..\backend')
$cfg = Get-Content (Join-Path $backend 'config.json') -Raw | ConvertFrom-Json
$b64 = $cfg.publishableKey.Substring(8)
$host64 = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64 + ('=' * ((4 - $b64.Length % 4) % 4)))).TrimEnd('$')
if ($host64 -like 'example-*' -or "$($cfg.mobile.clientIds)" -match 'REPLACE_WITH') { throw 'backend\config.json still holds placeholders. Create your Clerk development application and fill it in first (docs\CONFIGURATION.md).' }
if (-not (Test-Path (Join-Path $backend 'secrets\clerk-secret.dpapi'))) { throw 'No Clerk secret stored on this machine. Run once: powershell -File backend\scripts\set-secret.ps1 (hidden prompt).' }
if (-not (Test-Path (Join-Path $backend 'node_modules'))) { throw 'Dependencies are not installed. Run scripts\setup.ps1 first.' }
if ($Origin) {
  if ($Origin -notmatch '^https://[a-z0-9.-]+(:\d+)?$') { throw 'Origin must be a plain https origin with no path.' }
  $env:NEXUS_PUBLIC_ORIGIN = $Origin
}
# Optional non-secret settings for THIS run, from backend\.env (KEY=VALUE lines; the file is git-ignored). Secret-looking names are refused.
$envFile = Join-Path $backend '.env'
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*(#|$)') { continue }
    if ($line -notmatch '^\s*(NEXUS_[A-Z0-9_]+)\s*=\s*(.*)$') { throw "backend\.env: unsupported line (only NEXUS_* names): $line" }
    if ($Matches[1] -match 'SECRET|KEY|TOKEN|PASSWORD') { throw "backend\.env must not hold secrets ($($Matches[1])). Use set-secret.ps1." }
    Set-Item -Path "env:$($Matches[1])" -Value $Matches[2].Trim()
  }
}
Set-Location $backend
node src/server.mjs
