// Conversation storage for the in-Nexus chat. Plain JSON, written atomically, like the registry store.
// Text only: nothing here executes, fetches or interprets a message. Every conversation belongs to exactly one user in one
// organization; the HTTP layer (allowedChat) enforces that, and this class never returns another owner's data to a caller that
// asks through list()/get-by-actor.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { replaceFile, withLock, writing } from "./file-lock.mjs";

export const CHAT_LIMITS = { conversations: 50, messages: 200, text: 8000, assistantText: 32000, title: 60 };
export const CONV_ID = /^c_[a-f0-9]{16}$/;
const MSG_ID = () => `m_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const ROLES = new Set(["user", "assistant", "system", "tool"]);

/** One message's text: a string, no control characters other than newline and tab, within the limit. */
export function cleanText(raw, max = CHAT_LIMITS.text) {
  if (typeof raw !== "string") return { ok: false, reason: "invalid", message: "Send the message as text." };
  const text = [...raw.replace(/\r\n?/g, "\n")].filter((ch) => { const c = ch.codePointAt(0); return ch === "\n" || ch === "\t" || !(c < 32 || c === 127 || c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)); }).join("").trim();
  if (!text) return { ok: false, reason: "empty", message: "Type a message first." };
  if (text.length > max) return { ok: false, reason: "too_long", message: `A message can have at most ${max} characters.` };
  return { ok: true, text };
}

export class ConversationStore {
  constructor(path, { now = Date.now } = {}) { this.path = path; this.now = now; this.listeners = new Map(); mkdirSync(dirname(path), { recursive: true }); }
  /** Live updates for one conversation (same process). Returns the function that stops listening. */
  subscribe(id, fn) { const set = this.listeners.get(id) ?? new Set(); set.add(fn); this.listeners.set(id, set); return () => { set.delete(fn); if (!set.size) this.listeners.delete(id); }; }
  emit(id, event) { for (const fn of [...(this.listeners.get(id) ?? [])]) { try { fn(event); } catch { /* one broken listener never stops the others */ } } }
  #read() {
    if (!existsSync(this.path)) return { conversations: {} };
    const d = JSON.parse(readFileSync(this.path, "utf8"));
    if (!d || typeof d.conversations !== "object" || d.conversations === null || Array.isArray(d.conversations)) throw Object.assign(new Error("the conversation file is damaged"), { code: "store_damaged" });
    return d;
  }
  #change(fn) { return withLock(this.path, () => writing(this.path, () => { const d = this.#read(); const out = fn(d); replaceFile(this.path, JSON.stringify(d, null, 2), { flush: false }); return out; })); }

  /** The caller's own conversations, newest first, without their messages. */
  list(actor) {
    return Object.entries(this.#read().conversations).filter(([, c]) => c.orgId === actor.orgId && c.ownerId === actor.userId)
      .map(([id, c]) => ({ id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: c.messages.length }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
  /** Raw lookup, for the authorization check; never hand the result to a caller without checking the owner first. */
  get(id) { const c = this.#read().conversations; return Object.hasOwn(c, id) ? { id, ...c[id] } : null; }

  create(actor, title = "") { return withLock(this.path, () => this.#create(actor, title)); }
  #create(actor, title) {
    const mine = this.list(actor);
    if (mine.length >= CHAT_LIMITS.conversations) return { ok: false, reason: "limit", message: `You can have at most ${CHAT_LIMITS.conversations} conversations. Delete one first.` };
    const id = `c_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const t = this.now();
    const conv = { ownerId: actor.userId, orgId: actor.orgId, title: String(title).slice(0, CHAT_LIMITS.title) || "New conversation", titled: Boolean(title), createdAt: t, updatedAt: t, tabId: null, messages: [] };
    this.#change((d) => { d.conversations[id] = conv; });
    return { ok: true, value: { id, ...conv } };
  }
  /** Account deletion: every conversation this person owns, with its messages. Returns how many were removed. */
  removeOwnedBy(userId) {
    let ids = [];
    this.#change((d) => { ids = Object.entries(d.conversations).filter(([, c]) => c.ownerId === userId).map(([id]) => id); for (const id of ids) delete d.conversations[id]; });
    for (const id of ids) this.emit(id, { type: "closed", reason: "deleted" });
    return ids.length;
  }
  remove(id) { this.#change((d) => { delete d.conversations[id]; }); this.emit(id, { type: "closed", reason: "deleted" }); }

  append(id, { role, text, status, ...extra }) {
    if (!ROLES.has(role)) throw new Error("bad role");
    return this.#change((d) => {
      const c = d.conversations[id];
      if (!c) return { ok: false, reason: "not_found" };
      if (c.messages.length >= CHAT_LIMITS.messages) return { ok: false, reason: "limit", message: `A conversation can have at most ${CHAT_LIMITS.messages} messages. Start a new one.` };
      const m = { id: MSG_ID(), role, text: String(text), at: this.now(), status, ...extra };
      c.messages.push(m);
      c.updatedAt = m.at;
      queueMicrotask(() => this.emit(id, { type: "message", message: m }));
      if (role === "user" && !c.titled) { c.title = m.text.replace(/\s+/g, " ").slice(0, CHAT_LIMITS.title); c.titled = true; }
      return { ok: true, value: m };
    });
  }
  /** Changes a message's status, or appends to its text (a streamed reply). */
  patch(id, messageId, { status, appendText, set }) {
    return this.#change((d) => {
      const m = d.conversations[id]?.messages.find((x) => x.id === messageId);
      if (!m) return { ok: false, reason: "not_found" };
      if (status !== undefined) m.status = status;
      if (typeof appendText === "string") m.text = (m.text + appendText).slice(0, CHAT_LIMITS.assistantText);
      for (const k of ["text", "detail"]) if (set && typeof set[k] === "string") m[k] = set[k].slice(0, k === "text" ? 500 : 1000);
      d.conversations[id].updatedAt = this.now();
      queueMicrotask(() => this.emit(id, { type: "message", message: { ...m } }));
      return { ok: true, value: m };
    });
  }
  setBinding(id, tabId) { this.#change((d) => { if (d.conversations[id]) d.conversations[id].tabId = tabId; }); this.emit(id, { type: "binding" }); }
  /** After a restart no reply can still be streaming: whatever was, is now honestly marked interrupted. */
  markInterrupted() {
    return this.#change((d) => {
      let n = 0;
      for (const c of Object.values(d.conversations)) for (const m of c.messages) {
        if (m.status === "streaming") { m.status = "interrupted"; n++; }
        // A tool that was running when the process ended: whether it happened is unknown, and it is never run again.
        else if (m.role === "tool" && m.status === "running") { m.status = "unconfirmed"; m.text = `${m.tool}: outcome unknown (interrupted)`; n++; }
      }
      return n;
    });
  }
}
