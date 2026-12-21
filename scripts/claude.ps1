# Runs Claude Code with the ISOLATED profile in this folder. Usage: .\scripts\claude.ps1 <claude arguments>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Get-ChildItem "$env:LOCALAPPDATA\Claude-Data\*\claude-code\*\*\claude.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $exe) { throw "Claude Code executable not found" }
$old = $env:CLAUDE_CONFIG_DIR
try { $env:CLAUDE_CONFIG_DIR = "$root\.claude-profile"; Set-Location $root; & $exe.FullName @args }
finally { $env:CLAUDE_CONFIG_DIR = $old }
