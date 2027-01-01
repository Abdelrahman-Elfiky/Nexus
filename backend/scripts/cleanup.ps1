# Removes all local test state, including this whole folder. Revoke and delete things in Clerk FIRST (see CLEANUP.md).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ((Split-Path -Leaf $root) -ne 'nexus-poc') { throw "Refusing: this does not look like the proof-of-concept folder ($root)" }
if ((Read-Host "Type DELETE to remove $root completely") -ne 'DELETE') { "Nothing removed."; return }
if (Test-Path "$root\.claude-profile") { & "$PSScriptRoot\claude.ps1" mcp logout nexus-poc }
Set-Location (Split-Path -Parent $root)
Remove-Item -LiteralPath $root -Recurse -Force
if (Test-Path -LiteralPath $root) { "NOT fully removed: $root still exists (stop the server and close Claude Code, then retry)." } else { "Removed. Test-Path is False." }
