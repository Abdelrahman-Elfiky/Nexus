// The Claude link: which Nexus browser tabs have been connected by their user, and the navigation commands sent to them.
// Everything is in memory. A command names a destination by id and nothing else; it is bound to one user, one
// organization and one tab, can be answered once, and is reported successful only when that tab says what it actually showed.
import { randomBytes } from "node:crypto";
import { SCOPE_WRITE } from "./config.mjs";
import { ID } from "./destinations.mjs";

export const TAB_ID = /^[A-Za-z0-9_-]{22,64}$/;
export const COMMAND_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const COMMAND_TYPES = ["open", "home", "back"];
const VIEWS = new Set(["home", "destination", "destinations", "dashboard", "workspace", "chat"]);
// What the tab saw of the frame. "loaded" is only the browser's load event: a site that refuses framing fires it too.
export const FRAME_STATES = new Set(["loaded", "timeout", "window_mode", "error"]);
const BROWSER_ERRORS = new Set(["not_found", "no_history", "expired_at_tab", "render_failed", "bad_command"]);

export const MESSAGES = {
  no_active_session: "No Nexus browser tab has the Claude link enabled for this user and organization. Open Nexus, sign in and choose Enable Claude Link. Nothing was done.",
  multiple_active_sessions: "More than one Nexus tab has the Claude link enabled, so Nexus cannot tell which one you mean. Disconnect the others and try again. Nothing was done.",
  no_bound_tab: "This conversation is not bound to a browser tab. Bind a tab (the Claude link must be on in it) before asking to open anything. Nothing was done.",
  bound_tab_unavailable: "The tab bound to this conversation is not connected any more. Turn the Claude link on in it again, or bind another tab. Nothing was done.",
  cancelled: "The command was cancelled before it was sent. Nothing was done.",
  busy: "That tab is still working on earlier commands. Try again in a moment. Nothing was done.",
  rate_limited: "Too many navigation commands in the last minute. Try again shortly. Nothing was done.",
  unconfirmed: "The tab did not confirm in time, so it is not known whether anything changed.",
  session_disconnected: "The tab disconnected the Claude link before it confirmed.",
  forbidden: "You are not allowed to send navigation commands.",
  not_found: "That destination does not exist.",
  invalid: "That command is not valid.",
  unexpected_result: "The tab reported something other than what was asked, so the action is not counted as done.",
  rejected_by_browser: "The tab could not complete the action.",
  // Reasons a tab can give for rejecting a command.
  tab_not_found: "The destination is no longer available in the browser.",
  no_history: "There is nothing to go back to in this tab.",
  expired_at_tab: "The command reached the tab too late to be run.",
  render_failed: "The tab did not show the expected page.",
  tab_deadline: "The tab ran out of time before it could confirm the result, so it is not known whether anything changed.",
  bad_command: "The tab refused a command it did not understand.",
};

const keyOf = (u, o, t) => JSON.stringify([u, o, t]);
const fail = (code, extra = {}) => ({ ok: false, code, message: MESSAGES[code], ...extra });

export class SessionHub {
  /**
   * @param {{ now?: () => number, newId?: () => string, commandTtlMs?: number, reconnectGraceMs?: number, pingMs?: number,
   *           maxTabsPerUser?: number, maxQueued?: number, maxPerMinute?: number, log?: (event: string, fields: object) => void }} options
   */
  constructor({ now = Date.now, newId = () => randomBytes(16).toString("base64url"), commandTtlMs = 20000, reconnectGraceMs = 3000, pingMs = 15000,
    maxTabsPerUser = 5, maxQueued = 5, maxPerMinute = 30, log = () => {} } = {}) {
    Object.assign(this, { now, newId, commandTtlMs, reconnectGraceMs, pingMs, maxTabsPerUser, maxQueued, maxPerMinute, log });
    this.tabs = new Map();
    this.commands = new Map();
    this.recent = new Map(); // user -> timestamps of recent commands
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
  }
  setLog(log) { this.log = log; }

