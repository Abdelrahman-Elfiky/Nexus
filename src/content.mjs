// PURE content controls for anything bound for an external AI recipient: secret detection and result allowlists. No I/O, no imports.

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

// Allowlisted fields only. A field added to a tool result later is dropped, not passed.
const VALUES = {
  destination_list: (v) => (Array.isArray(v) ? v.slice(0, 100).filter((d) => word(d?.id) && typeof d.name === "string").map((d) => ({ id: d.id, name: d.name.slice(0, 60) })) : []),
  nexus_status: (v) => tidy({ connected: bool(v?.connected), bound: bool(v?.bound), code: word(v?.code) }),
  destination_open: (v) => tidy({ status: word(v?.status), destinationId: word(v?.destinationId), frame: word(v?.frame), contentVerified: bool(v?.contentVerified) }),
};

/** A tool result as the recipient may see it: allowlisted values, or a short fixed error code with no free text. */
export function minimizeResult(tool, result) {
  const flags = { ...(result?.outcomeUnknown === true ? { outcomeUnknown: true } : {}), ...(result?.duplicate === true ? { duplicate: true } : {}) };
  if (result?.ok === true && Object.hasOwn(VALUES, tool)) return { ok: true, value: VALUES[tool](result.value), ...flags };
  const error = result?.ok !== true && typeof result?.error === "string" && CODE.test(result.error) ? result.error : "failed";
  return { ok: false, error, ...flags };
}
