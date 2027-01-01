# Starts what a real laptop-to-phone test needs, in this order, and prints the exact values to use. NOTHING here runs by itself:
# you run it, because it exposes the Nexus backend on the public internet (through a Cloudflare Quick Tunnel: no account, but a NEW address every time).
#   .\scripts\start-public-test.ps1
# 1. cloudflared quick tunnel -> http://127.0.0.1:8787        2. the Nexus backend with NEXUS_PUBLIC_ORIGIN set to that tunnel
# It never prints or stores a secret, never touches consent or egress switches, and refuses to start a second backend on the same data folder.
param(
  [string]$Poc = (Resolve-Path (Join-Path $PSScriptRoot '..\..\backend')).Path,
  [string]$Logs = (Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..\..\backend')).Path '.state')
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Logs | Out-Null
$cf = Join-Path $Poc 'tools\cloudflared\cloudflared.exe'
if (-not (Test-Path $cf)) { $c = Get-Command cloudflared -ErrorAction SilentlyContinue; if ($c) { $cf = $c.Source } }
if (-not (Test-Path $cf)) { throw 'cloudflared not found. Install it once with: winget install --id Cloudflare.cloudflared' }
if (Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue) { throw 'Something already listens on 8787 (a Nexus backend?). Stop it first, or use its existing address.' }
$tlog = Join-Path $Logs 'tunnel.err.log'
Remove-Item $tlog -ErrorAction SilentlyContinue
$t = Start-Process -FilePath $cf -ArgumentList 'tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:8787' -PassThru -WindowStyle Hidden -RedirectStandardError $tlog -RedirectStandardOutput (Join-Path $Logs 'tunnel.out.log')
$origin = $null
for ($i = 0; $i -lt 160 -and -not $origin; $i++) {
  Start-Sleep -Milliseconds 750
  if (Test-Path $tlog) { $m = Select-String -Path $tlog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1; if ($m) { $origin = $m.Matches[0].Value } }
}
if (-not $origin) { Stop-Process -Id $t.Id -Force; throw "The tunnel did not report an address; see $tlog" }
$env:NEXUS_PUBLIC_ORIGIN = $origin
$s = Start-Process -FilePath 'node' -ArgumentList 'src\server.mjs' -WorkingDirectory $Poc -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Logs 'backend.out.log') -RedirectStandardError (Join-Path $Logs 'backend.err.log')
Start-Sleep -Seconds 4
if ($s.HasExited) { Stop-Process -Id $t.Id -Force; throw "The backend stopped at start; see $(Join-Path $Logs 'backend.err.log')" }
$code = try { (Invoke-WebRequest -UseBasicParsing -Uri "$origin/.well-known/oauth-protected-resource/mcp" -TimeoutSec 20).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
$mcp = try { (Invoke-WebRequest -UseBasicParsing -Uri "$origin/mcp" -Method Post -Body '{}' -ContentType 'application/json' -TimeoutSec 20).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
"Tunnel process $($t.Id), backend process $($s.Id)."
"Public origin ........ $origin"
"Resource metadata .... HTTP $code (expect 200)"
"/mcp unauthenticated . HTTP $mcp (expect 401)"
""
"Claude Desktop connector URL (add or update it yourself): $origin/mcp"
"Build the phone app for this origin:  .\scripts\build-phone-apk.ps1 -Origin $origin"
"Stop both when finished: Stop-Process -Id $($t.Id),$($s.Id)"
