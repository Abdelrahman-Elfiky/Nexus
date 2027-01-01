/** The only way a source connector reads files: bounded, inside one registered project. */
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { ConnectorError } from "../connectors/types.js";
import type { ProjectGuard } from "../security/paths.js";

/** Resolves on every call (links may change) and checks that the opened file is the checked one. */
export function guardedRead(guard: ProjectGuard, project: string, path: string, maxBytes: number): Buffer {
  const r = guard.resolve(project, path);
  let st;
  try {
    st = statSync(r.real);
  } catch {
    throw new ConnectorError("unavailable", "source file does not exist");
  }
  if (!st.isFile()) throw new ConnectorError("invalid", "source path is not a file");
  const fd = openSync(r.real, constants.O_RDONLY);
  try {
    const open = fstatSync(fd);
    if (open.ino !== st.ino || open.dev !== st.dev) throw new ConnectorError("forbidden", "source file changed during access");
    if (open.size > maxBytes) throw new ConnectorError("too_large", `source file is larger than ${maxBytes} bytes`);
    const buf = Buffer.alloc(open.size);
    let at = 0;
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length - at, at);
      if (n === 0) break;
      at += n;
    }
    return buf.subarray(0, at);
  } finally {
    closeSync(fd);
  }
}
