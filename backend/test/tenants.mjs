// Two synthetic tenants for the isolation tests. Every identity, record and key here is made up; the store is a temporary
// folder and tokens are signed with a key generated for this run. Nothing turns a sharing switch on or grants consent.
import http from "node:http";
import { sampleDashboard } from "../src/dashboards.mjs";
import { browserToken, sign, start } from "./helpers.mjs";

export const A = { user: "synthetic-user-a", org: "synthetic-org-a", ws: "workspace-a", dash: ["dashboard-a1", "dashboard-a2"], marker: "A_PRIVATE_DATA" };
export const B = { user: "synthetic-user-b", org: "synthetic-org-b", ws: "workspace-b", dash: ["dashboard-b1", "dashboard-b2"], marker: "B_PRIVATE_DATA" };
export const VIEWER = { user: "synthetic-viewer-a", org: "synthetic-org-a", ws: "workspace-viewer", dash: ["dashboard-viewer"], marker: "VIEWER_PRIVATE_DATA" };
export const COLLEAGUE = { user: "synthetic-editor-a", org: "synthetic-org-a", ws: "workspace-colleague", dash: ["dashboard-colleague"], marker: "COLLEAGUE_PRIVATE_DATA" };
export const OUTSIDER = { user: "synthetic-outsider", org: "synthetic-org-a" }; // a valid token, but no membership record
export const TENANTS = [A, B, VIEWER, COLLEAGUE];
const key = (t) => `${t.user}|${t.org}`;
export const panel = (dashboardId) => ({ panelId: "p1", dashboardId, grid: { wide: { x: 0, y: 0, w: 6, h: 2 }, compact: { order: 0 } } });

/** fetch that says WHY a socket failed (undici hides it in err.cause), so a loaded-machine loopback failure is named, not just "fetch failed". */
async function fetchWithCause(url, init) {
  try { return await fetch(url, init); }
  catch (e) { const c = e?.cause; throw new Error(`${e.message} [${c?.code ?? c?.name ?? "no cause"}${c?.message ? `: ${c.message}` : ""}] ${init?.method ?? "GET"} ${new URL(url).pathname}`, { cause: e }); }
}

export async function tenants(port, options = {}) {
  const s = await start(port, options);
  s.members.clear();
  for (const t of TENANTS) s.members.add(key(t));
  s.store.change((d) => {
    d.workspaces = {};
    for (const t of TENANTS) {
      d.seeded[key(t)] = true; // no sample dashboard: only the records below exist
      for (const id of t.dash) d.dashboards[id] = { ownerId: t.user, orgId: t.org, definition: sampleDashboard(id, `${t.marker} ${id}`, `${t.marker} body`) };
      d.workspaces[t.ws] = { ownerId: t.user, orgId: t.org, definition: { nws: 1, id: t.ws, revision: 1, title: `${t.marker} workspace`, panels: [panel(t.dash[0])] } };
    }
    d.roles[key(A)] = "editor"; d.roles[key(B)] = "editor"; d.roles[key(COLLEAGUE)] = "editor"; d.roles[key(VIEWER)] = "viewer";
  });
  const origin = new URL(s.resource).origin;
  s.browser = (t) => browserToken(s.resource, { user: t.user, org: t.org });
  s.oauth = (t, more = {}) => sign(s.resource, { user: t.user, org: t.org, ...more });
  // NOTE: requests here do not reuse pooled keep-alive sockets (connection: close). This test client and the server share ONE event loop; when that loop stalls
  // for more than the keep-alive margin (a loaded machine) the server closes an idle pooled socket at the very moment the client reuses it, and a POST (which
  // is never retried) fails with ECONNRESET/"fetch failed". That is a client-pool race, not behavior under test, and it hid real results behind noise.
  /** A browser request as this tenant (or with a raw token string, or anonymous with null). */
  s.api = async (who, method, path, body, headers = {}) => {
    const token = who === null ? null : typeof who === "string" ? who : s.browser(who);
    const res = await fetchWithCause(new URL(path, s.resource), { method, headers: { origin, connection: "close", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, text, json };
  };
  /** A write whose body arrives only after `meanwhile` ran: the request is admitted first, then the world changes. */
  s.slowWrite = (who, method, path, body, meanwhile) => new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { host: `localhost:${port}`, origin, authorization: `Bearer ${s.browser(who)}`, "content-type": "application/json", "content-length": data.length } }, (res) => {
      let text = ""; res.on("data", (d) => (text += d)); res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.write(data.subarray(0, 1));
    setTimeout(async () => { await meanwhile(); req.end(data.subarray(1)); }, 300);
  });
  return s;
}
/** True if the text mentions anything belonging to this tenant. */
export const mentions = (text, t) => [t.marker, t.user, t.ws, ...t.dash].some((x) => String(text).includes(x));
