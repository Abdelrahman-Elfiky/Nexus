// Pure assessment of the live runtime: which of backend, tunnel, public name and the three origins (backend, tunnel, app build) is wrong.
// facts: { backendLocal: bool, publicDns: bool, publicStatus: number|null (metadata over the public name), backendResource: string|null (resource advertised locally),
//          tunnelOrigin: string|null (newest trycloudflare address in the tunnel log), tunnelProcess: bool, backendProcess: bool, appOrigin: string|null, connectorOrigin: string|null }
const norm = (o) => (o ?? "").replace(/\/mcp$/, "").replace(/\/$/, "");

export function assessRuntime(f) {
  const problems = [];
  const add = (code, action) => problems.push({ code, action });
  const advertised = norm(f.backendResource);
  if (!f.backendLocal) add("backend-down", f.backendProcess ? "The backend process exists but port 8787 does not answer: check data\\ lock files and the backend log before touching anything." : "Backend is stopped. Start it with the SAME public origin (scripts/nexus-ctl.mjs start-backend --origin <current origin>); never reset data.");
  if (!f.tunnelProcess) add("tunnel-down", "cloudflared is not running. A new Quick Tunnel gets a NEW address; backend, app build and connector must all be updated together.");
  if (f.backendLocal && f.tunnelProcess && !f.publicDns) add("public-dns", "The tunnel is running but its name does not resolve (new tunnels take up to a minute, or the network is down).");
  if (f.backendLocal && f.tunnelProcess && f.publicDns && f.publicStatus !== 200) add("public-unreachable", `The public name resolves but answered ${f.publicStatus ?? "nothing"}: the tunnel is not connected to the edge (network down or cloudflared reconnecting).`);
  if (f.tunnelOrigin && advertised && norm(f.tunnelOrigin) !== advertised) add("origin-mismatch-backend-tunnel", `The tunnel serves ${norm(f.tunnelOrigin)} but the backend advertises ${advertised}. Tokens carry the wrong audience: Claude sign-in and the phone will fail until they agree.`);
  if (f.appOrigin && advertised && norm(f.appOrigin) !== advertised) add("origin-mismatch-app", `The phone build points at ${norm(f.appOrigin)} but the backend advertises ${advertised}: rebuild the app with the current origin.`);
  if (f.connectorOrigin && advertised && norm(f.connectorOrigin) !== advertised) add("origin-mismatch-connector", `The Claude connector uses ${norm(f.connectorOrigin)} but the backend advertises ${advertised}: remove and re-add the connector with ${advertised}/mcp.`);
  return { ok: problems.length === 0, problems };
}
