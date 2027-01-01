// Checks the Clerk archive in vendor/ against the pinned SHA-512, then against the npm registry's checksum and
// signature. The registry checks NEED NETWORK ACCESS; --offline does the pinned checksum only.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { ARCHIVE, INTEGRITY, NAME, VERSION, integrityOf } from "./clerk-pin.mjs";

async function main(offline) {
  const bytes = readFileSync(ARCHIVE), integrity = integrityOf(bytes);
  console.log(`${NAME} ${VERSION}\nfile ${basename(ARCHIVE)} ${bytes.length} bytes\nintegrity ${integrity}\nsha256 ${createHash("sha256").update(bytes).digest("hex")}`);
  console.log("matches pinned SHA-512:", integrity === INTEGRITY);
  if (integrity !== INTEGRITY) throw new Error("checksum mismatch");
  if (offline) return console.log("registry checks skipped (--offline)");

  const get = async (url) => { const res = await fetch(url, { redirect: "error" }); if (!res.ok) throw new Error(`HTTP ${res.status} from the registry`); return res.json(); };
  const meta = await get(`https://registry.npmjs.org/${NAME}/${VERSION}`);
  const { keys } = await get("https://registry.npmjs.org/-/npm/v1/keys");
  const sameIntegrity = integrity === meta.dist.integrity;
  console.log("matches registry integrity:", sameIntegrity);
  let signed = false;
  for (const s of meta.dist.signatures ?? []) {
    const k = keys.find((x) => x.keyid === s.keyid);
    const ok = !!k && verify("sha256", Buffer.from(`${NAME}@${VERSION}:${integrity}`), createPublicKey({ key: Buffer.from(k.key, "base64"), format: "der", type: "spki" }), Buffer.from(s.sig, "base64"));
    signed ||= ok;
    console.log("npm registry signature valid:", ok, s.keyid.slice(0, 20));
  }
  console.log("publisher:", meta._npmUser?.name, "| provenance attestation:", !!meta.dist.attestations, "| repo:", meta.repository?.url);
  console.log("install scripts:", JSON.stringify(Object.keys(meta.scripts ?? {}).filter((s) => /install/.test(s))));
  if (!sameIntegrity || !signed) throw new Error("registry verification failed");
}

main(process.argv.includes("--offline")).catch((e) => { console.error(`FAILED: ${e.message}`); process.exitCode = 1; });
