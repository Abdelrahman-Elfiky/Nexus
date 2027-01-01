// The conversation inside Nexus. It shows what the server stored and nothing else (kept current by a live stream of that one
// conversation: a snapshot, then upserts by message id, so a reconnect can never duplicate a message): a message is "processed" only when the
// server says a real provider answered it. With no provider configured it says so plainly and never shows an assistant reply
// that did not come from one. All text from the server goes into the page as text, never as markup.
import { h } from "./render.js";
import { consentPanel } from "./consent.js";

const STATE_LABEL = { not_processed: "not processed", cancelled: "stopped", timed_out: "timed out", error: "failed", interrupted: "interrupted", streaming: "answering…" };
const ROLE_LABEL = { user: "You", assistant: "Assistant", system: "Nexus", tool: "Tool" };   // an assistant message shows the provider that really wrote it
const on = (node, handlers) => { node.on = handlers; return node; };

export function mountChat(container, { call, toDom, link, getToken }) {
  let list = { provider: { configured: false, message: "" }, conversations: [] };
  let conv = null, error = "", sending = false, dead = false, live = false, stream = null, sharing = null;

  const draw = () => {
    if (dead) return;
    const keepText = container.querySelector("textarea")?.value ?? "";
    const provider = conv?.provider ?? list.provider;
    const linkOn = link?.state().status === "on";
    const bound = conv?.binding;
    const sidebar = h("div", { class: "chat-list" },
      on(h("button", { type: "button", id: "chat-new" }, "New conversation"), { click: () => act(async () => { conv = await call("/api/conversations", "POST"); await reload(); }) }),
      h("ul", {}, list.conversations.map((c) => h("li", {}, on(h("button", { type: "button", class: conv?.id === c.id ? "current" : "", "aria-label": `Open conversation ${c.title}` }, c.title), { click: () => open(c.id) })))));
    const liveLine = conv && h("span", { class: "muted small", id: "chat-live", role: "status" }, live ? "Live" : "Reconnecting…");
    const status = h("div", { class: provider.configured ? "chat-banner ok" : "chat-banner", role: "status", id: "chat-provider" }, provider.configured ? `AI connection: ${provider.name}` : provider.message || "The AI connection is not configured.");
    const bindLine = conv && h("p", { class: "muted small", id: "chat-binding" },
      bound.state === "connected" ? "Claude can open destinations in the tab bound to this conversation. " : bound.state === "disconnected" ? "The tab bound to this conversation is no longer connected. " : "No browser tab is bound to this conversation. ",
      linkOn && bound.tabId !== link.tabId ? on(h("button", { type: "button", id: "chat-bind" }, "Use this tab"), { click: () => act(async () => { conv = await call(`/api/conversations/${conv.id}/binding`, "PUT", { tabId: link.tabId }); }) }) : null,
      !linkOn && bound.state !== "connected" ? "Turn on the Claude link in the sidebar to bind this tab. " : null,
      bound.tabId ? on(h("button", { type: "button", id: "chat-unbind" }, "Unbind"), { click: () => act(async () => { conv = await call(`/api/conversations/${conv.id}/binding`, "PUT", { tabId: null }); }) }) : null);
    const messages = h("ol", { class: "chat-messages", "aria-label": "Conversation", "aria-live": "polite" }, (conv?.messages ?? []).map((m) =>
      h("li", { class: `msg ${m.role}` }, h("strong", {}, (m.role === "assistant" && m.provider) || ROLE_LABEL[m.role] || m.role), m.status && STATE_LABEL[m.status] ? h("span", { class: "tag" }, STATE_LABEL[m.status]) : null, h("div", { class: "msg-text" }, m.text), approval(m))));
    const active = conv?.turn.active;
    const input = h("textarea", { id: "chat-input", rows: "3", maxlength: "8000", "aria-label": "Message", placeholder: "Type a request, for example “Open my Newsletter Dashboard”" });
    const form = on(h("form", { class: "chat-form" }, input,
      h("div", { class: "actions" }, h("button", { type: "submit", id: "chat-send", ...(sending || active || !conv ? { disabled: true } : {}) }, "Send"),
        active ? on(h("button", { type: "button", id: "chat-stop" }, "Stop"), { click: () => act(() => call(`/api/conversations/${conv.id}/cancel`, "POST")) }) : null)),
      { submit: (e) => { e.preventDefault(); send(); } });
    const consent = consentPanel(sharing, { grant: (body) => consentAct("/api/consent", body), revoke: (body) => consentAct("/api/consent/revoke", body) });
    const main = h("div", { class: "chat" }, h("h1", {}, "Conversation"), status, liveLine, consent, h("div", { class: "chat-body" }, sidebar,
      h("div", { class: "chat-pane" }, conv ? [bindLine, messages, error ? h("p", { class: "error", role: "alert", id: "chat-error" }, error) : null, form] : h("p", { class: "empty" }, "Start a conversation to begin."))));
    container.replaceChildren(toDom(main));
    const box = container.querySelector("textarea");
    if (box) { box.value = keepText; box.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }); }
    container.querySelector(".chat-messages")?.lastElementChild?.scrollIntoView?.({ block: "end" });
  };

  async function act(fn) {
    error = "";
    try { await fn(); } catch (e) { error = e.detail?.message ?? (e.status === 401 ? "Please sign in again." : e.status === 403 ? "You are not allowed to do that." : "Cannot reach Nexus."); }
    draw();
  }
  // A request by the assistant to open something waits here for the person. Nothing the assistant writes can answer it.
  function approval(m) {
    let approvalId = null;
    if (m.role === "tool" && m.status === "running") { try { approvalId = JSON.parse(m.detail ?? "{}").approvalId ?? null; } catch { approvalId = null; } }
    if (!approvalId) return null;
    const answer = (decision) => act(() => call(`/api/conversations/${conv.id}/approvals`, "POST", { approvalId, decision }));
    return h("div", { class: "actions" }, on(h("button", { type: "button", id: "chat-approve" }, "Allow once"), { click: () => answer("approve") }), on(h("button", { type: "button", id: "chat-decline" }, "Decline"), { click: () => answer("decline") }));
  }
  // Only what the server answers is shown: a choice is never displayed as saved or withdrawn unless the server said so.
  async function consentAct(path, body) {
    await act(async () => {
      try { sharing = await call(path, "POST", body); }
      catch (e) { sharing = await call("/api/consent").catch(() => null); throw e; }
    });
  }
  async function reload() { list = await call("/api/conversations"); if (conv) { conv = await call(`/api/conversations/${conv.id}`); follow(conv.id); } }
  async function open(id) { await act(async () => { conv = await call(`/api/conversations/${id}`); follow(conv.id); }); }
  async function send() {
    const box = container.querySelector("textarea");
    const text = box?.value.trim();
    if (!text || sending || !conv) return;
    sending = true; draw();
    await act(async () => {
      const r = await call(`/api/conversations/${conv.id}/messages`, "POST", { text });
      // The stream delivers the same messages; adding them by id here keeps one copy of each.
      for (const m of r.conversation.messages) upsert(m);
      conv.turn = r.conversation.turn;
      list = await call("/api/conversations");
      sharing = await call("/api/consent").catch(() => null);
      const b = container.querySelector("textarea"); if (b) b.value = "";
    });
    sending = false; draw();
  }
  const upsert = (m) => { const at = conv.messages.findIndex((x) => x.id === m.id); if (at >= 0) conv.messages[at] = m; else conv.messages.push(m); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // One live stream, for the conversation on screen only. Switching conversations or leaving the page ends it; if the connection drops
  // (or the short-lived session token runs out) it reconnects and starts again from a fresh snapshot.
  function follow(id) {
    stream?.abort();
    const mine = (stream = new AbortController());
    (async () => {
      let delay = 500;
      while (!mine.signal.aborted && !dead) {
        try {
          const res = await fetch(`/api/conversations/${id}/events`, { headers: { authorization: `Bearer ${await getToken()}` }, signal: mine.signal });
          if (res.status === 404 || res.status === 403) { live = false; if (!mine.signal.aborted) { conv = null; error = "That conversation is not available."; list = await call("/api/conversations").catch(() => list); draw(); } return; }
          if (!res.ok || !res.body) throw new Error("stream");
          live = true; delay = 500; draw();
          const reader = res.body.getReader(), dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let at;
            while ((at = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); if (line) apply(JSON.parse(line)); }
          }
        } catch { /* fall through to the reconnect */ }
        live = false;
        if (mine.signal.aborted || dead) return;
        draw();
        await sleep(delay); delay = Math.min(delay * 2, 8000);
      }
    })();
  }
  function apply(ev) {
    if (dead || !conv) return;
    if (ev.type === "snapshot") conv = ev.conversation;
    else if (ev.type === "message") upsert(ev.message);
    else if (ev.type === "turn") conv.turn = { active: ev.active };
    else if (ev.type === "binding" && ev.binding) conv.binding = ev.binding;
    else if (ev.type === "closed") {
      if (ev.reason === "deleted" || ev.reason === "not_authorized") { stream?.abort(); live = false; conv = null; error = ev.reason === "deleted" ? "" : "You no longer have access."; call("/api/conversations").then((l) => { list = l; draw(); }, () => draw()); }
      return draw();
    } else return;
    draw();
  }
  (async () => { await act(async () => { sharing = await call("/api/consent").catch(() => null); list = await call("/api/conversations"); if (list.conversations[0]) { conv = await call(`/api/conversations/${list.conversations[0].id}`); follow(conv.id); } }); })();
  draw();
  // The link panel is outside this page: when the link is turned on or off, show the matching binding choices.
  let seenLink = link?.state().status;
  const watch = setInterval(async () => {
    const now = link?.state().status;
    if (now === seenLink) return;
    seenLink = now;
    if (conv) { try { conv = await call(`/api/conversations/${conv.id}`); } catch { /* shown on the next action */ } }
    draw();
  }, 1000);
  return { destroy() { dead = true; stream?.abort(); clearInterval(watch); } };
}
