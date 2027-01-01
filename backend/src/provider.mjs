// The boundary between Nexus and whatever produces Claude's answers. NOTHING here talks to Claude: no provider is
// configured, and Nexus never pretends one is. A real provider is a separate, approved piece of work (see the Phase 4 plan).
//
// ADAPTER CONTRACT. A provider is an object:
//   name:   short label shown to the user (for example "Claude (Console API)"). Never "Claude" unless it really is.
//   send({ messages, tools, signal, subject, gate }): an async generator, called once per reply.
//     gate      REQUIRED. Call gate(payload) with the exact serialized body immediately before EVERY network request (every round
//               and continuation), with no await in between. Send only if it returns exactly true. No gate means no request. It also refuses when the
//               person's membership was not confirmed recently enough.
//     messages  the conversation so far as { role: "user" | "assistant", text } (only messages that were really processed;
//               messages saved while no provider was configured are not included), plus one short entry per earlier tool call:
//               { role: "tool", tool, status: "ok" | "error" | "unconfirmed" | "cancelled", outcomeUnknown, text }. These carry the tool's
//               name and outcome only: never its arguments or data. outcomeUnknown: true means do not assume the action happened or
//               did not, and do not repeat it; tell the user.
//   test: true   marks a test-only provider. Its replies are labelled "TEST PROVIDER — NOT CLAUDE" everywhere, whatever its name.
//     tools     what THIS user may use right now: { name, description, inputSchema (JSON Schema) }. Read tools for everyone; write tools
//               (navigation, dashboards, workspaces) only for an editor. The list is the whole menu: anything else is refused.
//     subject   an opaque hash of the signed-in person (never their id): for per-person budgets and request tagging only.
//     signal    an AbortSignal. Stop promptly when it aborts (the user pressed Stop, the turn timed out, or the conversation was deleted).
//   It yields events, and receives the result of a tool call as the value of that `yield`:
//     { type: "text_delta", text }                    the next part of the reply, in order; Nexus stores exactly this
//     { type: "tool_call", id, name, args }           ask Nexus to run a tool. `id` must be unique within the reply: a repeated id returns the
//                                                     first result with duplicate: true and runs nothing again.
//        result:  { ok: true, value }
//              or { ok: false, error, message? }        error is a short code: unknown_tool, forbidden, not_authorized, invalid_arguments,
//                                                       not_found, no_bound_tab, bound_tab_unavailable, too_many_tool_calls, ...
//              and, for an action that may have happened without being confirmed (timeout, cancel after sending, tab silent,
//              restart): outcomeUnknown: true. The provider must NOT retry such an action on its own: it should tell the user it is
//              not known whether it happened and let them check (Nexus never re-runs it either).
//     { type: "done" }                                the reply is complete
//     { type: "error", code }                         the provider failed (a short code only; never keys, headers or raw errors)
//   Throwing is allowed and is shown to the user only as "failed": the message of a thrown error is never stored or displayed.
//
// What Nexus guarantees to the provider: tool calls run as the signed-in person (never as an identity the provider names), are
// re-authorized at every call, and navigation reaches only the browser tab the conversation is bound to. At most 8 tool calls per
// reply; every reply ends as complete, cancelled, timed_out, error or interrupted.
// What the provider must not expect: to read a website's content (Nexus cannot look inside a frame), to open an address (only
// destination ids exist), to run code, or to see another person's data.
// The tools bridge (bridge.mjs) is created by Nexus per reply; a provider never gets a handle on the store, the hub or a token.

export const NOT_CONFIGURED = {
  configured: false,
  code: "ai_not_configured",
  message: "The AI connection is not configured. Messages you write are saved but not processed, and nothing was sent to Claude.",
};

/** What the UI is told. Returns the not-configured notice unless a real provider was passed to createApp. */
/** How a provider's replies are labelled. A test-only provider (`test: true`) is ALWAYS labelled so; nothing else can claim that it is
 *  not a test, and a test provider can never borrow the name "Claude". */
export const TEST_LABEL = "TEST PROVIDER — NOT CLAUDE";
export const providerLabel = (provider) => provider?.test === true ? TEST_LABEL : String(provider?.name ?? "AI provider").replace(/\s+/g, " ").slice(0, 60);
export const providerStatus = (provider) => provider ? { configured: true, name: providerLabel(provider), test: provider.test === true } : NOT_CONFIGURED;
