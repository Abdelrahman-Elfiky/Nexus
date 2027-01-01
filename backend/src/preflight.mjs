// Checks the Clerk configuration using PUBLIC information only: no secret key, no sign-in, no consent.
//   node src/preflight.mjs
import { createHash, randomBytes } from "node:crypto";
import { loadConfig, SCOPE_READ, SCOPE_WRITE } from "./config.mjs";

const cfg = loadConfig();
const REDIRECT = "http://127.0.0.1:8976/callback";
const CLAUDE = "https://claude.ai/oauth/claude-code-client-metadata";
let failed = 0;
const say = (id, verdict, detail) => { if (verdict === "FAIL") failed++; console.log(`${verdict.padEnd(12)} ${id}: ${detail}`); };
const check = (id, ok, detail) => say(id, ok ? "PASS" : "FAIL", detail);

console.log(`issuer:   ${cfg.issuer}\nresource (expected audience): ${cfg.resource}\nscript redirect URI: ${REDIRECT}\n`);
const res = await fetch(`${cfg.issuer}/.well-known/oauth-authorization-server`);
if (!res.ok) { say("metadata", "FAIL", `HTTP ${res.status}: is the publishable key right?`); process.exit(1); }
const m = await res.json();
check("issuer", m.issuer === cfg.issuer, `metadata says ${m.issuer}`);
check("pkce", !!m.code_challenge_methods_supported?.includes("S256"), "S256 offered");
check("public-client", !!m.token_endpoint_auth_methods_supported?.includes("none"), "clients without a secret allowed");
check("cimd", m.client_id_metadata_document_supported === true, "client ID metadata documents advertised (Claude Code registration)");
check("revocation", !!m.revocation_endpoint, "revocation endpoint published");
say("iss-param", m.authorization_response_iss_parameter_supported ? "PASS" : "NOTE", "issuer in the redirect");
for (const s of [SCOPE_READ, SCOPE_WRITE, "user:org:read"]) say(`scope ${s}`, m.scopes_supported?.includes(s) ? "PASS" : "NOTE", m.scopes_supported?.includes(s) ? "listed" : "not listed in public metadata; the authorize probe and real tokens decide");

// Where does Clerk send an anonymous authorize request? A refusal shows up before any sign-in.
async function probe(clientId, redirect, scope) {
  const url = new URL(m.authorization_endpoint);
  Object.entries({ response_type: "code", client_id: clientId, redirect_uri: redirect, scope, resource: cfg.resource, state: randomBytes(8).toString("hex"),
    code_challenge: createHash("sha256").update(randomBytes(32)).digest("base64url"), code_challenge_method: "S256" }).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, { redirect: "manual" });
  const to = r.headers.get("location");
  const target = to ? new URL(to, url) : null;
  const error = target?.searchParams.get("error") ?? (r.status >= 400 ? (await r.text()).slice(0, 200).replace(/\s+/g, " ") : null);
  return { ok: r.status >= 300 && r.status < 400 && !error, where: target ? `${target.host}${target.pathname}` : "-", summary: `HTTP ${r.status}${error ? `, ${error}` : ""}` };
}
const full = `${SCOPE_READ} ${SCOPE_WRITE} user:org:read offline_access`;
if (!cfg.scriptClientId) say("script-client", "FAIL", "config.json: scriptClientId is empty");
else {
  const good = await probe(cfg.scriptClientId, REDIRECT, full);
  const controls = [await probe(cfg.scriptClientId, "http://127.0.0.1:8976/not-registered", full), await probe("not_a_client", REDIRECT, full)];
  const meaningful = controls.every((c) => !c.ok || c.where !== good.where);
  say("script-client", !good.ok ? "FAIL" : meaningful ? "PASS" : "INCONCLUSIVE", `${good.summary} -> ${good.where}; wrong redirect: ${controls[0].summary}; unknown client: ${controls[1].summary}`);
}
const doc = await fetch(CLAUDE).then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (!doc) say("claude-client", "NOT TESTED", "could not read Claude Code's public client document");
else {
  console.log(`\nClaude Code's registered redirect URIs: ${doc.redirect_uris?.join(", ")}`);
  const u = new URL(doc.redirect_uris[0]); u.port = "53682";
  const c = await probe(CLAUDE, u.href, full);
  say("claude-client", c.ok ? "INCONCLUSIVE" : "FAIL", `${c.summary} -> ${c.where} (with a loopback port; only the real sign-in can prove it)`);
}
console.log(failed ? `\n${failed} problem(s). Do not enter the secret yet.` : "\nNo blocker found in public configuration. Audience, token format and consent are only proven by real tokens.");
process.exitCode = failed ? 1 : 0;
