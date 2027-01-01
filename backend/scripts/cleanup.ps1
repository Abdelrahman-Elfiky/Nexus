# Removes this machine's local runtime state for the backend. It NEVER removes source files.
# Revoke and delete things in Clerk FIRST (see CLEANUP.md). Removes: .state, data, secrets, .claude-profile, .npm-cache, node_modules.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'src\server.mjs'))) { throw "Refusing: this does not look like the Nexus backend folder ($root)" }
$targets = '.state', '.state-test-launcher', 'data', 'secrets', '.claude-profile', '.npm-cache', 'node_modules' | ForEach-Object { Join-Path $root $_ } | Where-Object { Test-Path $_ }
if (-not $targets) { "Nothing to remove."; return }
"Will remove:"; $targets | ForEach-Object { "  $_" }
if ((Read-Host "Type DELETE to remove these folders") -ne 'DELETE') { "Nothing removed."; return }
if (Test-Path "$root\.claude-profile") { & "$PSScriptRoot\claude.ps1" mcp logout nexus-poc }
$targets | ForEach-Object { Remove-Item -LiteralPath $_ -Recurse -Force }
"Removed. Source files were not touched."