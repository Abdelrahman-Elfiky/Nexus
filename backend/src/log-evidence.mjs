// PURE: reads the backend log and says what REAL traffic it shows, so a verification claim can be checked against the log instead of remembered.
// It prints short labels, never raw user or organization ids, tokens or anything else from the lines. It cannot tell a Disconnect/Sign in from an Add: it only
// shows that a discovery probe (no token) was followed by an authenticated call, which is what both produce.
import { createHash } from "node:crypto";

const label = (prefix, v) => `${prefix}_${createHash("sha256").update(String(v)).digest("hex").slice(0, 6)}`;
const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (\w+) (\{.*\})?$/;

export function analyzeLog(text) {
  const customers = new Map(), refusals = {}, probes = [], reconnects = [], phones = new Map();
  for (const raw of String(text).split(/\r?\n/)) {
    const m = LINE.exec(raw);
    if (!m) continue;
    const [, at, event, json] = m;
    let f = {}; try { f = json ? JSON.parse(json) : {}; } catch { continue; }
    if (event === "refused" || event === "denied") { const k = `${event}:${f.reason ?? "unknown"}`; refusals[k] = (refusals[k] ?? 0) + 1; if (f.reason === "no bearer token" && f.path === "/mcp") probes.push(at); }
    if (event === "phone" && f.user) { const l = label("u", f.user); phones.set(l, { customer: l, lastSeen: at, bundleReview: f.bundleReview === true }); }
    if (event === "tool" && f.user && f.org) {
      const key = `${f.user}|${f.org}`;
      const c = customers.get(key) ?? { customer: label("u", f.user), workspace: label("w", f.org), clients: new Set(), tools: {}, calls: 0, firstSeen: at, lastSeen: at };
      c.calls++; c.lastSeen = at; if (f.client) c.clients.add(f.client); c.tools[f.tool] = (c.tools[f.tool] ?? 0) + 1;
      if (c.calls > 1 && probes.some((p) => p > c.lastSeenBefore && p < at)) reconnects.push({ customer: c.customer, at });
      c.lastSeenBefore = at; customers.set(key, c);
    }
  }
  const list = [...customers.values()].map(({ lastSeenBefore, clients, ...c }) => ({ ...c, clients: clients.size }));
  const workspaces = new Set(list.map((c) => c.workspace));
  return { customers: list, distinctCustomers: list.length, distinctWorkspaces: workspaces.size, refusals, reconnectSightings: reconnects, phoneSightings: [...phones.values()],
    note: "Log lines show an authenticated call after a discovery probe. They cannot prove Disconnect then Sign in on one entry: only the person at Claude Desktop can say that." };
}
