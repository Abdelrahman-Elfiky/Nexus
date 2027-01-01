// Strict configuration for the Anthropic provider. Anything wrong stops the provider from being built: there is no "best effort".
// Rules: a model must be named; every number is a finite safe integer inside hard bounds; an option present with the value `undefined`
// is refused (it would silently replace a default); unknown options are refused; error messages name the field and the rule, never a value
// (a value could be the API key).
//
// The bounds are Nexus policy, chosen conservatively, not facts about Anthropic's API. Providers pointed at a loopback test
// double get lower minimums so tests can use tiny limits; the official host always gets the strict floor.
import { isBudget, createBudget } from "./budget.mjs";

export const OFFICIAL_BASE_URL = "https://api.anthropic.com";
export class ConfigError extends Error { constructor(field, rule) { super(`${field}: ${rule}`); this.code = "invalid_config"; this.field = field; } }

/** def = documented default used only when the option is ABSENT; min/max = hard bounds; testMin = floor for a loopback test double. */
export const NUMERIC = Object.freeze({
  maxOutputTokens: { def: 4096, min: 16, max: 32000, testMin: 1 },
  maxRounds: { def: 9, min: 1, max: 16, testMin: 1 },
  maxInputChars: { def: 200000, min: 1000, max: 400000, testMin: 10 },
  maxOutputChars: { def: 32000, min: 200, max: 100000, testMin: 1 },
  maxToolInputChars: { def: 20000, min: 100, max: 100000, testMin: 1 },
  maxToolResultChars: { def: 20000, min: 100, max: 100000, testMin: 1 },
  requestTimeoutMs: { def: 90000, min: 1000, max: 600000, testMin: 10 },
  idleTimeoutMs: { def: 30000, min: 1000, max: 120000, testMin: 10 },
  maxSseBuffer: { def: 1 << 20, min: 4096, max: 4 * 1024 * 1024, testMin: 64 },
});
export const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(NUMERIC).map(([k, v]) => [k, v.def])));

const KEY_FORMAT = /^sk-ant-[A-Za-z0-9_-]{10,}$/;
const MODEL_FORMAT = /^[a-z0-9][a-z0-9._-]{2,80}$/;
const WORD = /^[a-z_]{1,24}$/;
const ALLOWED = new Set(["apiKey", "model", "baseUrl", ...Object.keys(NUMERIC), "thinking", "effort", "eagerToolStreaming", "budget", "log", "fetchImpl"]);
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function checkBaseUrl(baseUrl) {
  let u; try { u = new URL(baseUrl); } catch { throw new ConfigError("baseUrl", "is not a URL"); }
  const plainPath = u.pathname === "/" && !u.search && !u.hash && !u.username && !u.password;
  if (u.origin === OFFICIAL_BASE_URL && plainPath) return { url: OFFICIAL_BASE_URL, official: true };
  if (u.protocol === "http:" && u.hostname === "127.0.0.1" && u.port !== "" && plainPath) return { url: u.origin, official: false };
  throw new ConfigError("baseUrl", "must be https://api.anthropic.com (or a 127.0.0.1 address for local tests)");
}

/** Returns the validated, frozen options or throws ConfigError. Never returns a partly valid result. */
export function validateProviderConfig(cfg) {
  if (!isPlain(cfg)) throw new ConfigError("config", "must be a plain object");
  for (const k of Object.keys(cfg)) {
    if (!ALLOWED.has(k)) throw new ConfigError(k, "is not a known option");
    if (cfg[k] === undefined) throw new ConfigError(k, "must not be present with the value undefined");
  }
  if (!Object.hasOwn(cfg, "model")) throw new ConfigError("model", "model must be named explicitly (no default is assumed)");
  if (typeof cfg.model !== "string" || !MODEL_FORMAT.test(cfg.model)) throw new ConfigError("model", "is not a valid model id");
  if (typeof cfg.apiKey !== "string" || !KEY_FORMAT.test(cfg.apiKey)) throw new ConfigError("apiKey", "is not an Anthropic API key");
  const { url, official } = checkBaseUrl(Object.hasOwn(cfg, "baseUrl") ? cfg.baseUrl : OFFICIAL_BASE_URL);

  const nums = {};
  for (const [name, { def, min, max, testMin }] of Object.entries(NUMERIC)) {
    const v = Object.hasOwn(cfg, name) ? cfg[name] : def;
    const floor = official ? min : testMin;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < floor || v > max) throw new ConfigError(name, `must be an integer from ${floor} to ${max}`);
    nums[name] = v;
  }

  let thinking = null;
  if (Object.hasOwn(cfg, "thinking")) {
    const t = cfg.thinking;
    if (!isPlain(t) || Object.keys(t).some((k) => k !== "type" && k !== "display") || typeof t.type !== "string" || !WORD.test(t.type) || (Object.hasOwn(t, "display") && (typeof t.display !== "string" || !WORD.test(t.display))))
      throw new ConfigError("thinking", "must be { type, display? } with short lowercase words");
    thinking = Object.freeze({ ...t });
  }
  let effort = null;
  if (Object.hasOwn(cfg, "effort")) { if (typeof cfg.effort !== "string" || !WORD.test(cfg.effort)) throw new ConfigError("effort", "must be a short lowercase word"); effort = cfg.effort; }
  let eagerToolStreaming = false;
  if (Object.hasOwn(cfg, "eagerToolStreaming")) { if (typeof cfg.eagerToolStreaming !== "boolean") throw new ConfigError("eagerToolStreaming", "must be a boolean"); eagerToolStreaming = cfg.eagerToolStreaming; }
  if (Object.hasOwn(cfg, "log") && typeof cfg.log !== "function") throw new ConfigError("log", "must be a function");
  if (Object.hasOwn(cfg, "fetchImpl") && typeof cfg.fetchImpl !== "function") throw new ConfigError("fetchImpl", "must be a function");
  const fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new ConfigError("fetchImpl", "no fetch is available");

  // The official host never gets an implicit budget: it must be supplied on purpose. A loopback test double may use the in-memory default.
  let budget;
  if (Object.hasOwn(cfg, "budget")) { if (!isBudget(cfg.budget)) throw new ConfigError("budget", "must be a budget made by createBudget"); budget = cfg.budget; }
  else if (official) throw new ConfigError("budget", "an explicit budget is required for the official host");
  else budget = createBudget();
  if (budget.broken) throw new ConfigError("budget", "budget has failed closed");

  return Object.freeze({ apiKey: cfg.apiKey, model: cfg.model, base: url, official, ...nums, thinking, effort, eagerToolStreaming, budget, log: cfg.log ?? null, fetchImpl });
}
