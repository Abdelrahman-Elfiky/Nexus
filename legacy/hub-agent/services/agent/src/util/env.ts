/**
 * Minimal environment for child processes. Allow-list, not deny-list: the agent's own environment may
 * contain credentials (cloud secrets, tokens) that must not reach commands or Claude tasks.
 */
const PASS = [
  "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "USER",
  "USERNAME", "LOGNAME", "SHELL", "TZ", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS",
];

export function minimalEnv(extra: Record<string, string> = {}, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  const wanted = new Set(PASS);
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined && wanted.has(k.toUpperCase())) out[k] = v;
  }
  return { ...out, ...extra };
}
