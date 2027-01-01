import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { redactString } from "./redact.js";

/**
 * Project directory allowlist (docs/security.md §4, agent-security.md §2).
 *
 * Remote callers never send absolute paths. They name a registered project by id and give a path
 * relative to it. Every access is checked lexically AND after resolving symlinks/junctions, so a
 * link inside a project that points outside it is refused. Secret-looking files are refused even
 * inside a project.
 */

export class AccessError extends Error {
  constructor(readonly code: "forbidden" | "not_found" | "invalid", message: string) {
    super(message);
  }
}

export interface ProjectSpec {
  id: string;
  label: string;
  path: string;
  /** Allow short, redacted text excerpts to leave the machine (default false). */
  excerpts?: boolean;
}

export interface Project extends ProjectSpec {
  /** Canonical real path of the project root. */
  root: string;
}

const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(\..*)?$/i;

/** Names refused anywhere inside a project (compared case-insensitively). */
const DENY_PATTERNS: RegExp[] = [
  /^\.env(\..*)?$/i, /^.*\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg)$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.npmrc$/i, /^\.pypirc$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^\.dockercfg$/i, /^credentials(\..*)?$/i,
  /^secrets?(\..*)?$/i, /^\.htpasswd$/i, /^nexus-identity.*$/i, /^settings\.local\.json$/i,
];
/** Directory names whose contents are refused. */
const DENY_DIRS = new Set([".git", ".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker", ".config"]);

function norm(p: string): string {
  return CASE_INSENSITIVE ? p.toLowerCase() : p;
}

