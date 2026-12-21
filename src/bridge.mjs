// The in-process tool bridge: lets a conversation's provider ask Nexus to run tools for the signed-in user. It does NOT
// reimplement any tool and does not weaken any check: every call builds the real tool set (tools.mjs) for a freshly re-admitted
// actor and runs the very same gated handler the MCP endpoint runs (scope, role, organization, ownership, input schema).
// Arguments are never trusted: they pass the tool's own strict schema first, identity comes only from the verified actor.
// Navigation goes to the conversation's explicitly bound tab and to no other. Nothing here runs code, a shell or an address.
import { z } from "zod";
import { NEEDS } from "./authz.mjs";
import { SCOPE_READ, SCOPE_WRITE } from "./config.mjs";
import { buildServer } from "./tools.mjs";

// What a conversation may use. `whoami` (identity) and nothing outside this list is ever offered or run.
const READ_TOOLS = ["destination_list", "nexus_status", "list_dashboards", "get_dashboard", "workspace_list", "workspace_get", "schema_get", "source_list", "source_describe", "source_query"];
// Navigation only. create_dashboard, update_dashboard, workspace_create and workspace_update are deliberately NOT here: they change
// stored documents, and a conversation has no server-enforced per-action approval yet. They stay MCP-only (OAuth write scope).
const WRITE_TOOLS = ["destination_open", "workspace_home", "navigate_back"];
export const CHAT_TOOLS = Object.freeze([...READ_TOOLS, ...WRITE_TOOLS]);
// Outcomes that leave it unknown whether a write happened. They are reported as such and never retried by Nexus.
const UNKNOWN_OUTCOME = new Set(["unconfirmed", "session_disconnected", "tab_deadline"]);

/** What a chat may do for this person: the session's authority is the person's own, so write needs only the editor role. */
export const chatActor = (actor, fresh = actor) => ({ ...fresh, viaSession: false, scopes: fresh.role === "editor" ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ] });

export function createToolBridge({ actor, store, hub, tabId: boundTab = null, recheck = async () => actor, callTimeoutMs = 30000 }) {
  // The bound tab is read at the moment of use: a conversation can be re-bound or unbound while a turn runs.
  const build = (who, signal) => { const collect = new Map(); buildServer(who, store, hub, { collect, signal, tabId: typeof boundTab === "function" ? boundTab() : boundTab }); return collect; };
  const allowedNames = (who) => CHAT_TOOLS.filter((n) => who.scopes.includes(NEEDS[n]) && (NEEDS[n] !== SCOPE_WRITE || who.role === "editor"));

  return {
    /** The tools this person may use right now, for the provider. */
    list() {
      const who = chatActor(actor);
      const tools = build(who);
      return allowedNames(who).map((name) => { const t = tools.get(name); let inputSchema = {}; try { inputSchema = z.toJSONSchema(t.schema); } catch { /* the provider gets no schema */ } return { name, description: t.description, inputSchema }; });
    },
    /** Never rejects. Resolves { ok: true, value } or { ok: false, error, message?, outcomeUnknown? }. */
    async call(name, args, { signal } = {}) {
      if (typeof name !== "string" || !CHAT_TOOLS.includes(name)) return { ok: false, error: "unknown_tool" };
      // Authorization is re-checked at the moment of the call: the session may have ended or the role changed during the turn.
      let fresh = null;
      try { fresh = await recheck(); } catch { fresh = null; }
      if (!fresh) return { ok: false, error: "not_authorized" };
      const who = chatActor(actor, fresh);
      if (!allowedNames(who).includes(name)) return { ok: false, error: "forbidden" };
      // The turn may have been stopped while authorization was being re-checked: then nothing runs.
      if (signal?.aborted) return { ok: false, error: "cancelled" };
      // One controller for this call: the turn's cancel and the call's own timeout both withdraw a command that was not sent yet.
      const ctl = new AbortController();
      const entry = build(who, ctl.signal).get(name);
      const parsed = entry.schema.safeParse(args ?? {});
      if (!parsed.success) return { ok: false, error: "invalid_arguments", message: String(parsed.error.issues[0]?.message ?? "invalid").slice(0, 200) };
      const write = WRITE_TOOLS.includes(name);
      let timer, onAbort;
      const stop = new Promise((resolve) => {
        // Aborting first withdraws a command that was not sent yet (the tool then answers "cancelled": nothing happened). If it was
        // already sent it cannot be recalled, so after a moment the answer is "outcome unknown".
        timer = setTimeout(() => { ctl.abort(); setTimeout(() => resolve({ ok: false, error: "tool_timeout", outcomeUnknown: write }), 0); }, callTimeoutMs);
        onAbort = () => { ctl.abort(); setTimeout(() => resolve({ ok: false, error: "cancelled", outcomeUnknown: write }), 0); };
        if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
      });
      try {
        const done = entry.handler(parsed.data).then((r) => {
          let body; try { body = JSON.parse(r.content?.[0]?.text ?? "null"); } catch { body = null; }
          if (r.isError) { const error = String(body?.error ?? "failed"); return { ok: false, error, ...(body?.message ? { message: String(body.message).slice(0, 300) } : {}), ...(write && UNKNOWN_OUTCOME.has(error) ? { outcomeUnknown: true } : {}) }; }
          return { ok: true, value: body };
        }, () => ({ ok: false, error: "tool_failed", outcomeUnknown: write }));
        return await Promise.race([done, stop]);
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); }
    },
  };
}
