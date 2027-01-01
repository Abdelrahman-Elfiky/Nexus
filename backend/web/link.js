// The Claude link, browser side. It is OFF until the user presses Enable, and it is never turned on by loading or
// reloading the page. While it is off nothing is sent to the server and the server cannot send this tab anything.
// A command names a destination by id; this file checks its shape, runs it through `execute`, and reports what the
// page actually showed. It never builds an address and never evaluates anything it receives.

const TAB = /^[A-Za-z0-9_-]{22,64}$/, CMD = /^[A-Za-z0-9_-]{16,64}$/, DEST = /^[A-Za-z0-9_-]{1,64}$/;
const sleep = (ms, signal) => new Promise((resolve) => { const t = setTimeout(resolve, ms); signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true }); });
// One identifier per page load, kept only in memory. A reload or a duplicated tab therefore never shares one.
const newTabId = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function createLink({ getToken, execute, currentView = () => null, onChange = () => {} }) {
  const tabId = newTabId();
  const state = { status: "off", tabs: 0, message: "" }; // off | connecting | on | reconnecting | error
  let run = null, beat = null, queue = Promise.resolve();
  const set = (patch) => { Object.assign(state, patch); onChange({ ...state }); };
  const headers = async (json) => ({ authorization: `Bearer ${await getToken()}`, ...(json ? { "content-type": "application/json" } : {}) });
  const post = async (path, body) => fetch(path, { method: "POST", headers: await headers(true), body: JSON.stringify({ tabId, ...body }) });

  async function report() {
    if (!run || state.status !== "on") return;
    const view = currentView();
    try { await post("/api/session/state", { visible: document.visibilityState === "visible", view: view ? { kind: view.kind, ...(view.id ? { id: view.id } : {}), ...(view.frame ? { frame: view.frame } : {}) } : undefined }); } catch { /* the stream loop notices real problems */ }
  }

  const ack = (id, r) => post(`/api/session/commands/${id}/ack`, { ok: r.ok === true, view: r.view, destinationId: r.destinationId, frame: r.frame, rendered: r.rendered === true, error: r.error }).catch(() => {});

  async function runCommand(ev, mine) {
    const valid = ev && CMD.test(String(ev.id)) && ["open", "home", "back"].includes(ev.command)
      && (ev.command === "open" ? typeof ev.destinationId === "string" && DEST.test(ev.destinationId) : ev.destinationId === undefined) && Number.isFinite(ev.ttlMs);
    if (!valid) { if (ev && CMD.test(String(ev.id))) await ack(ev.id, { ok: false, error: "bad_command" }); return; }
    if (run !== mine) return;
    // Too little time left to be sure the answer arrives before the command expires: do not act on it.
    if (ev.ttlMs < 2000) return ack(ev.id, { ok: false, error: "expired_at_tab" });
    let result;
    try {
      result = await Promise.race([execute({ command: ev.command, destinationId: ev.destinationId }), sleep(Math.min(ev.ttlMs - 2000, 16000)).then(() => ({ ok: false, error: "tab_deadline" }))]);
    } catch { result = { ok: false, error: "render_failed" }; }
    if (run !== mine) return; // turned off meanwhile: report nothing
    await ack(ev.id, result);
    report(); // the server's picture of this tab is refreshed straight away
  }

  function fatal(mine, text) {
    if (run !== mine) return;
    run = null; clearInterval(beat); beat = null; mine.abort.abort();
    set({ status: "error", message: text, tabs: 0 });
  }

  function handle(ev, mine) {
    if (!ev || typeof ev.type !== "string") return;
    if (ev.type === "hello" || ev.type === "ping") {
      set({ status: "on", message: "", tabs: Number.isInteger(ev.tabs) ? ev.tabs : state.tabs });
      if (!beat) { beat = setInterval(report, 15000); report(); }
    } else if (ev.type === "command") queue = queue.then(() => runCommand(ev, mine));
    else if (ev.type === "refused") fatal(mine, ev.code === "too_many_tabs" ? "Too many tabs already have the Claude link on. Disconnect one first." : "The server refused the connection.");
  }

  async function read(res, mine) {
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let buffer = "", rotated = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 65536) break;
        let i;
        while ((i = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (ev?.type === "reconnect") rotated = true; // planned: the server ends the stream before the session token expires
          handle(ev, mine);
        }
      }
    } finally { reader.cancel().catch(() => {}); } // cancelling an aborted stream rejects; that is expected
    return rotated;
  }

  async function enable() {
    if (run) return;
    const mine = { abort: new AbortController() };
    run = mine;
    set({ status: "connecting", message: "", tabs: 0 });
    let delay = 1000;
    while (run === mine && !mine.abort.signal.aborted) {
      let rotated = false;
      try {
        const res = await fetch(`/api/session/events?tab=${tabId}`, { headers: await headers(false), signal: mine.abort.signal });
        if (res.status === 403) return fatal(mine, "Your account is not allowed to connect Claude to this tab.");
        if (!res.ok) throw new Error(String(res.status));
        delay = 1000;
        rotated = await read(res, mine);
      } catch { /* retry below */ }
      if (run !== mine || mine.abort.signal.aborted) break;
      if (rotated) continue;
      set({ status: "reconnecting" });
      await sleep(delay, mine.abort.signal);
      delay = Math.min(delay * 2, 10000);
    }
  }

  async function disable() {
    const mine = run;
    run = null; clearInterval(beat); beat = null;
    mine?.abort.abort();
    set({ status: "off", message: "", tabs: 0 }); // the tab shows "off" before anything else happens
    if (mine) { try { await post("/api/session/disconnect", {}); } catch { /* the server also drops a tab whose stream ended */ } }
  }

  const onVisible = () => report();
  document.addEventListener("visibilitychange", onVisible);
  addEventListener("hashchange", onVisible);
  return { tabId, enable, disable, state: () => ({ ...state }), destroy: () => { document.removeEventListener("visibilitychange", onVisible); removeEventListener("hashchange", onVisible); return disable(); } };
}

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const k of kids.flat()) if (k !== null && k !== undefined) n.append(k);
  return n;
};

