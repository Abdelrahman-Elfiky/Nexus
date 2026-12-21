// The destination page: a toolbar and, for destinations that can be shown, a frame that loads the website itself.
// Nothing is copied, proxied or recreated: the browser loads the original site directly, inside a sandboxed frame that is
// served by a same-origin viewer page (see src/viewer.mjs). The frame is created when this page is shown and destroyed
// when it is left; nothing keeps running in the background.
import { h } from "./render.js";

const host = (url) => { try { return new URL(url).host; } catch { return ""; } };
const WHY = { not_allowed: "This address is not allowed in this environment.", same_origin: "Nexus does not show itself inside Nexus.", not_found: "That destination does not exist any more.", rate_limited: "Too many views were requested. Try again in a moment." };

export function renderViewer(dest) {
  if (!dest) {
    return h("div", { class: "viewer" }, h("h1", {}, "Destination not found"),
      h("p", { class: "muted" }, "It was deleted, or it is not one of yours. Nothing was opened."), h("a", { href: "#/destinations" }, "Go to Destinations"));
  }
  const framed = dest.mode !== "window";
  return h("div", { class: "viewer" },
    h("div", { class: "viewer-bar" },
      h("div", {}, h("h1", {}, dest.name), h("p", { class: "muted small" }, host(dest.url), dest.description ? ` · ${dest.description}` : "")),
      h("div", { class: "viewer-actions" },
        framed ? h("button", { type: "button", id: "frame-reload" }, "Reload") : null,
        h("a", { class: "button-link", href: dest.url, target: "_blank", rel: "noopener noreferrer" }, "Open in new tab"),
        h("a", { href: `#/destinations/${dest.id}` }, "Manage"))),
    framed ? h("div", { id: "frame-slot", class: "frame-slot", "aria-label": `${dest.name} (original website)` }) : h("div", { class: "viewer-box", role: "note" },
      h("h2", {}, "Opens in its own window"),
      h("p", {}, "You noted that this destination needs its own window. Nexus does not load it here. Use “Open in new tab”.")),
    framed ? h("p", { class: "small", id: "frame-status", role: "status", "aria-live": "polite" }, "Loading the website…") : null,
    framed ? h("p", { class: "muted small", id: "frame-hint" }, "This is the original website, shown by your browser. If this area stays blank, the site may not allow itself to be shown inside other pages. Nexus cannot see why; use “Open in new tab”.") : null);
}

/**
 * Creates the frame for the destination page that is currently on screen. `call` is the authenticated API helper.
 * Returns { destroy }. The state is published on <main data-frame="..."> so that the page, and Claude's confirmation, read it
 * from what the browser actually did: pending | loaded | timeout | error | window_mode.
 */
export function mountFrame(main, dest, { call }) {
  const slot = main.querySelector("#frame-slot");
  if (!slot) { main.dataset.frame = "window_mode"; return { destroy() {} }; }
  const status = main.querySelector("#frame-status");
  const SAY = { pending: "Loading the website…", loaded: "The browser finished loading the frame. This does not prove the site is showing: if the area is blank, the site does not allow itself to be shown here.",
    timeout: "Still waiting. The site may be slow, may need you to sign in, or may not allow itself to be shown here.", error: "Nexus could not prepare this view." };
  const set = (s, text) => { main.dataset.frame = s; if (status) status.textContent = text ?? SAY[s] ?? ""; };
  let frame = null, dead = false, deadline = null;
  // Only our own viewer page may report. A message from the destination itself (another origin, another window) is ignored.
  const onMessage = (e) => {
    if (dead || !frame || e.source !== frame.contentWindow || e.origin !== location.origin) return;
    const d = e.data;
    if (d && d.source === "nexus-viewer" && (d.state === "loaded" || d.state === "timeout")) set(d.state);
  };
  addEventListener("message", onMessage);
  async function load() {
    set("pending");
    // The tab's own limit, counted from the request for the ticket: the ticket, the viewer page and the viewer's 4 s timer all fit inside it.
    clearTimeout(deadline);
    deadline = setTimeout(() => { if (!dead && main.dataset.frame === "pending") set("timeout"); }, 7000);
    let r;
    try { r = await call(`/api/destinations/${dest.id}/view`, "POST"); } catch (e) {
      if (dead) return;
      const why = WHY[e.detail?.error] ?? (e.status === 401 ? "Please sign in again." : "Nexus could not prepare the view.");
      slot.replaceChildren(Object.assign(document.createElement("p"), { className: "error", textContent: why }));
      return set("error", why);
    }
    if (dead) return;
    if (!/^\/view\/[A-Za-z0-9_-]{22,64}$/.test(r?.src ?? "")) return set("error");
    frame?.remove();
    frame = document.createElement("iframe");
    frame.className = "site-frame";
    frame.title = dest.name;
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.src = r.src;
    slot.replaceChildren(frame);
  }
  main.querySelector("#frame-reload")?.addEventListener("click", load);
  load();
  return { destroy() { dead = true; clearTimeout(deadline); removeEventListener("message", onMessage); frame?.remove(); frame = null; } };
}