export function isInside(root: string, candidate: string): boolean {
  const rel = relative(norm(root), norm(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(sep));
}

/** Real path of `p`, or of its nearest existing ancestor joined with the missing tail. */
function realOrAncestor(p: string): string {
  let cur = p;
  const tail: string[] = [];
  for (;;) {
    if (existsSync(cur)) return join(realpathSync.native(cur), ...tail.reverse());
    const parent = dirname(cur);
    if (parent === cur) return p;
    tail.push(basename(cur));
    cur = parent;
  }
}

export function validateRelativePath(rel: unknown): string[] {
  if (typeof rel !== "string") throw new AccessError("invalid", "path must be a string");
  if (rel.length > 1024) throw new AccessError("invalid", "path too long");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(rel)) throw new AccessError("invalid", "control characters in path");
  const s = rel.replace(/\\/g, "/");
  if (s.startsWith("/") || /^[A-Za-z]:/.test(s) || s.startsWith("//")) throw new AccessError("forbidden", "absolute paths are not allowed");
  const segs = s.split("/").filter((x) => x !== "" && x !== ".");
  for (const seg of segs) {
    if (seg === "..") throw new AccessError("forbidden", "path traversal is not allowed");
    if (seg.includes(":")) throw new AccessError("forbidden", "':' is not allowed in paths (drive / alternate data stream)");
    if (/[<>|?*"]/.test(seg)) throw new AccessError("invalid", "wildcard characters are not allowed");
    // Applied on every OS so behaviour (and tests) are identical: on Windows these alias other names.
    if (/[. ]$/.test(seg)) throw new AccessError("forbidden", "names ending in '.' or space are not allowed");
    if (WIN_RESERVED.test(seg)) throw new AccessError("forbidden", "reserved device name");
    if (/~\d/.test(seg)) throw new AccessError("forbidden", "8.3 short names are not allowed");
  }
  return segs;
}

function denied(segs: string[]): string | undefined {
  for (const seg of segs) {
    if (DENY_DIRS.has(seg.toLowerCase()) || DENY_PATTERNS.some((re) => re.test(seg))) return seg;
  }
  return undefined;
}

export interface ResolvedPath {
  project: Project;
  /** Absolute canonical path (symlinks resolved). */
  real: string;
  /** Project-relative path with forward slashes (what may be shown remotely). */
  rel: string;
}

export interface DirEntry {
  name: string;
  type: "file" | "dir" | "other";
  size?: number;
}

export class ProjectGuard {
  private readonly projects = new Map<string, Project>();

  constructor(specs: ProjectSpec[]) {
    for (const s of specs) this.add(s);
  }

  add(spec: ProjectSpec): Project {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(spec.id)) throw new AccessError("invalid", `bad project id: ${spec.id}`);
    if (!isAbsolute(spec.path)) throw new AccessError("invalid", "project path must be absolute");
    if (!existsSync(spec.path) || !statSync(spec.path).isDirectory()) throw new AccessError("not_found", `project directory does not exist: ${spec.id}`);
    const root = realpathSync.native(resolve(spec.path));
    const p: Project = { ...spec, root };
    this.projects.set(spec.id, p);
    return p;
  }

  list(): Project[] {
    return [...this.projects.values()];
  }

  get(id: unknown): Project {
    const p = typeof id === "string" ? this.projects.get(id) : undefined;
    if (!p) throw new AccessError("not_found", "unknown project");
    return p;
  }

  /** Finds the registered project containing an absolute path (used for hook events). */
  projectForPath(abs: string): Project | undefined {
    let real: string;
    try {
      real = realOrAncestor(resolve(abs));
    } catch {
      return undefined;
    }
    let best: Project | undefined;
    for (const p of this.projects.values()) {
      if (isInside(p.root, real) && (!best || p.root.length > best.root.length)) best = p;
    }
    return best;
  }

  resolve(projectId: unknown, relPath: unknown): ResolvedPath {
    const project = this.get(projectId);
    const segs = validateRelativePath(relPath);
    const d = denied(segs);
    if (d !== undefined) throw new AccessError("forbidden", "access to this file is blocked by the secret-file policy");
    const lexical = resolve(project.root, ...segs);
    if (!isInside(project.root, lexical)) throw new AccessError("forbidden", "path escapes the project");
    const real = realOrAncestor(lexical);
    if (!isInside(project.root, real)) throw new AccessError("forbidden", "path escapes the project through a link");
    const realRelSegs = relative(project.root, real).split(sep).filter(Boolean);
    if (denied(realRelSegs) !== undefined) throw new AccessError("forbidden", "access to this file is blocked by the secret-file policy");
    return { project, real, rel: realRelSegs.join("/") };
  }

  listDir(projectId: unknown, relPath: unknown, max = 500): DirEntry[] {
    const r = this.resolve(projectId, relPath);
    if (!existsSync(r.real) || !statSync(r.real).isDirectory()) throw new AccessError("not_found", "not a directory");
    const out: DirEntry[] = [];
    for (const name of readdirSync(r.real)) {
      if (out.length >= max) break;
      if (denied([...r.rel.split("/").filter(Boolean), name]) !== undefined) continue;
      const full = join(r.real, name);
      let st;
      try {
        st = lstatSync(full);
        if (st.isSymbolicLink()) {
          // Hide links that leave the project; describe the rest by their target type.
          const target = realpathSync.native(full);
          if (!isInside(r.project.root, target)) continue;
          st = statSync(target);
        }
      } catch {
        continue;
      }
      out.push(st.isDirectory() ? { name, type: "dir" } : st.isFile() ? { name, type: "file", size: st.size } : { name, type: "other" });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Returns at most `maxBytes` of a UTF-8 text file, redacted. Only for projects with `excerpts: true`.
   * The file is opened by its canonical path and re-checked after opening (identity of the opened
   * file must match the checked path) to narrow time-of-check/time-of-use races.
   */
  readExcerpt(projectId: unknown, relPath: unknown, maxBytes = 4096): { rel: string; text: string; truncated: boolean } {
    const r = this.resolve(projectId, relPath);
    if (!r.project.excerpts) throw new AccessError("forbidden", "excerpts are disabled for this project");
    const st = existsSync(r.real) ? statSync(r.real) : undefined;
    if (!st || !st.isFile()) throw new AccessError("not_found", "not a file");
    const fd = openSync(r.real, "r");
    try {
      const fst = fstatSync(fd);
      if (fst.ino !== st.ino || fst.dev !== st.dev) throw new AccessError("forbidden", "file changed during access");
      const cap = Math.min(Math.max(1, maxBytes), 16 * 1024);
      const buf = Buffer.alloc(cap);
      const n = readSync(fd, buf, 0, cap, 0);
      const bytes = buf.subarray(0, n);
      if (bytes.includes(0)) throw new AccessError("forbidden", "binary files are not excerpted");
      return { rel: r.rel, text: redactString(bytes.toString("utf8")), truncated: fst.size > n };
    } finally {
      closeSync(fd);
    }
  }
}
