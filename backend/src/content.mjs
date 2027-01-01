// PURE content controls for anything bound for an external AI recipient: secret detection and result allowlists. No I/O; its only import is
// the tool registry (pure declarations).
import { TOOL_REGISTRY } from "./tool-registry.mjs";

// Common credential shapes. Deliberately specific: a generic "high entropy" rule would block ids and signatures. This CANNOT find
// every secret, and it does not find personal information at all.
const SECRETS = [
  /sk-ant-[A-Za-z0-9_-]{8,}/, /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/, /\b[srp]k_(?:live|test)_[A-Za-z0-9]{8,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{30,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bbearer\s+[A-Za-z0-9._~+/-]{16,}=*/i, /\b(?:set-)?cookie\s*:\s*[^=\s;]+=[^;\s]{8,}/i, /01000000d08c9ddf0115d1118c7a00c04fc297eb/i, /AQAAANCMnd8BFdERjHoAwE/,
  /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"',}{]{6,}/i,
];

/** True if the text (or its JSON-unescaped form) looks like it holds a credential. The match is never returned. */
export function hasSecret(text) {
  if (typeof text !== "string") return true; // anything that cannot be scanned is treated as unsafe
  const plain = text.replace(/\\(["\\/])/g, "$1").replace(/\\[nrt]/g, " ");
  return SECRETS.some((re) => re.test(text) || re.test(plain));
}

const CODE = /^[a-z_]{1,40}$/;
const word = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : undefined);
const bool = (v) => (typeof v === "boolean" ? v : undefined);
const tidy = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// Allowlisted fields only, and the allowlist is the registry's `result` declaration for the tool (tool-registry.mjs): a field added to a
// tool result later is dropped, not passed, and a tool without a declaration has no value that can pass.
const json = (v, max) => (v !== null && typeof v === "object" && JSON.stringify(v).length <= max ? v : undefined); // too large: dropped, never cut
const fieldOf = (type, v) => (type === "word" ? word(v) : type === "bool" ? bool(v) : type.startsWith("json:") ? json(v, Number(type.slice(5))) : typeof v === "string" ? v.slice(0, Number(type.slice(5))) : undefined);
const pick = (fields, v) => tidy(Object.fromEntries(Object.entries(fields).map(([k, type]) => [k, fieldOf(type, v?.[k])])));
const filterWith = (spec) => (v) => spec.kind === "object" ? pick(spec.fields, v)
  : Array.isArray(v) ? v.slice(0, spec.max).map((d) => pick(spec.fields, d)).filter((d) => spec.required.every((k) => d[k] !== undefined)) : [];
const VALUES = Object.freeze(Object.fromEntries(TOOL_REGISTRY.filter((e) => e.result).map((e) => [e.name, filterWith(e.result)])));

// The ONE exception to "code only": a refused dashboard DEFINITION (propose_dashboard, invalid_dashboard). The explanation is built by the validator from names in
// the definition the recipient itself sent; it is checked again here so that nothing else can ever pass: a strict path shape, a short printable message with no
// secret, no file-system path and no URL, or nothing at all (the bare code).
const DETAIL_PATH = /^\$(?:\.[A-Za-z0-9_]{1,40}|\[\d{1,3}\]){0,12}$/;
const UNSAFE_TEXT = /[^\x20-\x7e]|[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|etc|var|tmp|root|mnt|opt|usr)\b|\bdata[\\/]|https?:\/\/|\.(?:json|mjs|env|pem|key)\b/i;
function safeDetail(tool, error, detail) {
  if (tool !== "propose_dashboard" || error !== "invalid_dashboard") return {};
  const { path, message } = detail ?? {};
  if (typeof path !== "string" || !DETAIL_PATH.test(path) || typeof message !== "string" || message.length === 0 || message.length > 500) return {};
  if (UNSAFE_TEXT.test(message) || hasSecret(message)) return {};
  return { path, message };
}

/** A tool result as the recipient may see it: allowlisted values, or a short fixed error code with no free text (except safeDetail above). */
export function minimizeResult(tool, result) {
  const flags = { ...(result?.outcomeUnknown === true ? { outcomeUnknown: true } : {}), ...(result?.duplicate === true ? { duplicate: true } : {}) };
  if (result?.ok === true && Object.hasOwn(VALUES, tool)) return { ok: true, value: VALUES[tool](result.value), ...flags };
  const error = result?.ok !== true && typeof result?.error === "string" && CODE.test(result.error) ? result.error : "failed";
  return { ok: false, error, ...safeDetail(tool, error, result?.detail), ...flags };
}
