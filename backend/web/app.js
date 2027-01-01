// Fetches from our own origin with the signed-in user's token and draws it. Refreshes every few seconds,
// so changes Claude makes through MCP appear without reloading.
import { h, renderDashboard, renderWorkspace } from "./render.js";
import { mountChat } from "./chat.js";
import { mountSources } from "./sources.js";
import { mountDestinations, quickOpen } from "./destinations.js";
import { createLink, createLinkUi } from "./link.js";
import { mountFrame, renderViewer } from "./viewer.js";

const SVG = new Set(["svg", "path", "rect", "polyline", "polygon", "circle", "line", "text", "title"]);

export function toDom(node, doc = document) {
  if (typeof node !== "object") return doc.createTextNode(String(node));
  const el = SVG.has(node.tag) ? doc.createElementNS("http://www.w3.org/2000/svg", node.tag) : doc.createElement(node.tag);
  for (const [k, v] of Object.entries(node.attrs)) el.setAttribute(k, v === true ? "" : String(v));
  for (const c of node.children) el.appendChild(toDom(c, doc));
  for (const [event, fn] of Object.entries(node.on ?? {})) el.addEventListener(event, fn);
  return el;
}

export function start({ getToken, onSignOut }) {
  const root = document.getElementById("app");
  const chosen = {}; // control values per dashboard
  let last = "", busy = false, again = false;

  const get = async (path) => {
    const res = await fetch(path, { headers: { authorization: `Bearer ${await getToken()}` } });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.json();
  };
  // Registry calls. The error carries the server's own message so that the form can show it.
  const call = async (path, method = "GET", body) => {
    const res = await fetch(path, { method, headers: { authorization: `Bearer ${await getToken()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, detail: await res.json().catch(() => null) });
    return res.json();
  };
  const quick = quickOpen({ get, toDom });
  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); quick.open(); } };
  addEventListener("keydown", onKey);
  let registry = null; // set while the Destinations page is showing
  let chatView = null; // set while the conversation page is showing
  let sourcesView = null; // set while the Data sources page is showing

  // Nexus's own trail of visited screens (the last entry is the current one). "Back" uses this, never the browser's history,
  // so it cannot leave the app.
  const stack = [];
  const keep = (hash) => { const x = hash || "#/"; if (stack.at(-1) !== x) { stack.push(x); if (stack.length > 50) stack.shift(); } };
  keep(location.hash);
  const onHash = () => keep(location.hash);
  addEventListener("hashchange", onHash);
  const viewOf = (hash) => {
    const [, kind, id] = hash.split("/");
    return kind === "v" ? { kind: "destination", id } : kind === "d" ? { kind: "dashboard", id } : kind === "w" ? { kind: "workspace", id } : kind === "destinations" ? { kind: "destinations" } : kind === "chat" ? { kind: "chat" } : { kind: "home" };
  };
  // What the page actually shows right now, read from the page itself.
  const observed = () => { const m = document.querySelector("main[data-view]"); return m ? { kind: m.dataset.view, id: m.dataset.id || null, frame: m.dataset.frame || null } : null; };
  const waitFor = async (check, ms) => { const end = Date.now() + ms; for (;;) { const r = check(); if (r) return r; if (Date.now() > end) return null; await new Promise((x) => setTimeout(x, 50)); } };

  // A command from Claude, already validated by link.js. It succeeds only when the page really shows the result.
  async function execute({ command, destinationId }) {
    let target;
    if (command === "open") target = `#/v/${destinationId}`;
    else if (command === "home") target = "#/";
    else {
      if (stack.length < 2) return { ok: false, error: "no_history" };
      stack.pop();
      target = stack.at(-1);
    }
    if ((location.hash || "#/") !== target) location.hash = target;
    const want = viewOf(target);
    const seen = await waitFor(() => {
      const o = observed();
      if (!o) return null;
      if (o.kind === want.kind && (want.kind !== "destination" || o.id === want.id)) return o;
      return want.kind === "destination" && o.kind === "destination-missing" && o.id === want.id ? o : null;
    }, 6000);
    if (!seen) return { ok: false, error: "render_failed" };
    if (seen.kind === "destination-missing") return { ok: false, error: "not_found" };
    // For a destination, also report what the browser did with the frame (never that the site "rendered": Nexus cannot see inside).
    let frameState;
    if (seen.kind === "destination") {
      frameState = (await waitFor(() => { const f = document.querySelector("main[data-view=destination]")?.dataset.frame; return f && f !== "pending" ? f : null; }, 8000)) ?? "timeout";
    }
    const name = document.querySelector("main h1")?.textContent ?? "";
    ui.announce(command === "open" ? `Claude opened “${name}”.` : command === "home" ? "Claude returned to the home screen." : "Claude went back.");
    return { ok: true, view: seen.kind, ...(seen.kind === "destination" ? { destinationId: seen.id, frame: frameState } : {}), rendered: true };
  }
  const link = createLink({ getToken, execute, currentView: () => { const o = observed(); return o && o.kind !== "destination-missing" ? o : null; }, onChange: (s) => ui.draw(s) });
  const ui = createLinkUi(link);
  let frameView = null; // the frame of the destination page on screen; destroyed whenever the page changes
  const closeFrame = () => { frameView?.destroy(); frameView = null; };
  const put = (node) => { closeFrame(); chatView?.destroy(); chatView = null; sourcesView?.destroy(); sourcesView = null; root.replaceChildren(toDom(node)); document.getElementById("link-slot")?.replaceChildren(ui.panel); };
  const load = async (definition) => ({ definition, result: await get(`/api/dashboards/${definition.id}/data?${new URLSearchParams(chosen[definition.id] ?? {})}`) });
  const change = (id) => (control, value) => { chosen[id] = { ...chosen[id], [control]: value }; refresh(); };
  const draw = ({ definition, result }) => renderDashboard(definition, result, change(definition.id));

  function frame(dashboards, workspaces, mainNode) {
    const link = (href, title) => h("a", { href, ...(location.hash === href || (href === "#/destinations" && location.hash.startsWith(href)) ? { class: "current", "aria-current": "page" } : {}) }, title);
    let out = null;
    if (onSignOut) { out = h("button", { type: "button" }, "Sign out"); out.on = { click: () => onSignOut() }; }
    const search = h("button", { type: "button", class: "quick-button", "aria-label": "Quick Open: search destinations, dashboards and workspaces (Ctrl+K)" }, "Quick Open ", h("kbd", {}, "Ctrl K"));
    search.on = { click: () => quick.open() };
    return h("div", { class: "shell" },
      h("nav", { "aria-label": "Main" }, h("strong", {}, "Nexus"), search, h("div", { id: "link-slot" }), h("h4", {}, "Library"), link("#/chat", "Conversation"), link("#/destinations", "Destinations"), link("#/sources", "Data sources"),
        h("h4", {}, "Workspaces"), workspaces.map((w) => link(`#/w/${w.id}`, w.title)),
        h("h4", {}, "Dashboards"), dashboards.map((d) => link(`#/d/${d.id}`, d.title)), out),
      mainNode);
  }

  async function refresh() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const [dashboards, workspaces] = [await get("/api/dashboards"), await get("/api/workspaces")];
      const [, kind, id] = location.hash.split("/");
      if (kind === "chat") {
        // The conversation keeps its own state, so the periodic refresh must not redraw it.
        registry = null;
        if (chatView) return;
        last = "";
        put(frame(dashboards, workspaces, h("main", { id: "chat-main", "data-view": "chat" })));
        chatView = mountChat(document.getElementById("chat-main"), { call, toDom, link, getToken });
        return;
      }
      if (kind === "sources") {
        // This page keeps its own form state, so the periodic refresh must not redraw it.
        registry = null;
        if (sourcesView) return;
        last = "";
        put(frame(dashboards, workspaces, h("main", { id: "sources-main", "data-view": "sources" })));
        sourcesView = mountSources(document.getElementById("sources-main"), { getToken, toDom });
        return;
      }
      if (kind === "destinations") {
        // This page keeps its own form state, so the periodic refresh must not redraw it.
        if (registry) { registry.select(id ?? null); return; }
        last = "";
        put(frame(dashboards, workspaces, h("main", { id: "registry", "data-view": "destinations" })));
        registry = mountDestinations(document.getElementById("registry"), { call, toDom, selected: id ?? null });
        return;
      }
      if (kind === "v") {
        registry = null;
        const valid = typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
        let dest = null;
        if (valid) { try { dest = await get(`/api/destinations/${id}`); } catch (e) { if (e.status !== 404) throw e; } }
        const next = JSON.stringify([location.hash, dashboards.map((d) => [d.id, d.title]), workspaces, dest]);
        if (next === last) return;
        last = next;
        put(frame(dashboards, workspaces, h("main", { "data-view": dest ? "destination" : "destination-missing", "data-id": valid ? id : "" }, renderViewer(dest))));
        if (dest) frameView = mountFrame(document.querySelector("main[data-view=destination]"), dest, { call });
        return;
      }
      registry = null;
      let main, state;
      const workspace = kind === "w" ? workspaces.find((w) => w.id === id) : undefined;
      if (workspace) {
        const loaded = new Map();
        for (const p of workspace.panels) {
          const d = dashboards.find((x) => x.id === p.dashboardId);
          if (d) loaded.set(d.id, await load(d));
        }
        state = [workspace, [...loaded.values()]];
        main = () => h("div", {}, h("h1", {}, workspace.title), renderWorkspace(workspace, (x) => (loaded.has(x) ? draw(loaded.get(x)) : null)));
      } else {
        const d = dashboards.find((x) => x.id === id) ?? dashboards[0];
        const one = d ? await load(d) : null;
        state = one;
        main = () => (one ? draw(one) : h("p", { class: "empty" }, "No dashboards yet. Ask Claude to create one."));
      }
      const next = JSON.stringify([location.hash, dashboards.map((d) => [d.id, d.title]), workspaces, state]);
      if (next === last) return;
      last = next;
      put(frame(dashboards, workspaces, h("main", { "data-view": workspace ? "workspace" : kind === "d" ? "dashboard" : "home", ...(workspace ? { "data-id": workspace.id } : kind === "d" ? { "data-id": id } : {}) }, main())));
    } catch (e) {
      last = ""; registry = null; sourcesView?.destroy(); sourcesView = null;
      const out = h("button", { type: "button" }, "Sign out");
      out.on = { click: () => onSignOut?.() };
      root.replaceChildren(toDom(h("div", { class: "signin" }, h("p", { class: "error" }, e.status === 401 ? "Please sign in again." : e.status === 403 ? "You do not have access." : "Cannot reach Nexus."), onSignOut ? out : null)));
    } finally {
      busy = false;
      if (again) { again = false; refresh(); }
    }
  }
  addEventListener("hashchange", refresh);
  refresh();
  const timer = setInterval(() => { if (document.visibilityState === "visible" && document.activeElement?.tagName !== "SELECT") refresh(); }, 4000);
  return () => { clearInterval(timer); removeEventListener("keydown", onKey); removeEventListener("hashchange", onHash); quick.destroy(); closeFrame(); link.destroy(); ui.destroy(); };
}
