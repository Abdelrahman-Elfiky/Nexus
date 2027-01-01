// DEVELOPMENT ONLY. A scripted stand-in for the AI provider, so the in-app chat loop can be tried with NO Anthropic, NO network and NO model.
// It is NOT Claude and never claims to be: `test: true` makes Nexus label every reply "TEST PROVIDER — NOT CLAUDE". It understands a few
// plain keywords and calls the REAL tools through Nexus's authorized bridge (`yield { type: "tool_call" }`); the tool results are real.
// Only `dev-mobile-server.mjs` imports this file (test-enforced). It never sees a user id, token or store.

const wait = (ms, signal) => new Promise((resolve) => { const t = setTimeout(resolve, ms); signal?.addEventListener("abort", () => { clearTimeout(t); resolve(undefined); }, { once: true }); });
const say = (text) => ({ type: "text_delta", text });

export const HELP = [
  "I am a scripted TEST provider, not Claude. I understand only these words:",
  "• \"list my destinations\" runs destination_list.",
  "• \"status\" runs nexus_status.",
  "• \"open <destination name>\" asks you to approve opening it (a real approval card). There is no browser tab on a phone, so after you approve the tool reports that nothing could be opened.",
  "• \"slow\" streams a long reply, to try Stop.",
  "• \"fail\" ends with a provider error, to see the error state.",
].join("\n");

export const devTestProvider = Object.freeze({
  name: "Scripted test provider",
  test: true,
  async *send({ messages, tools, signal }) {
    const text = String([...messages].reverse().find((m) => m.role === "user")?.text ?? "").toLowerCase();
    const has = (name) => tools.some((t) => t.name === name);
    const list = async function* () {
      if (!has("destination_list")) return { ok: false, error: "unknown_tool" };
      return yield { type: "tool_call", id: "dl", name: "destination_list", args: {} };
    };

    if (/\bfail\b|\berror\b/.test(text)) { yield say("Starting, then failing on purpose… "); yield { type: "error", code: "scripted_failure" }; return; }

    if (/\bslow\b/.test(text)) {
      for (let i = 1; i <= 40 && !signal?.aborted; i++) { yield say(`Part ${i} of 40. `); await wait(500, signal); }
      yield { type: "done" };
      return;
    }

    if (/\bopen\b/.test(text)) {
      const r = yield* list();
      const items = r.ok && Array.isArray(r.value) ? r.value : [];
      const target = items.find((d) => typeof d.name === "string" && text.includes(d.name.toLowerCase()));
      if (!target) { yield say(items.length ? `I could not tell which destination you mean. I know: ${items.map((d) => d.name).join(", ")}.` : "I could not read your destinations."); yield { type: "done" }; return; }
      if (!has("destination_open")) { yield say("Opening is not available to you."); yield { type: "done" }; return; }
      const o = yield { type: "tool_call", id: "do", name: "destination_open", args: { destinationId: target.id } };
      if (o.ok) yield say(`Opened “${target.name}”.`);
      else if (o.error === "declined_by_user") yield say(`You declined, so I did not open “${target.name}”.`);
      else if (o.error === "no_bound_tab" || o.error === "bound_tab_unavailable") yield say(`You approved, but nothing was opened: no Nexus browser tab is linked to this conversation (${o.error}). A phone has none, so this is the expected result.`);
      else yield say(`I could not open “${target.name}” (${o.error ?? "failed"}).`);
      yield { type: "done" };
      return;
    }

    if (/destination|\blist\b|\bboards?\b|\bsites?\b/.test(text)) {
      const r = yield* list();
      if (!r.ok) yield say(`I could not read your destinations (${r.error}).`);
      else {
        const names = (Array.isArray(r.value) ? r.value : []).map((d) => d.name).filter((n) => typeof n === "string");
        yield say(names.length ? `You have ${names.length} destination${names.length === 1 ? "" : "s"}: ${names.join(", ")}.` : "You have no destinations.");
      }
      yield { type: "done" };
      return;
    }

    if (/\bstatus\b|connected|\bclaude\b/.test(text)) {
      if (!has("nexus_status")) { yield say("The status tool is not available to you."); yield { type: "done" }; return; }
      const r = yield { type: "tool_call", id: "ns", name: "nexus_status", args: {} };
      if (!r.ok) yield say(`I could not read the status (${r.error}).`);
      else yield say(`Nexus status: connected = ${r.value?.connected === true ? "yes" : "no"}${typeof r.value?.code === "string" ? `, code = ${r.value.code}` : ""}.`);
      yield { type: "done" };
      return;
    }

    yield say(HELP);
    yield { type: "done" };
  },
});
