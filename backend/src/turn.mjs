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
//
// MEMBERSHIP. Provider output and tool results are held until a membership lookup STARTED after they arrived confirms the same
// membership instance, and are then written under the store lock (store.authorized), which re-reads disconnect, role and ownership.
// The lookup itself is never made while a lock is held. A removed member's reply stops and unreleased output is discarded; so is
// everything when the lookup fails or times out, and that reply never resumes.
import { CHAT_LIMITS } from "./conversations.mjs";
import { MEMBERSHIP_TIMEOUT_MS, within } from "./commit.mjs";
import { createHash, randomUUID } from "node:crypto";
import { hasSecret } from "./content.mjs";
import { providerLabel } from "./provider.mjs";

const MAX_TOOL_CALLS = 8;
export const MEMBERSHIP_FRESH_MS = 5000; // the provider's gate refuses a confirmation older than this
export const MEMBERSHIP_WATCH_MS = 2000; // how old a confirmation may grow before a quiet reply asks again
export const RELEASE_BATCH_MS = 1000;    // after the first text, further text is checked and released at most this often
const lostMembership = (cause) => cause === "membership_ended" || cause === "membership_unconfirmed";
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
  /**
   * `membership(actor)` asks for the person's CURRENT membership (its ID, or false/null); `store` is the Store whose lock guards
   * every write. Without both, no reply is ever started.
   * @param {{ chats: import("./conversations.mjs").ConversationStore, provider: any, toolsFor?: (actor: any, conversationId: string) => any, store?: any, membership?: (actor: any) => Promise<any>, timeoutMs?: number, lookupTimeoutMs?: number, freshMs?: number, watchMs?: number, batchMs?: number, presence?: any, graceMs?: number, log?: Function }} o
   */
  constructor({ chats, provider, toolsFor = null, store = null, membership = null, timeoutMs = 120000, lookupTimeoutMs = MEMBERSHIP_TIMEOUT_MS, freshMs = MEMBERSHIP_FRESH_MS, watchMs = MEMBERSHIP_WATCH_MS, batchMs = RELEASE_BATCH_MS, presence = null, graceMs = 30000, log = () => {} }) {
    Object.assign(this, { chats, provider, toolsFor, store, membership, timeoutMs, lookupTimeoutMs, freshMs, watchMs, batchMs, presence, graceMs, log });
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
    if (!this.store || !this.membership || !guard.membershipId) return { ok: false, code: "membership_unverifiable", message: "Your membership cannot be confirmed, so nothing was sent." };
    if (this.active.has(conversation.id)) return { ok: false, code: "busy" };
    if ((this.chats.get(conversation.id)?.messages.length ?? 0) >= CHAT_LIMITS.messages - 1) return { ok: false, code: "limit", message: "This conversation is full. Start a new one." };
    const abort = new AbortController();
    // The assistant's message is created when its first text arrives (so tool rows come first), or at the end if none did.
    const turn = { abort, cause: null, messageId: null, guard, approval: null, confirmedAt: 0, checking: false, pending: "", releasedAt: 0, openRow: null, done: false };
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
      // A quiet reply (a silent provider, a long tool, a waiting approval) is asked about too.
      if (!turn.checking && !abort.signal.aborted && Date.now() - turn.confirmedAt >= this.watchMs) {
        turn.checking = true;
        this.#lookup(actor, turn).then((verdict) => { if (verdict !== "ok" && !turn.done) this.#lose(conversation.id, turn, verdict); }).finally(() => { turn.checking = false; }).catch(() => {});
      }
    }, Math.max(20, Math.min(250, this.graceMs / 4, this.watchMs)));
    this.#run(actor, conversation.id, turn).catch(() => this.log("chat_turn_failed", { user: actor.userId, org: actor.orgId })).finally(() => { turn.done = true; clearTimeout(timer); clearInterval(watch); this.presence?.prune(conversation.id); this.active.delete(conversation.id); this.chats.emit(conversation.id, { type: "turn", active: false }); });
    return { ok: true };
  }
  cancel(id) {
    const turn = this.active.get(id);
    if (!turn) return false;
    turn.cause ??= "cancelled";
    turn.abort.abort();
    return true;
  }

  /** One authoritative lookup, never under a lock. "ok" only for the very membership the grant was made under. */
  async #lookup(actor, turn) {
    const started = Date.now();
    let answer;
    try { answer = await within(Promise.resolve(this.membership(actor)), this.lookupTimeoutMs); } catch { return "unavailable"; }
    if (answer === turn.guard.membershipId) { turn.confirmedAt = Math.max(turn.confirmedAt, started); return "ok"; }
    return answer === false || answer === null || typeof answer === "string" ? "removed" : "unavailable";
  }

  /** Stops a reply whose membership is gone or cannot be confirmed. Unreleased output is dropped. */
  #lose(id, turn, verdict) {
    turn.pending = "";
    turn.confirmedAt = 0;
    const cause = verdict === "removed" ? "membership_ended" : "membership_unconfirmed";
    if (turn.cause !== "membership_ended") turn.cause = cause;
    turn.abort.abort();
    if (verdict === "removed") { turn.guard.end?.(); this.chats.emit(id, { type: "closed", reason: "not_authorized" }); }
    this.log(`chat_${cause}`, {});
  }

  /**
   * Writes to the conversation under the store lock, after re-reading who owns it and (for provider content) whether consent,
   * connection and role still hold, and requiring a membership confirmation that is still fresh. Null means nothing was written.
   */
  async #write(actor, id, turn, apply, { content = true } = {}) {
    try {
      const r = await this.store.authorized(async () => {
        const c = this.chats.get(id);
        if (!c || c.ownerId !== actor.userId || c.orgId !== actor.orgId) return null;
        if (lostMembership(turn.cause) || !(Date.now() - turn.confirmedAt <= this.freshMs)) return null;
        if (content && (turn.cause === "consent_ended" || turn.guard.alive() !== true)) return null;
        return actor;
      }, () => ({ ok: true, value: apply() }));
      return r.ok ? r : null;
    } catch (e) {
      this.log("chat_write_not_applied", { user: actor.userId, error: e?.code ?? e?.name });
      return null;
    }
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
  async #callTool(actor, id, turn, bridge, name, args, rowId, confirm) {
    const { guard } = turn;
    if (guard.needsApproval(name)) {
      const target = guard.nameOf(args.destinationId);
      if (target === null) return { ok: false, error: "not_found" };
      const approvalId = randomUUID();
      const answer = this.#approval(turn, approvalId);
      if (rowId) await this.#write(actor, id, turn, () => this.chats.patch(id, rowId, { set: { text: `The assistant asks to open “${target}”.`, detail: JSON.stringify({ approvalId }) } }));
      const approved = await answer;
      if (turn.abort.signal.aborted) return { ok: false, error: "cancelled" }; // nothing was run
      if (!approved) return { ok: false, error: "declined_by_user" };
      await confirm(); // the wait may have been long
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
    // A lookup begun now, so it covers everything that has arrived. Anything but "still the same member" stops the reply.
    const confirm = async () => {
      const verdict = await this.#lookup(actor, turn);
      if (verdict !== "ok") { this.#lose(id, turn, verdict); throw new Error("aborted"); }
      if (turn.guard.alive() !== true) stop("consent_ended");
      if (turn.abort.signal.aborted) throw new Error("aborted");
    };
    // Writes the held text. Call only after confirm().
    const release = async () => {
      if (!turn.pending) return;
      const text = turn.pending;
      if (!await this.#write(actor, id, turn, () => { if (ensure()) chats.patch(id, turn.messageId, { appendText: text }); })) stop(guard.alive() === true ? "error" : "consent_ended");
      turn.pending = turn.pending.slice(text.length);
      turn.releasedAt = Date.now();
    };
    // When nothing may be written: only the status of rows that already exist changes. Nothing new is saved.
    const closeRows = (status) => {
      turn.pending = "";
      try {
        if (turn.openRow) chats.patch(id, turn.openRow.id, { status: "unconfirmed", set: { text: `${turn.openRow.name}: outcome unknown (reply stopped)`, detail: "{}" } });
        if (turn.messageId) chats.patch(id, turn.messageId, { status });
      } catch { this.log("chat_write_not_applied", { user: actor.userId }); }
    };
    const finish = async (status) => {
      // Asked again for a stopped reply too: what arrived before Stop is kept only for a person who is still a member.
      if (!lostMembership(turn.cause)) { const verdict = await this.#lookup(actor, turn); if (verdict !== "ok") this.#lose(id, turn, verdict); }
      if (lostMembership(turn.cause)) return closeRows("cancelled");
      const wrote = await this.#write(actor, id, turn, () => {
        const mayKeep = turn.cause !== "consent_ended" && guard.alive() === true;
        const final = status === "complete" && !mayKeep ? "cancelled" : status;
        if (turn.openRow) chats.patch(id, turn.openRow.id, { status: "unconfirmed", set: { text: `${turn.openRow.name}: outcome unknown (reply stopped)`, detail: "{}" } });
        if (ensure()) {
          if (mayKeep && turn.pending) chats.patch(id, turn.messageId, { appendText: turn.pending });
          chats.patch(id, turn.messageId, { status: final });
        }
        // Only a complete, screened reply produced under this grant can ever be sent again.
        if (final === "complete" && !hasSecret(chats.get(id)?.messages.find((m) => m.id === turn.messageId)?.text ?? "")) guard.remember(turn.messageId);
        if (turn.cause === "session_lost") chats.append(id, { role: "system", text: "Nexus stopped this reply because your session ended. Nothing further was run.", status: "notice" });
        if (turn.cause === "consent_ended") chats.append(id, { role: "system", text: "Nexus stopped this reply because sharing was turned off. What had already been sent cannot be taken back.", status: "notice" });
      }, { content: false });
      if (!wrote) closeRows(status === "complete" ? "error" : status);
      turn.pending = "";
    };
    let it = null;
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
      await confirm(); // before the first request
      // Screened here, and by the provider again immediately before each request it makes.
      if (guard.gate(JSON.stringify({ messages: history, tools: available })) !== true) return await finish(guard.alive() === true ? "error" : (turn.cause ??= "consent_ended", "cancelled"));
      // The gate is synchronous, so it cannot ask: it refuses unless a confirmation is recent enough.
      const gate = (payload) => !turn.abort.signal.aborted && Date.now() - turn.confirmedAt <= this.freshMs && guard.gate(payload) === true;
      it = provider.send({ messages: history, tools: available, signal: turn.abort.signal, subject, gate });
      const aborted = new Promise((_, rej) => turn.abort.signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true }));
      aborted.catch(() => {});
      let calls = 0, next = undefined, coming = null;
      for (;;) {
        if (!coming) { coming = Promise.resolve(it.next(next)); coming.catch(() => {}); next = undefined; }
        let timer;
        const due = turn.pending ? new Promise((res) => { timer = setTimeout(res, Math.max(0, turn.releasedAt + this.batchMs - Date.now()), null); }) : null;
        let step;
        try { step = await Promise.race(due ? [coming, aborted, due] : [coming, aborted]); } finally { clearTimeout(timer); }
        if (turn.abort.signal.aborted) throw new Error("aborted");
        if (step === null) { await confirm(); await release(); continue; } // held text is due and nothing new has come
        coming = null;
        if (guard.alive() !== true) stop("consent_ended");
        const ev = step.done ? { type: "done" } : step.value ?? {};
        if (ev.type === "text_delta" && typeof ev.text === "string") {
          turn.pending += ev.text;
          if (Date.now() >= turn.releasedAt + this.batchMs) { await confirm(); await release(); }
          continue;
        }
        if (ev.type !== "tool_call" && ev.type !== "done" && ev.type !== "error") continue;
        await confirm(); // every boundary: before a tool, before the end
        await release();
        if (ev.type === "tool_call") {
          const callId = typeof ev.id === "string" ? ev.id.slice(0, 80) : `auto_${calls}`;
          if (results.has(callId)) {
            // A cached result is authorized again, exactly like a new one.
            const cached = results.get(callId);
            next = guard.allows(cached.tool) ? { ...cached.result, duplicate: true } : { ok: false, error: "not_authorized", duplicate: true };
            continue;
          }
          const name = typeof ev.name === "string" && /^[a-z_]{1,40}$/.test(ev.name) ? ev.name : "?";
          const written = await this.#write(actor, id, turn, () => chats.append(id, { role: "tool", text: `${name}: running`, status: "running", tool: name, argNames: argNames(ev.args) }));
          if (!written) stop(guard.alive() === true ? "error" : "consent_ended"); // unrecorded tools are not run
          const row = written.value;
          if (row.ok) turn.openRow = { id: row.value.id, name };
          let result;
          if (this.presence && !this.presence.alive(id, this.graceMs)) result = { ok: false, error: "session_ended" };
          else if (!bridge || !names.has(ev.name) || !guard.allows(name)) result = { ok: false, error: "unknown_tool" };
          else if (unknownCalls.has(`${name}|${stable(ev.args ?? {})}`)) result = { ok: false, error: "replay_blocked", outcomeUnknown: true };
          else if (++calls > MAX_TOOL_CALLS) result = { ok: false, error: "too_many_tool_calls" };
          else {
            if (turn.abort.signal.aborted) throw new Error("aborted");
            result = await this.#callTool(actor, id, turn, bridge, name, ev.args ?? {}, row.ok ? row.value.id : null, confirm);
          }
          if (result.outcomeUnknown && result.error !== "replay_blocked") unknownCalls.add(`${name}|${stable(ev.args ?? {})}`);
          const status = result.ok ? "ok" : result.outcomeUnknown ? "unconfirmed" : "error";
          // After the tool: nothing about its result is saved or handed back before membership is confirmed again.
          const verdict = await this.#lookup(actor, turn);
          if (verdict !== "ok") { this.#lose(id, turn, verdict); throw new Error("aborted"); }
          if (row.ok && await this.#write(actor, id, turn, () => {
            // What the result held is described only while consent still holds; the bare outcome is always recorded.
            chats.patch(id, row.value.id, { status, set: { text: `${name}: ${result.ok ? "ok" : result.outcomeUnknown ? `outcome unknown (${String(result.error).slice(0, 60)})` : String(result.error ?? "failed").slice(0, 60)}`, detail: guard.alive() === true ? safeDetail(result) : "{}" } });
            guard.remember(row.value.id); // name and outcome only; a grant that has ended accepts nothing
          }, { content: false })) turn.openRow = null;
          // Checked again before the result is handed back, and cut to the allowlist. A stopped reply hands nothing back.
          if (turn.abort.signal.aborted) throw new Error("aborted");
          if (guard.alive() !== true) stop("consent_ended");
          let safe = guard.minimize(name, result);
          if (hasSecret(JSON.stringify(safe))) safe = { ok: false, error: "blocked_content" };
          results.set(callId, { tool: name, result: safe });
          next = safe;
        } else if (ev.type === "done") return await finish("complete");
        else { this.log("chat_provider_error", { user: actor.userId, org: actor.orgId, code: /^[a-z_]{1,40}$/.test(ev.code) ? ev.code : "unknown" }); return await finish("error"); }
      }
    } catch {
      // Whatever the provider threw is not shown: it could contain keys or internals.
      const failed = !turn.cause;
      await finish(turn.cause === "session_lost" || turn.cause === "consent_ended" || lostMembership(turn.cause) ? "cancelled" : turn.cause ?? "error");
      if (failed) this.log("chat_turn_failed", { user: actor.userId, org: actor.orgId });
    } finally {
      // Lets the provider close its request and record its usage; it is never asked for more.
      try { it?.return?.()?.catch?.(() => {}); } catch { /* already closed */ }
    }
  }
}
