// Read-only check that the public name, the protected-resource metadata, Clerk's authorization-server metadata and the 401 challenge all agree.
// Usage: node scripts/verify-public.mjs https://<tunnel-host>      (sends only unauthenticated GETs and one unauthenticated POST; prints no secrets)
const origin = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin)) { console.error("give the plain https origin, e.g. https://abc.trycloudflare.com"); process.exit(2); }
const resource = `${origin}/mcp`;
let bad = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) bad++; };
const get = async (u, o = {}) => { const r = await fetch(u, { redirect: "manual", ...o }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, headers: r.headers, json: j }; };

const prm = await get(`${origin}/.well-known/oauth-protected-resource/mcp`);
check(prm.status === 200, "protected-resource metadata is served on the public name", String(prm.status));
check(prm.json?.resource === resource, "its `resource` is exactly the MCP URL", String(prm.json?.resource));
const issuer = prm.json?.authorization_servers?.[0];
check(prm.json?.authorization_servers?.length === 1 && /^https:\/\/[a-z0-9-]+\.clerk\.accounts\.dev$/.test(issuer ?? ""), "it names exactly one authorization server (the Clerk instance)", String(issuer));
check(JSON.stringify(prm.json?.scopes_supported) === JSON.stringify(["nexus:dashboards.read"]), "advertised scopes are read-only", JSON.stringify(prm.json?.scopes_supported));

const as = await get(`${issuer}/.well-known/oauth-authorization-server`);
check(as.status === 200 && as.json?.issuer === issuer, "authorization-server metadata is served and its issuer matches", String(as.status));
check(as.json?.client_id_metadata_document_supported === true, "CIMD is published (client_id_metadata_document_supported)");
check((as.json?.token_endpoint_auth_methods_supported ?? []).includes("none"), "public clients are allowed (auth method none)");
check((as.json?.code_challenge_methods_supported ?? []).includes("S256"), "PKCE S256 is supported");
check(!as.json?.registration_endpoint, "no open dynamic client registration endpoint is advertised");

const ch = await get(resource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
const www = ch.headers.get("www-authenticate") ?? "";
check(ch.status === 401, "an unauthenticated call to /mcp is refused", String(ch.status));
check(www.includes(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`), "the 401 challenge points at the public metadata URL", www.slice(0, 120));

for (const p of ["/", "/consent", "/api/consent", "/config.json", "/data/store.json"]) { const r = await get(`${origin}${p}`); check(r.status === 404, `other route ${p} is not reachable`, String(r.status)); }
// Cloudflare's edge adds its own `server: cloudflare`; Nexus itself sends no banner (checked locally in the security review). Anything else would be ours.
const banner = ch.headers.get("x-powered-by") ?? (ch.headers.get("server") && ch.headers.get("server") !== "cloudflare" ? ch.headers.get("server") : null);
check(!banner, "no framework banner from Nexus on the challenge (the edge's own `server: cloudflare` is not Nexus)", String(banner ?? ""));
console.log(bad ? `\n${bad} check(s) failed` : "\nall checks passed");
process.exit(bad ? 1 : 0);
