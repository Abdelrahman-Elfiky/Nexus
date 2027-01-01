# Run this yourself. Stores the Clerk DEVELOPMENT secret key encrypted with Windows DPAPI (current user).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$secure = Read-Host -AsSecureString "Paste the Clerk development secret key (input hidden)"
$prefix = (New-Object Net.NetworkCredential('', $secure)).Password
if (-not $prefix.StartsWith('sk_test_')) { $prefix = $null; throw "That is not a development secret key (sk_test_...). Nothing was saved." }
$prefix = $null
New-Item -ItemType Directory -Force -Path "$root\secrets" | Out-Null
$secure | ConvertFrom-SecureString | Set-Content -LiteralPath "$root\secrets\clerk-secret.dpapi" -Encoding ascii
Write-Host "Saved encrypted. Now clear your clipboard and clipboard history (Windows+V)."
