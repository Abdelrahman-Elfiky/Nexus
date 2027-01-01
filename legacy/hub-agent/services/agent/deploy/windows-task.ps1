# Registers the Nexus Agent to start when YOU log on (Windows Task Scheduler), running as YOU with limited rights.
# It is deliberately NOT a SYSTEM service and never requests elevation.
# Usage (normal, non-admin PowerShell):  .\windows-task.ps1 -AgentDir legacy\hub-agent\services\agent
param([Parameter(Mandatory)][string]$AgentDir, [string]$TaskName = "Nexus Agent")
$node = (Get-Command node).Source
$cli = Join-Path $AgentDir "dist\cli.js"
if (-not (Test-Path $cli)) { throw "Build the agent first (pnpm --filter @nexus/agent build): $cli not found" }
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$cli`" run" -WorkingDirectory $AgentDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "Registered '$TaskName' (RunLevel Limited, user $env:USERNAME). Remove with: Unregister-ScheduledTask -TaskName '$TaskName'"
