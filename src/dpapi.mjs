// Windows DPAPI (current user). Values travel over stdin/stdout, never on a command line.
// Any program running as this Windows user can decrypt these too.
import { execFileSync } from "node:child_process";

const ps = (script, input) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input, encoding: "utf8", windowsHide: true });

export const protect = (plain) => ps("$ErrorActionPreference='Stop'; ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force | ConvertFrom-SecureString", plain).trim();
export const unprotect = (blob) => ps("$ErrorActionPreference='Stop'; $s=[Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString; [Console]::Out.Write((New-Object Net.NetworkCredential('',$s)).Password)", blob);
