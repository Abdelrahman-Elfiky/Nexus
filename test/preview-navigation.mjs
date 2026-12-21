// OFFLINE demo of the Claude link: the real Nexus page in a real browser tab, driven by the real MCP tools.
//  - http://localhost:8790/app/            the page (signed in as a throwaway browser SESSION; the proxy adds the token)
//  - POST http://localhost:8790/__tool/<name>   calls the real MCP tool over HTTP with a throwaway OAuth token
// Tokens come from a key generated at start-up, not from Clerk. Loopback only. Nothing fetches any destination address.
// Stop with Ctrl+C; the temporary data folder is removed on exit.
import http from "node:http";
import { Readable } from "node:stream";
import { rmSync } from "node:fs";
import { sign, start, tool } from "./helpers.mjs";
import { startSites } from "./frame-sites.mjs";

// Development mode: plain-http loopback destinations are allowed here (and only because Nexus itself is on loopback).
const inner = await start(8791, { devLoopback: true });
const stopSites = startSites();
const origin = new URL(inner.resource).origin;
const session = (u = "user_alice", org = "org_a") => sign(inner.resource, { user: u, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_preview", o: { id: org } } });
const oauth = (u = "user_alice", org = "org_a", scope) => sign(inner.resource, { user: u, org, ...(scope ? { scope } : {}) });
inner.members.add("user_bob|org_a");
const seed = (token, name, url, description = "") => fetch(new URL("/api/destinations", inner.resource), { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name, url, description }) }).then((r) => r.json());
await seed(session(), "Sales Board", "https://sales.example.com/dashboard", "Weekly sales numbers");
await seed(session(), "Newsletter Growth", "https://newsletter.example.com", "Subscribers and open rates");
await seed(session("user_bob"), "Bob's Private Site", "https://bob.example.com");
for (const [name, port] of [["Local allowed site", 8801], ["Local CSP-protected site", 8802], ["Local XFO-protected site", 8803], ["Local hostile site", 8804], ["Local Basic-auth site", 8805], ["Local Nexus-only site", 8806], ["Local other-site-only", 8807], ["Local hung site", 8808]]) await seed(session(), name, `http://localhost:${port}`);
await fetch(new URL("/api/destinations", inner.resource), { method: "POST", headers: { authorization: `Bearer ${session()}`, "content-type": "application/json" }, body: JSON.stringify({ name: "Local window-only site", url: "http://localhost:8801/window", mode: "window" }) });

const main = `import { start } from "./app.js"; start({ getToken: async () => "preview" });`;
const server = http.createServer(async (req, res) => {
  if (req.headers.host !== "localhost:8790") { res.writeHead(421); return res.end(); }
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(await Array.fromAsync(req));
  if (req.url.startsWith("/__tool/")) {
    // Preview-only driver: { args, as?: "alice"|"bob"|"alice-read" }
    const name = req.url.slice(8);
    const input = body?.length ? JSON.parse(body) : {};
    const token = input.as === "bob" ? oauth("user_bob") : input.as === "alice-read" ? oauth("user_alice", "org_a", "nexus:dashboards.read") : oauth();
    const r = await tool(inner.resource, token, name, input.args ?? {});
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ tool: name, as: input.as ?? "alice", value: r.value, error: r.error }));
  }
  if (req.url === "/app/main.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(main); }
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  const up = await fetch(new URL(req.url, inner.resource), { method: req.method, body, signal: abort.signal,
    headers: { ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}), ...(req.url.startsWith("/api/") ? { authorization: `Bearer ${session()}` } : {}) } });
  const headers = Object.fromEntries(up.headers);
  delete headers["content-encoding"]; delete headers["content-length"]; delete headers["transfer-encoding"];
  res.writeHead(up.status, headers);
  if (up.body) Readable.fromWeb(up.body).on("error", () => res.end()).pipe(res); else res.end();
});
server.listen(8790, "127.0.0.1", () => console.log("preview: http://localhost:8790/app/"));
const stop = async () => { server.close(); await stopSites(); await inner.close(); rmSync(inner.dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
