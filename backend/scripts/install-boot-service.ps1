# ONE-TIME, run by the Windows account that owns the Nexus secret. Registers the supervisor to start at Windows BOOT, with nobody logged in.
# Why a password: the Clerk secret is protected with Windows DPAPI for THIS user, so only this user's logon can read it; "run whether logged on or not"
# needs this user's Windows password. It is typed into THIS window only, passed to Windows' task store, and never written anywhere by this script.
# It elevates itself (UAC) because a boot trigger needs administrator rights to register.
param([switch]$Elevated)
$ErrorActionPreference = "Stop"
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Elevated"; return
}
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
$pw = Read-Host "Windows password for $user (needed once, not stored by this script)" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pw))
$action = New-ScheduledTaskAction -Execute $node -Argument "scripts/nexus-supervisor.mjs" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup; $trigger.Delay = "PT30S"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Unregister-ScheduledTask -TaskName "NexusBackend" -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName "NexusBackend" -Action $action -Trigger $trigger -Settings $settings -User $user -Password $plain -RunLevel Limited -Description "Nexus backend supervisor (boot)" | Out-Null
$plain = $null
# Tailscale's own service already starts at boot; make sure it recovers if it ever stops.
sc.exe config Tailscale start= auto | Out-Null
sc.exe failure Tailscale reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null
Write-Host "Registered. Task state:" (Get-ScheduledTask -TaskName NexusBackend).State
Read-Host "Done. Press Enter to close"