/** The visible controls: a panel in the sidebar, a pill that stays on screen while the link is on, and a short announcement. */
export function createLinkUi(link) {
  const status = el("p", { class: "link-status" }), hint = el("p", { class: "muted small" }), action = el("button", { type: "button" });
  const panel = el("section", { class: "link-panel", "aria-label": "Claude link" }, el("h4", {}, "Claude link"), status, action, hint);
  const dot = el("span", { class: "link-dot", "aria-hidden": "true" }), pillText = el("span", {}), off = el("button", { type: "button" }, "Disconnect");
  const pill = el("div", { class: "link-pill", role: "status", "aria-live": "polite", hidden: "" }, dot, pillText, off);
  const toast = el("div", { class: "link-toast", role: "status", "aria-live": "polite", hidden: "" });
  document.body.append(pill, toast);
  action.addEventListener("click", () => (link.state().status === "off" || link.state().status === "error" ? link.enable() : link.disable()));
  off.addEventListener("click", () => link.disable());

  function draw(s) {
    const many = s.tabs > 1;
    status.textContent = { off: "Off. Claude cannot see or control this tab.", connecting: "Connecting…", reconnecting: "Connection lost. Reconnecting…", error: s.message || "Could not connect.",
      on: many ? `On, but ${s.tabs} tabs have the link on. Claude will refuse commands until only one tab is connected.` : "On. Claude can open your destinations in this tab." }[s.status];
    status.className = `link-status ${s.status === "on" && !many ? "ok" : s.status === "off" ? "" : "warn"}`;
    action.textContent = s.status === "off" || s.status === "error" ? "Enable Claude Link" : "Disconnect";
    hint.textContent = s.status === "off" ? "Nothing is shared until you turn this on. Reloading this page turns it off." : `Connected tabs: ${s.tabs}.`;
    pill.hidden = s.status === "off" || s.status === "error";
    pill.className = `link-pill ${s.status === "on" && !many ? "ok" : "warn"}`;
    pillText.textContent = s.status === "off" || s.status === "error" ? "" : s.status === "on" ? `Claude link on · ${s.tabs} tab${s.tabs === 1 ? "" : "s"}${many ? " — too many" : ""}` : s.status === "connecting" ? "Claude link connecting" : "Claude link reconnecting";
  }
  draw(link.state());
  let timer;
  return {
    panel, draw,
    announce(text) { toast.textContent = text; toast.hidden = false; clearTimeout(timer); timer = setTimeout(() => { toast.hidden = true; }, 5000); },
    destroy() { pill.remove(); toast.remove(); },
  };
}
