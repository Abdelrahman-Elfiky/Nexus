// READ-ONLY: fetches the public OAuth metadata of the configured Clerk instance (two GET requests, no credentials) and says whether Claude can register itself.
//   node scripts/check-claude-readiness.mjs            (uses config.json)
//   node scripts/check-claude-readiness.mjs https://<issuer>
import { readFileSync } from "node:fs";
import { registrationReadiness } from "../src/oauth-readiness.mjs";
const issuer = process.argv[2] ?? (() => { const pk = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8")).publishableKey; return `https://${Buffer.from(pk.split("_")[2], "base64").toString().replace(/\$$/, "")}`; })();
const res = await fetch(new URL("/.well-known/oauth-authorization-server", issuer));
const meta = res.ok ? await res.json() : null;
const r = registrationReadiness(meta);
console.log(JSON.stringify({ issuer, httpStatus: res.status, ...r }, null, 2));
process.exit(r.selfService ? 0 : 1);
