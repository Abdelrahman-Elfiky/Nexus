// OFFLINE preview of the web app: tokens signed by a throwaway key, not by Clerk. Loopback port 8790 only.
import http from "node:http";
import { demoDashboard } from "./demo.mjs";
import { browserToken, directTool, sign, start } from "./helpers.mjs";

const inner = await start(8791);
const tool = directTool(inner);
const call = async (name, args) => (await tool(inner.resource, sign(inner.resource), name, args)).value;
const sales = await call("create_dashboard", { definition: demoDashboard() });
const sample = (await call("list_dashboards", {})).find((d) => d.id !== sales.id);
await call("workspace_create", { title: "Overview", panels: [
  { panelId: "a", dashboardId: sales.id, grid: { wide: { x: 0, y: 0, w: 8, h: 4 }, compact: { order: 0 } } },
  { panelId: "b", dashboardId: sample.id, grid: { wide: { x: 8, y: 0, w: 4, h: 4 }, compact: { order: 1 } } }] });

// Same app files; only main.js is replaced, and /api is forwarded with this preview's own test token.
const main = `import { start } from "./app.js"; start({ getToken: async () => "preview" });`;
const server = http.createServer(async (req, res) => {
  if (req.headers.host !== "localhost:8790") { res.writeHead(421); return res.end(); }
  if (req.url === "/app/main.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(main); }
  if (req.method !== "GET") { res.writeHead(405); return res.end(); }
  const up = await fetch(new URL(req.url, inner.resource), { headers: req.url.startsWith("/api/") ? { authorization: `Bearer ${browserToken(inner.resource)}` } : {} });
  res.writeHead(up.status, Object.fromEntries(up.headers));
  res.end(Buffer.from(await up.arrayBuffer()));
});
server.listen(8790, "127.0.0.1", () => console.log("preview: http://localhost:8790/app/"));
