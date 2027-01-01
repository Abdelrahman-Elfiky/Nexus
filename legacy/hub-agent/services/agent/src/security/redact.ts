/**
 * Outbound redaction filter (docs/security.md §5). Applied agent-side, before encryption, to every
 * string that leaves the machine (events, RPC results, excerpts) and to every log/audit line.
 * It is a second line of defence: credentials are never put into outbound data in the first place.
 */

export const REDACTED = "[REDACTED]";

interface Rule {
  name: string;
  re: RegExp;
  /** Replacement; `$1` keeps a prefix such as `password=`. */
  replace: string;
}

const RULES: Rule[] = [
  { name: "pem-private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, replace: REDACTED },
  { name: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{8,}/g, replace: REDACTED },
  { name: "openai-key", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g, replace: REDACTED },
  { name: "aws-access-key", re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, replace: REDACTED },
  { name: "gcp-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: REDACTED },
  { name: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g, replace: REDACTED },
  { name: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, replace: REDACTED },
  { name: "stripe-key", re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, replace: REDACTED },
  { name: "jwt", re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: REDACTED },
  { name: "bearer", re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, replace: `$1${REDACTED}` },
  { name: "url-credentials", re: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, replace: `$1${REDACTED}@` },
  {
    name: "assignment",
    // password=..., "api_key": "...", SECRET: ..., client-secret=...
    re: /(?<![A-Za-z0-9_.-])((?:["']?)[A-Za-z0-9_.-]*(?:pass(?:word|wd)?|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi,
    replace: `$1${REDACTED}`,
  },
  // High-entropy blobs (≥ 32 chars of base64/hex alphabet with mixed classes). Last so named rules win.
  { name: "high-entropy", re: /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]{32,}={0,2})(?=[^\s]*[0-9])(?=[^\s]*[a-z])(?=[^\s]*[A-Z])[A-Za-z0-9+/_-]{32,}={0,2}/g, replace: REDACTED },
];

export function redactString(s: string): string {
  let out = s;
  for (const r of RULES) out = out.replace(r.re, r.replace);
  return out;
}

/** Deep-redacts strings inside JSON-like values. Keys that name a secret have their value replaced entirely. */
export function redactValue<T>(value: T, depth = 0): T {
  if (depth > 32) return REDACTED as unknown as T;
  if (typeof value === "string") return redactString(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) && v !== null && typeof v !== "boolean" && typeof v !== "number" ? REDACTED : redactValue(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

// Key names that denote a secret, in snake_case, kebab-case or camelCase (dbPassword, api_token, clientSecret).
const SECRET_KEY_RE = /(?:password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|credentials?|authorization|cookie)$/i;

/** Redacts, then truncates to `max` characters (with an ellipsis marker). */
export function safeText(s: string, max = 280): string {
  const r = redactString(s);
  return r.length > max ? r.slice(0, max - 1) + "…" : r;
}

/**
 * Replaces absolute machine paths (project roots, the user's home directory) with neutral markers so
 * folder layouts and user names do not leave the agent in summaries, errors or prompts shown remotely.
 */
export function scrubPaths(s: string, roots: { path: string; label: string }[]): string {
  let out = s;
  const variants = (p: string) => [...new Set([p, p.replace(/\\/g, "/"), p.replace(/\//g, "\\"), p.replace(/\\/g, "\\\\")])];
  for (const r of [...roots].sort((a, b) => b.path.length - a.path.length)) {
    for (const v of variants(r.path)) out = out.split(v).join(r.label);
  }
  return out;
}
