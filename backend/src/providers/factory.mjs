// A fail-closed constructor for the Anthropic provider. It is NOT wired into the server, the app or anything else in src/: nothing
// imports this file. It exists so that "the provider is active" can only ever mean "a key was loaded, the configuration is valid and the
// budget is sound", and so that every other outcome is a quiet `provider: null` with a short reason code.
//
// The key loader is injected on purpose (no default): this module never decides where a key lives and never reads one by itself.
import { createBudget, isBudget } from "./budget.mjs";
import { createAnthropicProvider } from "./anthropic.mjs";

const CODE = /^[a-z_]{1,40}$/;
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const reasonOf = (e, fallback) => (typeof e?.code === "string" && CODE.test(e.code) ? e.code : fallback);

/**
 * @param {{ loadKey: () => Promise<string>|string, config: object }} args
 *   config: the provider options WITHOUT apiKey; `budget` may be a createBudget() instance or the plain options for one
 *   (so a bad or missing state file also stops activation here).
 * @returns {Promise<{ ok: true, provider: object, reason: null } | { ok: false, provider: null, reason: string }>} never throws
 */
export async function tryCreateAnthropicProvider({ loadKey, config } = {}) {
  const no = (reason) => ({ ok: false, provider: null, reason });
  try {
    if (typeof loadKey !== "function") return no("no_key_loader");
    if (!plain(config)) return no("invalid_config");
    if (Object.hasOwn(config, "apiKey")) return no("key_in_config");
    let apiKey;
    try { apiKey = await loadKey(); } catch (e) { return no(reasonOf(e, "key_unavailable")); }
    if (typeof apiKey !== "string") return no("key_unavailable");
    const { budget: budgetSpec, ...rest } = config;
    const cfg = { ...rest, apiKey };
    if (Object.hasOwn(config, "budget")) cfg.budget = isBudget(budgetSpec) ? budgetSpec : createBudget(budgetSpec);
    return { ok: true, provider: createAnthropicProvider(cfg), reason: null };
  } catch (e) { return no(reasonOf(e, "invalid_config")); }
}
