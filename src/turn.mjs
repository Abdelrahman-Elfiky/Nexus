// Runs one reply for one conversation: streams provider events into stored messages, runs authorized tool calls, and ends
// every turn in an honest final state (complete, cancelled, timed_out, error). Nothing here invents text: only what the
// provider yields is stored as the assistant's reply.
//
// Tool lifecycle (each call is one stored "tool" message): running -> ok | error | unconfirmed.
//   * ok / error      the bridge ran it (or refused it) and said so.
//   * unconfirmed     a write whose outcome is unknown (timeout, cancel, no tab confirmation, restart). The provider is told
//                     `outcomeUnknown: true`; Nexus never re-runs it on its own.
// A repeated tool call id within a turn returns the first result (after authorizing it again) and runs nothing again.
// Nothing reaches the provider without the consent guard of the person's current grant, and only messages of that grant are sent.
import { CHAT_LIMITS } from "./conversations.mjs";
import { createHash, randomUUID } from "node:crypto";
import { hasSecret } from "./content.mjs";
import { providerLabel } from "./provider.mjs";

const MAX_TOOL_CALLS = 8;
// What is kept of a tool call in the stored conversation: the tool's name, the NAMES of its arguments (never their values) and, for the
// result, only its status, an error code and a few harmless flags or counts. Raw data (rows, dashboard bodies, addresses) is given to
// the provider in memory for that reply and never written down.
const SAFE_FLAGS = ["view", "frame", "rendered", "contentVerified", "bound", "connected", "delivered"];
const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const argNames = (args) => args && typeof args === "object" ? Object.keys(args).slice(0, 10).map((k) => String(k).slice(0, 30)).join(",") : "";
function safeDetail(result) {
  if (!result.ok) return JSON.stringify({ error: String(result.error ?? "failed").slice(0, 60), ...(result.outcomeUnknown ? { outcomeUnknown: true } : {}) });
  const v = result.value;
  if (Array.isArray(v)) return JSON.stringify({ items: v.length });
  if (v && typeof v === "object") {
    const o = {};
    for (const k of SAFE_FLAGS) if (typeof v[k] === "boolean" || (typeof v[k] === "string" && v[k].length <= 20)) o[k] = v[k];
    for (const k of ["rows", "items", "dashboards", "sources", "workspaces"]) if (Array.isArray(v[k])) o[k] = v[k].length;
    return JSON.stringify({ ...o, fields: Object.keys(v).length });
  }
  return "{}";
}

