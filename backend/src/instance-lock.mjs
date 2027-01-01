// One Nexus server per data directory. The lock is an operating-system object (a named pipe on Windows, an abstract socket on
// Linux) that the system releases when the process dies, so there is no lock file, no age rule and no stale-lock recovery.
// Any other platform, or any error, means NOT held: consent cannot be granted and nothing is transmitted.
import net from "node:net";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";

export async function acquireInstanceLock(dir) {
  const refused = { held: () => false, release: async () => {} };
  try {
    mkdirSync(dir, { recursive: true });
    const real = realpathSync.native(dir);
    const id = createHash("sha256").update(process.platform === "win32" ? real.toLowerCase() : real).digest("hex").slice(0, 32);
    const name = process.platform === "win32" ? `\\\\.\\pipe\\nexus-${id}` : process.platform === "linux" ? `\0nexus-${id}` : null;
    if (!name) return refused;
    const server = net.createServer((socket) => socket.destroy());
    const ok = await new Promise((resolve) => { server.once("error", () => resolve(false)); server.listen(name, () => resolve(true)); });
    if (!ok) return refused;
    server.unref();
    let held = true;
    server.on("error", () => { held = false; });
    return { held: () => held && server.listening, release: () => new Promise((resolve) => { held = false; server.close(() => resolve(undefined)); }) };
  } catch { return refused; }
}
