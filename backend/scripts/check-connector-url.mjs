// READ-ONLY: checks what Claude would see at a connector URL (DNS, public metadata, the unauthenticated challenge). No credentials, nothing changed.
//   node scripts/check-connector-url.mjs https://<public origin>
import { lookup } from "node:dns/promises";
import { diagnoseConnector } from "../src/connector-diagnosis.mjs";
const origin = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https:\/\/[^/]+$/.test(origin)) { console.error("usage: node scripts/check-connector-url.mjs https://<public origin>"); process.exit(2); }
const facts = { origin, dns: "fail", metadata: null, mcp: null };
try { await lookup(new URL(origin).hostname); facts.dns = "ok"; } catch {}
if (facts.dns === "ok") {
  const get = async (path, init) => { try { return await fetch(origin + path, { signal: AbortSignal.timeout(8000), ...init }); } catch { return null; } };
  const r = await get("/.well-known/oauth-protected-resource/mcp");
  if (r) facts.metadata = { status: r.status, body: r.ok ? await r.json().catch(() => null) : null };
  const p = await get("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (p) facts.mcp = { status: p.status, wwwAuthenticate: p.headers.get("www-authenticate") ?? "" };
}
const result = diagnoseConnector(facts);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
