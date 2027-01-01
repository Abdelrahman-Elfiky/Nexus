/** Passphrase entry through a real pseudo console (ConPTY). Windows with Python only; skipped elsewhere. */
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const possible = process.platform === "win32" && spawnSync("python", ["--version"], { windowsHide: true }).status === 0;

describe.skipIf(!possible)("passphrase at a real terminal", () => {
  it("is hidden, editable and checked", async () => {
    const home = mkdtempSync(join(tmpdir(), "nexus-tty-home-"));
    const project = mkdtempSync(join(tmpdir(), "nexus-tty-project-"));
    try {
      const out = await new Promise<string>((resolve, reject) => {
        execFile(
          "python",
          ["-I", join(root, "..", "..", "tools", "tty-passphrase-test.py"), process.execPath, join(root, "dist", "cli.js"), home, project],
          { windowsHide: true, timeout: 900_000 },
          (err, stdout, stderr) => (err ? reject(new Error(`${stdout}\n${stderr}`)) : resolve(stdout)),
        );
      });
      expect(out).toContain("nothing typed was echoed");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  }, 960_000);
});