  /** Tabs of this user in this organization that have the link on (a stream is open, or one is re-opening right now). */
  eligible(userId, orgId) {
    const t = this.now();
    return [...this.tabs.values()].filter((x) => x.userId === userId && x.orgId === orgId && (x.stream || x.graceUntil > t));
  }
  /** Is this one of the caller's own connected tabs? (Used to bind a conversation to it.) */
  hasTab(userId, orgId, tabId) { return this.eligible(userId, orgId).some((t) => t.tabId === tabId); }
  status(userId, orgId) {
    const tabs = this.eligible(userId, orgId);
    const only = tabs.length === 1 ? tabs[0] : null;
    return { tabs: tabs.length, active: only && { documentVisible: only.visible, lastReportedSecondsAgo: only.reportedAt === null ? null : Math.max(0, Math.round((this.now() - only.reportedAt) / 1000)), view: only.view } };
  }

  /**
   * The user turned the link on in this tab (or it is re-opening its stream). `stream` is { send(object), end() }.
   * The stream is closed with a "reconnect" event at `closeAt`, so that a fresh session token is always used.
   */
  connect({ userId, orgId, tabId }, stream, { closeAt }) {
    if (!TAB_ID.test(tabId)) return { ok: false, code: "invalid" };
    const key = keyOf(userId, orgId, tabId);
    let tab = this.tabs.get(key);
    if (!tab) {
      if ([...this.tabs.values()].filter((x) => x.userId === userId).length >= this.maxTabsPerUser) return { ok: false, code: "too_many_tabs" };
      tab = { userId, orgId, tabId, stream: null, lastSeen: this.now(), visible: null, reportedAt: null, view: null, graceUntil: 0, queue: [], inflight: null, lastPing: this.now() };
      this.tabs.set(key, tab);
    }
    if (tab.stream) { try { tab.stream.end(); } catch { /* already closed */ } }
    tab.stream = stream;
    tab.graceUntil = 0;
    tab.lastSeen = this.now();
    clearTimeout(tab.rotate);
    tab.rotate = setTimeout(() => this.#rotate(tab, stream), Math.max(0, closeAt - this.now()));
    tab.rotate.unref();
    stream.send({ type: "hello", tabs: this.eligible(userId, orgId).length });
    this.log("link", { user: userId, org: orgId, event: "connected" });
    this.#flush(tab);
    return { ok: true, detach: () => this.#detach(tab, stream) };
  }
  #rotate(tab, stream) {
    if (tab.stream !== stream) return;
    tab.graceUntil = this.now() + this.reconnectGraceMs;
    try { stream.send({ type: "reconnect" }); stream.end(); } catch { /* closed */ }
  }
  #detach(tab, stream) {
    if (tab.stream !== stream) return;
    tab.stream = null;
    clearTimeout(tab.rotate);
    // A planned re-connect keeps the tab for a moment. Any other end (closed tab, lost network) removes it at once.
    if (tab.graceUntil > this.now()) return;
    this.#remove(tab, "session_disconnected");
  }
  #remove(tab, code) {
    this.tabs.delete(keyOf(tab.userId, tab.orgId, tab.tabId));
    clearTimeout(tab.rotate);
    for (const c of [tab.inflight, ...tab.queue]) if (c && c.state !== "done") this.#finish(c, fail(code, { delivered: c.state === "delivered" }), "disconnected");
    tab.queue = []; tab.inflight = null;
    this.log("link", { user: tab.userId, org: tab.orgId, event: "disconnected" });
  }

  /** The user turned the link off. The tab is dropped at once and anything still waiting for it fails. */
  disconnect({ userId, orgId, tabId }) {
    const tab = this.tabs.get(keyOf(userId, orgId, tabId));
    if (!tab) return false;
    const stream = tab.stream;
    tab.stream = null; tab.graceUntil = 0;
    this.#remove(tab, "session_disconnected");
    try { stream?.send({ type: "bye" }); stream?.end(); } catch { /* closed */ }
    return true;
  }

  update({ userId, orgId, tabId }, { visible, view }) {
    const tab = this.tabs.get(keyOf(userId, orgId, tabId));
    if (!tab || !tab.stream) return false;
    tab.lastSeen = this.now();
    tab.reportedAt = this.now();
    if (typeof visible === "boolean") tab.visible = visible;
    if (view && VIEWS.has(view.kind)) tab.view = { kind: view.kind, ...(typeof view.id === "string" && ID.test(view.id) ? { id: view.id } : {}), ...(view.kind === "destination" && (FRAME_STATES.has(view.frame) || view.frame === "pending") ? { frame: view.frame } : {}) };
    return true;
  }

  /**
   * Send one command to the user's single connected tab and wait for what that tab reports. The actor is checked again here
   * (scope, role, ownership) so this method is safe on its own, whatever the caller did. Resolves to { ok, ... }, never rejects.
   */
  issue(actor, spec, { destination, tabId, signal } = {}) {
    if (!actor || typeof actor.userId !== "string" || typeof actor.orgId !== "string" || !Array.isArray(actor.scopes)) return Promise.resolve(fail("forbidden"));
    if (!actor.scopes.includes(SCOPE_WRITE) || actor.role !== "editor") return Promise.resolve(fail("forbidden"));
    if (!COMMAND_TYPES.includes(spec?.type)) return Promise.resolve(fail("invalid"));
    if (signal?.aborted) return Promise.resolve(fail("cancelled"));
    if (spec.type === "open") {
      if (typeof spec.destinationId !== "string" || !ID.test(spec.destinationId)) return Promise.resolve(fail("invalid"));
      // Another person's destination is the same as a missing one.
      if (!destination || destination.id !== spec.destinationId || destination.orgId !== actor.orgId || destination.ownerId !== actor.userId) return Promise.resolve(fail("not_found"));
    } else if (spec.destinationId !== undefined) return Promise.resolve(fail("invalid"));

    const t = this.now();
    const recent = (this.recent.get(actor.userId) ?? []).filter((x) => t - x < 60000);
    if (recent.length >= this.maxPerMinute) return Promise.resolve(fail("rate_limited"));
    recent.push(t); this.recent.set(actor.userId, recent);

    // An explicit target (a conversation's bound tab) is used exactly or not at all: never another tab. Without one, the
    // ambiguity rule below applies unchanged.
    const tabs = tabId === undefined ? this.eligible(actor.userId, actor.orgId) : this.eligible(actor.userId, actor.orgId).filter((x) => x.tabId === tabId);
    if (tabs.length === 0) return Promise.resolve(fail(tabId === undefined ? "no_active_session" : "bound_tab_unavailable"));
    // Never guess between tabs: with more than one, nothing is sent anywhere.
    if (tabs.length > 1) return Promise.resolve(fail("multiple_active_sessions", { tabs: tabs.length }));
    const tab = tabs[0];
    if (tab.queue.length + (tab.inflight ? 1 : 0) >= this.maxQueued) return Promise.resolve(fail("busy"));

    return new Promise((resolve) => {
      const cmd = { id: this.newId(), type: spec.type, ...(spec.type === "open" ? { destinationId: spec.destinationId } : {}), userId: actor.userId, orgId: actor.orgId, tabId: tab.tabId,
        issuedAt: t, expiresAt: t + this.commandTtlMs, state: "queued", resolve, destinationName: destination?.definition?.name };
      cmd.timer = setTimeout(() => this.#expire(cmd, tab), this.commandTtlMs);
      cmd.timer.unref();
      this.commands.set(cmd.id, cmd);
      tab.queue.push(cmd);
      // Cancelled before it was ever sent: it is withdrawn and will never run. Once sent it cannot be recalled (outcome unknown).
      signal?.addEventListener("abort", () => {
        if (cmd.state !== "queued") return;
        tab.queue = tab.queue.filter((c) => c !== cmd);
        this.#finish(cmd, fail("cancelled", { delivered: false }), "cancelled");
      }, { once: true });
      this.log("link", { user: actor.userId, org: actor.orgId, event: "command_issued", command: cmd.type, ...(cmd.destinationId ? { destinationId: cmd.destinationId } : {}) });
      this.#flush(tab);
    });
  }

  #flush(tab) {
    while (tab.stream && !tab.inflight && tab.queue.length) {
      const cmd = tab.queue.shift();
      if (cmd.state !== "queued") continue;
      cmd.state = "delivered";
      tab.inflight = cmd;
      try {
        tab.stream.send({ type: "command", id: cmd.id, command: cmd.type, ...(cmd.destinationId ? { destinationId: cmd.destinationId } : {}), ttlMs: Math.max(0, cmd.expiresAt - this.now()) });
      } catch { /* the stream's close handler will fail the command */ }
    }
  }
  #expire(cmd, tab) {
    if (cmd.state === "done") return;
    const delivered = cmd.state === "delivered";
    this.#finish(cmd, fail("unconfirmed", { delivered, message: delivered ? MESSAGES.unconfirmed : `${MESSAGES.unconfirmed} The command was never delivered.` }), "expired");
    if (tab.inflight === cmd) tab.inflight = null;
    tab.queue = tab.queue.filter((c) => c !== cmd);
    this.#flush(tab);
  }
  #finish(cmd, result, outcome) {
    if (cmd.state === "done") return;
    cmd.state = "done"; cmd.outcome = outcome; cmd.finishedAt = this.now();
    clearTimeout(cmd.timer);
    this.log("link", { user: cmd.userId, org: cmd.orgId, event: "command_done", command: cmd.type, outcome: result.ok ? "ok" : result.code });
    cmd.resolve(result);
  }

  /**
   * The tab says what happened. Accepted only from the tab the command was sent to, for the same user and organization,
   * once, and before it expired. Returns { ok } or { ok: false, status } for the HTTP layer.
   */
  ack({ userId, orgId, tabId }, commandId, report) {
    const cmd = typeof commandId === "string" ? this.commands.get(commandId) : undefined;
    // Not yours, or not for this tab: the same answer as a command that does not exist.
    if (!cmd || cmd.userId !== userId || cmd.orgId !== orgId || cmd.tabId !== tabId) return { ok: false, status: 404 };
    if (cmd.state === "queued") return { ok: false, status: 409 };
    if (cmd.state === "done") return { ok: false, status: cmd.outcome === "acknowledged" ? 409 : 410 };
    const tab = this.tabs.get(keyOf(userId, orgId, tabId));
    this.#finish(cmd, this.#evaluate(cmd, report, tab), "acknowledged");
    if (tab && tab.inflight === cmd) { tab.inflight = null; this.#flush(tab); }
    return { ok: true };
  }
  #evaluate(cmd, report, tab) {
    const r = report && typeof report === "object" ? report : {};
    // The tab ran out of its own time: that is "not known", never a rejection by the browser.
    if (r.ok !== true && r.error === "tab_deadline") return fail("unconfirmed", { delivered: true, message: MESSAGES.tab_deadline });
    if (r.ok !== true) {
      const reason = BROWSER_ERRORS.has(r.error) ? r.error : "render_failed";
      return fail("rejected_by_browser", { reason, message: MESSAGES[reason === "not_found" ? "tab_not_found" : reason] });
    }
    const view = VIEWS.has(r.view) ? r.view : null;
    // "Done" means the tab showed what was asked for, as the tab itself observed it.
    const matches = cmd.type === "open" ? view === "destination" && r.destinationId === cmd.destinationId && r.rendered === true
      : cmd.type === "home" ? view === "home" && r.rendered === true
      : view !== null && r.rendered === true;
    if (!matches) return fail("unexpected_result");
    // The frame state is what the tab observed, and is reported as such. Whatever the tab says, the content of a site is never
    // verified by Nexus: it cannot look inside a cross-origin frame.
    const frame = view === "destination" ? (FRAME_STATES.has(r.frame) ? r.frame : "error") : undefined;
    return { ok: true, view, ...(cmd.type === "open" ? { destinationId: cmd.destinationId, name: cmd.destinationName } : {}), ...(frame ? { frame, contentVerified: false } : {}), documentVisible: tab?.visible ?? null, lastReportedSecondsAgo: tab?.reportedAt == null ? null : Math.max(0, Math.round((this.now() - tab.reportedAt) / 1000)) };
  }

  tick() {
    const t = this.now();
    for (const tab of [...this.tabs.values()]) {
      if (!tab.stream && tab.graceUntil && t > tab.graceUntil) { this.#remove(tab, "session_disconnected"); continue; }
      if (tab.stream && t - tab.lastPing >= this.pingMs) {
        tab.lastPing = t;
        try { tab.stream.send({ type: "ping", tabs: this.eligible(tab.userId, tab.orgId).length }); } catch { /* closed */ }
      }
    }
    for (const [id, c] of this.commands) if (c.state === "done" && t - c.finishedAt > 60000) this.commands.delete(id);
    for (const [u, list] of this.recent) { const keep = list.filter((x) => t - x < 60000); if (keep.length) this.recent.set(u, keep); else this.recent.delete(u); }
  }

  close() {
    clearInterval(this.timer);
    for (const tab of [...this.tabs.values()]) { const s = tab.stream; tab.stream = null; tab.graceUntil = 0; this.#remove(tab, "session_disconnected"); try { s?.end(); } catch { /* closed */ } }
  }
}
