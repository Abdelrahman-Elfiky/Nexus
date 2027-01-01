import { execFileSync } from "node:child_process";
import { join } from "node:path";

/**
 * The agent runs with standard user rights. Elevated (Administrator / root) execution is refused
 * unless explicitly overridden, because every remote action would then run with full machine rights.
 */
export function isElevated(): boolean {
  if (process.platform === "win32") {
    try {
      // Absolute path: a security check must not depend on PATH (another `whoami` earlier on it — Git's
      // coreutils, a planted binary — would give a wrong answer).
      const whoami = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");
      const out = execFileSync(whoami, ["/groups", "/fo", "csv", "/nh"], { windowsHide: true, encoding: "utf8", timeout: 10_000 });
      // Mandatory integrity level SIDs: High (elevated admin) and System.
      return /S-1-16-12288|S-1-16-16384/.test(out);
    } catch {
      // Fail closed: if the privilege level cannot be determined, behave as if elevated, i.e. refuse to
      // start unless the user passes --allow-elevated.
      return true;
    }
  }
  return typeof process.getuid === "function" && process.getuid() === 0;
}