/** Whether the person whose conversation this is still has a live page on it: an open stream, or one that closed a moment ago. */
export class Presence {
  #m = new Map();
  constructor(now = Date.now) { this.now = now; }
  #entry(id) { let e = this.#m.get(id); if (!e) this.#m.set(id, e = { open: 0, last: this.now() }); return e; }
  touch(id) { this.#entry(id).last = this.now(); }
  open(id) { const e = this.#entry(id); e.open++; e.last = this.now(); let done = false; return () => { if (done) return; done = true; e.open = Math.max(0, e.open - 1); e.last = this.now(); }; }
  alive(id, graceMs) { const e = this.#m.get(id); return !!e && (e.open > 0 || this.now() - e.last < graceMs); }
  prune(id) { if (this.#m.get(id)?.open === 0) this.#m.delete(id); }
}

export class TurnRunner {
  /** @param {{ chats: import("./conversations.mjs").ConversationStore, provider: any, toolsFor?: (actor: any, conversationId: string) => any, timeoutMs?: number, log?: Function }} o */
  constructor({ chats, provider, toolsFor = null, timeoutMs = 120000, presence = null, graceMs = 30000, log = () => {} }) {
    Object.assign(this, { chats, provider, toolsFor, timeoutMs, presence, graceMs, log });
    this.active = new Map();
  }
  isActive(id) { return this.active.has(id); }

  /** Stops every reply whose consent no longer holds. */
  recheck() { for (const turn of this.active.values()) if (turn.guard.alive() !== true) { turn.cause ??= "consent_ended"; turn.abort.abort(); this.log("chat_consent_ended", {}); } }

  /** The person's answer to "may this be opened?". One-shot, and only for a request still waiting in this conversation. */
  answer(id, approvalId, approved) {
    const turn = this.active.get(id), pending = turn?.approval;
    if (!pending || pending.id !== approvalId) return false;
    turn.approval = null;
    pending.resolve(approved === true);
    return true;
  }

  /**
   * Starts a reply and returns at once; progress arrives as stored messages (and live events). `guard` is the consent in force for
   * this person (consent.chatTurn): without one nothing is given to the provider.
   */
  start({ actor, conversation, guard = null }) {
    if (!this.provider) return { ok: false, code: "ai_not_configured" };
    if (!guard || guard.alive() !== true) return { ok: false, code: "consent_required", message: "Sharing with the AI provider is off." };
    if (this.active.has(conversation.id)) return { ok: false, code: "busy" };
    if ((this.chats.get(conversation.id)?.messages.length ?? 0) >= CHAT_LIMITS.messages - 1) return { ok: false, code: "limit", message: "This conversation is full. Start a new one." };
    const abort = new AbortController();
    // The assistant's message is created when its first text arrives (so tool rows come first), or at the end if none did.
    const turn = { abort, cause: null, messageId: null, guard, approval: null };
    this.active.set(conversation.id, turn);
    this.chats.emit(conversation.id, { type: "turn", active: true });
    const timer = setTimeout(() => { turn.cause = "timed_out"; abort.abort(); }, this.timeoutMs);
    // The turn belongs to the person's live page. If the page is gone for longer than the grace period (signed out, tab closed, network
    // lost for good) the turn is stopped. A normal reconnect or token renewal takes seconds and never trips this.
    this.presence?.touch(conversation.id);
    // The same watch notices consent ended from outside (operator switch, disconnect, expiry).
    const watch = setInterval(() => {
      if (guard.alive() !== true) { turn.cause ??= "consent_ended"; abort.abort(); }
      else if (this.presence && !this.presence.alive(conversation.id, this.graceMs)) { turn.cause ??= "session_lost"; abort.abort(); }
    }, Math.max(20, Math.min(250, this.graceMs / 4)));
    this.#run(actor, conversation.id, turn).finally(() => { clearTimeout(timer); clearInterval(watch); this.presence?.prune(conversation.id); this.active.delete(conversation.id); this.chats.emit(conversation.id, { type: "turn", active: false }); });
    return { ok: true };
  }
  cancel(id) {
    const turn = this.active.get(id);
    if (!turn) return false;
    turn.cause ??= "cancelled";
    turn.abort.abort();
    return true;
  }

  /** Waits for the person. Resolves false if they decline or the reply is stopped. */
  #approval(turn, approvalId) {
    return new Promise((resolve) => {
      const no = () => done(false);
      const done = (v) => { turn.abort.signal.removeEventListener("abort", no); resolve(v); };
      turn.abort.signal.addEventListener("abort", no, { once: true });
      turn.approval = { id: approvalId, resolve: done };
    });
  }

  /** Runs one tool call for the model, asking the person first when the policy requires it. Consent is checked again after the wait. */
  async #callTool(actor, id, turn, bridge, name, args, rowId) {
    const { guard } = turn;
    if (guard.needsApproval(name)) {
      const target = guard.nameOf(args.destinationId);
      if (target === null) return { ok: false, error: "not_found" };
      const approvalId = randomUUID();
      const answer = this.#approval(turn, approvalId);
      if (rowId) this.chats.patch(id, rowId, { set: { text: `The assistant asks to open “${target}”.`, detail: JSON.stringify({ approvalId }) } });
      const approved = await answer;
      if (turn.abort.signal.aborted) return { ok: false, error: "cancelled" }; // nothing was run
      if (!approved) return { ok: false, error: "declined_by_user" };
      if (!guard.allows(name)) return { ok: false, error: "not_authorized" };
    }
    try { return await bridge.call(name, args, { signal: turn.abort.signal }); } catch { return { ok: false, error: "tool_failed" }; }
  }

  async #run(actor, id, turn) {
    const { chats, provider } = this;
    const { guard } = turn;
    const label = providerLabel(provider);
    const ensure = () => { turn.messageId ??= chats.append(id, { role: "assistant", text: "", status: "streaming", provider: label }).value?.id; return turn.messageId; };
    const stop = (cause) => { turn.cause ??= cause; turn.abort.abort(); throw new Error("aborted"); };
    const finish = (status) => {
      if (ensure()) chats.patch(id, turn.messageId, { status });
      // Only a complete, screened reply produced under this grant can ever be sent again.
      if (status === "complete" && guard.alive() === true && !hasSecret(chats.get(id)?.messages.find((m) => m.id === turn.messageId)?.text ?? "")) guard.remember(turn.messageId);
      if (turn.cause === "session_lost") chats.append(id, { role: "system", text: "Nexus stopped this reply because your session ended. Nothing further was run.", status: "notice" });
      if (turn.cause === "consent_ended") chats.append(id, { role: "system", text: "Nexus stopped this reply because sharing was turned off. What had already been sent cannot be taken back.", status: "notice" });
    };
    try {
      // Only messages that became eligible under THIS grant. Earlier tool calls travel as name and outcome: never arguments or data.
      const history = (chats.get(id)?.messages ?? []).filter((m) => guard.eligible(m.id) && ((m.role === "user" && m.status !== "not_processed") || (m.role === "assistant" && m.status === "complete") || (m.role === "tool" && ["ok", "error", "unconfirmed", "cancelled"].includes(m.status))))
        .map((m) => m.role === "tool" ? { role: "tool", tool: m.tool, status: m.status, outcomeUnknown: m.status === "unconfirmed", text: `${m.tool}: ${m.status}` } : { role: m.role, text: m.text });
      const bridge = this.toolsFor ? this.toolsFor(actor, id) : null;
      const available = bridge ? bridge.list().filter((t) => guard.allows(t.name)) : [];
      const names = new Set(available.map((t) => t.name));
      const results = new Map(); // tool call id -> minimized result: a repeated id never runs twice
      const unknownCalls = new Set(); // name+arguments of calls whose outcome is unknown: the same call is never run again in this reply
      // `subject` is an opaque hash of the person (never the id itself): it lets a provider keep per-person budgets and tag requests.
      const subject = createHash("sha256").update(`${actor.userId}|${actor.orgId}`).digest("hex").slice(0, 32);
      // Screened here, and by the provider again immediately before each request it makes.
      if (guard.gate(JSON.stringify({ messages: history, tools: available })) !== true) return guard.alive() === true ? finish("error") : stop("consent_ended");
      const it = provider.send({ messages: history, tools: available, signal: turn.abort.signal, subject, gate: (payload) => !turn.abort.signal.aborted && guard.gate(payload) === true });
      let calls = 0, next = undefined;
      for (;;) {
        const step = await Promise.race([it.next(next), new Promise((_, rej) => turn.abort.signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true }))]);
        next = undefined;
        if (turn.abort.signal.aborted) throw new Error("aborted");
        if (guard.alive() !== true) stop("consent_ended");
        if (step.done) return finish("complete");
        const ev = step.value ?? {};
        if (ev.type === "text_delta" && typeof ev.text === "string") { if (ensure()) chats.patch(id, turn.messageId, { appendText: ev.text }); }
        else if (ev.type === "tool_call") {
          const callId = typeof ev.id === "string" ? ev.id.slice(0, 80) : `auto_${calls}`;
          if (results.has(callId)) {
            // A cached result is authorized again, exactly like a new one.
            const cached = results.get(callId);
            next = guard.allows(cached.tool) ? { ...cached.result, duplicate: true } : { ok: false, error: "not_authorized", duplicate: true };
            continue;
          }
          const name = typeof ev.name === "string" && /^[a-z_]{1,40}$/.test(ev.name) ? ev.name : "?";
          const row = chats.append(id, { role: "tool", text: `${name}: running`, status: "running", tool: name, argNames: argNames(ev.args) });
          let result;
          if (this.presence && !this.presence.alive(id, this.graceMs)) result = { ok: false, error: "session_ended" };
          else if (!bridge || !names.has(ev.name) || !guard.allows(name)) result = { ok: false, error: "unknown_tool" };
          else if (unknownCalls.has(`${name}|${stable(ev.args ?? {})}`)) result = { ok: false, error: "replay_blocked", outcomeUnknown: true };
          else if (++calls > MAX_TOOL_CALLS) result = { ok: false, error: "too_many_tool_calls" };
          else result = await this.#callTool(actor, id, turn, bridge, name, ev.args ?? {}, row.ok ? row.value.id : null);
          if (result.outcomeUnknown && result.error !== "replay_blocked") unknownCalls.add(`${name}|${stable(ev.args ?? {})}`);
          const status = result.ok ? "ok" : result.outcomeUnknown ? "unconfirmed" : "error";
          if (row.ok) chats.patch(id, row.value.id, { status, set: { text: `${name}: ${result.ok ? "ok" : result.outcomeUnknown ? `outcome unknown (${String(result.error).slice(0, 60)})` : String(result.error ?? "failed").slice(0, 60)}`, detail: safeDetail(result) } });
          if (row.ok) guard.remember(row.value.id); // name and outcome only; a grant that has ended accepts nothing
          // Checked again before the result is handed back, and cut to the allowlist. A stopped reply hands nothing back.
          if (turn.abort.signal.aborted) throw new Error("aborted");
          if (guard.alive() !== true) stop("consent_ended");
          let safe = guard.minimize(name, result);
          if (hasSecret(JSON.stringify(safe))) safe = { ok: false, error: "blocked_content" };
          results.set(callId, { tool: name, result: safe });
          next = safe;
        } else if (ev.type === "done") return finish("complete");
        else if (ev.type === "error") { this.log("chat_provider_error", { user: actor.userId, org: actor.orgId, code: /^[a-z_]{1,40}$/.test(ev.code) ? ev.code : "unknown" }); return finish("error"); }
      }
    } catch {
      // Whatever the provider threw is not shown: it could contain keys or internals.
      finish(turn.cause === "session_lost" || turn.cause === "consent_ended" ? "cancelled" : turn.cause ?? "error");
      if (!turn.cause) this.log("chat_turn_failed", { user: actor.userId, org: actor.orgId });
    }
  }
}
