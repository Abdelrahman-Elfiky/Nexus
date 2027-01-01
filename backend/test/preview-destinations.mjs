// OFFLINE preview of the Destinations page, like preview.mjs but signed in as a browser SESSION (the only kind of token
// that may change destinations). Tokens come from a throwaway key, not from Clerk. Loopback port 8790 only.
// Nothing here fetches any destination address. Stop with Ctrl+C; the temporary data folder is removed on exit.
import http from "node:http";
import { rmSync } from "node:fs";
import { sign, start } from "./helpers.mjs";

const inner = await start(8791);
const origin = new URL(inner.resource).origin;
const session = () => sign(inner.resource, { user: "user_alice", header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_preview", o: { id: "org_a" } } });

// Same app files; only main.js is replaced, and /api is forwarded with this preview's own test session token.
const main = `import { start } from "./app.js"; start({ getToken: async () => "preview" });`;
const server = http.createServer(async (req, res) => {
  if (req.headers.host !== "localhost:8790") { res.writeHead(421); return res.end(); }
  if (req.url === "/app/main.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(main); }
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(await Array.fromAsync(req));
  const up = await fetch(new URL(req.url, inner.resource), { method: req.method, body,
    headers: { ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}), ...(req.url.startsWith("/api/") ? { authorization: `Bearer ${session()}` } : {}) } });
  const headers = Object.fromEntries(up.headers);
  delete headers["content-encoding"]; delete headers["content-length"]; delete headers["transfer-encoding"];
  res.writeHead(up.status, headers);
  res.end(Buffer.from(await up.arrayBuffer()));
});
server.listen(8790, "127.0.0.1", () => console.log("preview: http://localhost:8790/app/#/destinations"));
const stop = async () => { server.close(); await inner.close(); rmSync(inner.dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
