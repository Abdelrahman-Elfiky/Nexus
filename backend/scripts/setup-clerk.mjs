// Restores the pinned Clerk browser package into vendor/. Uses Node built-ins only.
//   node scripts/setup-clerk.mjs            install; downloads only if the verified archive is not already here
//   node scripts/setup-clerk.mjs --check    verify an existing installation; never uses the network, writes nothing
//   node scripts/setup-clerk.mjs --replace  replace an installation that fails verification
// Nothing is extracted unless the archive matches the pinned SHA-512.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { ARCHIVE, BASE, INTEGRITY, NAME, URL_TARBALL, VERSION, integrityOf } from "./clerk-pin.mjs";

const EXTRACTED = join(BASE, "extracted");
const MAX_DOWNLOAD = 20 * 1024 * 1024, MAX_UNPACKED = 100 * 1024 * 1024;

/** Regular files of a tar, as name -> bytes. Anything else (links, pax or GNU extensions) is refused. */
function readTar(tar) {
  const files = new Map();
  const text = (from, length) => { const field = tar.subarray(from, from + length), end = field.indexOf(0); return field.toString("utf8", 0, end < 0 ? length : end); };
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const prefix = text(at + 257, 5) === "ustar" ? text(at + 345, 155) : "";
    const name = prefix ? `${prefix}/${text(at, 100)}` : text(at, 100);
    const size = Number.parseInt(text(at + 124, 12).trim(), 8), type = text(at + 156, 1);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length) throw new Error("damaged archive");
    if (type !== "" && type !== "0" && type !== "5") throw new Error(`refused archive entry type "${type}"`);
    if (type !== "5") {
      const parts = name.split("/");
      if (parts[0] !== "package" || parts.length < 2 || parts.some((p) => p === "" || p === "." || p === ".." || /[\\:]/.test(p))) throw new Error("refused unsafe path in archive");
      files.set(name, tar.subarray(at + 512, at + 512 + size));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (!files.size) throw new Error("archive holds no files");
  return files;
}

/** True only if the folder holds exactly the archive's files, byte for byte. */
function matches(folder, files) {
  if (!existsSync(folder)) return false;
  const found = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory());
  if (found.length !== files.size) return false;
  return [...files].every(([name, bytes]) => { const path = join(folder, name); return existsSync(path) && readFileSync(path).equals(bytes); });
}

async function download() {
  const res = await fetch(URL_TARBALL, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    if ((total += chunk.length) > MAX_DOWNLOAD) throw new Error("download is far larger than expected");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function main(args) {
  const unknown = args.filter((a) => a !== "--check" && a !== "--replace");
  if (unknown.length || args.length > 1) throw new Error("usage: node scripts/setup-clerk.mjs [--check | --replace]");
  const check = args[0] === "--check", replace = args[0] === "--replace";
  console.log(`${NAME} ${VERSION}`);

  let archive = existsSync(ARCHIVE) ? readFileSync(ARCHIVE) : null;
  if (archive && integrityOf(archive) !== INTEGRITY) {
    if (!replace) throw new Error("the archive on disk does NOT match the pinned SHA-512. Nothing changed; use --replace to fetch it again.");
    archive = null;
  }
  if (check) {
    if (!archive) throw new Error("not installed: the archive is missing");
    if (!matches(EXTRACTED, readTar(gunzipSync(archive, { maxOutputLength: MAX_UNPACKED })))) throw new Error("not installed: the extracted files are missing or differ from the archive");
    return console.log("verified: archive matches the pinned SHA-512 and the extracted files match the archive");
  }
  if (!archive && existsSync(EXTRACTED) && !replace) throw new Error("extracted files exist but no archive to check them against. Nothing changed; use --replace.");

  const downloaded = !archive;
  if (downloaded) {
    console.log(`downloading ${URL_TARBALL}`);
    archive = await download();
    if (integrityOf(archive) !== INTEGRITY) throw new Error("downloaded file does NOT match the pinned SHA-512. Rejected; nothing extracted.");
  }
  console.log("SHA-512 matches the pin");
  const files = readTar(gunzipSync(archive, { maxOutputLength: MAX_UNPACKED }));
  const installed = matches(EXTRACTED, files);
  if (!installed && existsSync(EXTRACTED) && !replace) throw new Error("existing extracted files differ from the archive. Nothing changed; use --replace.");

  // Work in a temporary folder beside the destination (".tmp" is ignored by Git), then move into place.
  const tmpRoot = join(BASE, ".tmp");
  mkdirSync(tmpRoot, { recursive: true });
  const work = mkdtempSync(join(tmpRoot, "setup-"));
  try {
    if (downloaded) {
      mkdirSync(dirname(ARCHIVE), { recursive: true });
      writeFileSync(join(work, "archive.tgz"), archive);
      renameSync(join(work, "archive.tgz"), ARCHIVE);
    }
    if (installed) return console.log(`already installed: ${files.size} files verified`);
    const staging = join(work, "extracted");
    for (const [name, bytes] of files) {
      const path = resolve(staging, name);
      if (!path.startsWith(staging + sep)) throw new Error("refused path outside the destination");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes, { flag: "wx" });
    }
    const old = join(work, "old");
    if (existsSync(EXTRACTED)) renameSync(EXTRACTED, old);
    try { renameSync(staging, EXTRACTED); }
    catch (e) { if (existsSync(old)) renameSync(old, EXTRACTED); throw e; }
    console.log(`installed: ${files.size} files`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    try { rmdirSync(tmpRoot); } catch { /* another run is using it */ }
  }
}

main(process.argv.slice(2)).catch((e) => { console.error(`FAILED: ${e.message}`); process.exitCode = 1; });
