// Destinations are websites and dashboards that live elsewhere. Nexus stores only an address and labels for them.
// This file is validation only: it never fetches an address, opens it or talks to the network.
// Every function is pure so that the store and the tests can use it without a server.

export const LIMITS = { destinations: 100, groups: 50, aliases: 8, groupsPerDestination: 5, name: 60, alias: 40, description: 200, group: 40, url: 2048 };
export const MODES = ["unknown", "frame", "window"];
export const ID = /^[A-Za-z0-9_-]{1,64}$/;

const FIELDS = ["name", "description", "url", "aliases", "mode", "groupIds"];
// Control characters, line breaks, and the invisible or direction-changing characters used to make two names look alike.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/** The form in which names are compared: Unicode-normalized, trimmed, single spaces, lower case. */
export const nameKey = (s) => String(s).normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
const tidy = (s) => s.normalize("NFKC").trim().replace(/\s+/g, " ");

const bad = (path, message, reason = "invalid") => ({ ok: false, reason, path, message });

function text(value, max, path, label, { required = true } = {}) {
  if (value === undefined && !required) return { ok: true, value: "" };
  if (typeof value !== "string") return bad(path, `${label} must be text.`);
  if (HIDDEN.test(value.normalize("NFKC"))) return bad(path, `${label} contains characters that cannot be shown safely.`);
  const v = tidy(value);
  if (required && !v) return bad(path, `Enter ${label.toLowerCase()}.`);
  if (v.length > max) return bad(path, `${label} can be at most ${max} characters.`);
  return { ok: true, value: v };
}

// Hosts that name a machine or network rather than a public website.
const PRIVATE_SUFFIX = /\.(localhost|local|localdomain|internal|intranet|lan|home|corp|invalid|home\.arpa)$/;

/**
 * Only an https address of a public-looking host is accepted: no user name or password, no IP address,
 * no single-label host such as "intranet". The result is the one normalized form that is stored and compared.
 */
export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Development only. The one exception to "https and public": plain http to this very machine, so that the viewer can be tested
 * against harmless local test sites. It is refused unless the Nexus server itself runs on a loopback address and the
 * environment is not production. A deployed Nexus can therefore never turn it on, even by mistake.
 */
export function devLoopbackAllowed({ resource, env = process.env }) {
  let host;
  try { host = new URL(resource).hostname; } catch { return false; }
  return env.NODE_ENV !== "production" && LOOPBACK_HOSTS.includes(host);
}

export function checkUrl(raw, { devLoopback = false } = {}) {
  const no = (message) => bad("$.url", message);
  if (typeof raw !== "string") return no("Enter the website address.");
  const s = raw.trim();
  if (!s) return no("Enter the website address.");
  if (s.length > LIMITS.url) return no("That address is too long.");
  if (/[\u0000- \u007f-\u009f\\]/.test(s)) return no("The address must not contain spaces, control characters or backslashes.");
  if (devLoopback === true && /^http:\/\//i.test(s)) return checkLoopback(s, no);
  if (!/^https:\/\//i.test(s)) return no("Only addresses that start with https:// are allowed.");
  let u;
  try { u = new URL(s); } catch { return no("That is not a valid address."); }
  if (u.protocol !== "https:") return no("Only addresses that start with https:// are allowed.");
  if (u.username || u.password) return no("The address must not contain a user name or password. The website asks for its own sign-in.");
  const host = u.hostname.replace(/\.$/, "");
  if (host.startsWith("[") || /^\d+(\.\d+){0,3}$/.test(host)) return no("Use the website's name, not an IP address.");
  if (!host.includes(".") || PRIVATE_SUFFIX.test(host)) return no("That looks like an address on a private network, not a public website.");
  const labels = host.split(".");
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l))) return no("That is not a valid website name.");
  if (!/^(xn--[a-z0-9-]+|[a-z]{2,})$/.test(labels.at(-1))) return no("That is not a valid website name.");
  const origin = `https://${host}${u.port ? `:${u.port}` : ""}`;
  // The part after "#" never reaches a server, so it is not stored.
  return { ok: true, value: { url: origin + (u.pathname === "/" ? "" : u.pathname) + u.search, origin } };
}

// Exactly localhost, 127.0.0.1 or [::1] over plain http. Nothing else: no other loopback number, no IPv4-mapped form, no
// private network, no look-alike name such as localhost.example.com.
function checkLoopback(s, no) {
  let u;
  try { u = new URL(s); } catch { return no("That is not a valid address."); }
  // The host as typed must be one of the three names: the URL parser would also turn 127.1 or 2130706433 into 127.0.0.1.
  const typed = /^http:\/\/(\[[^\]]+\]|[^/:?#@]+)/i.exec(s)?.[1]?.toLowerCase();
  if (u.protocol !== "http:" || u.username || u.password || !LOOPBACK_HOSTS.includes(typed) || !LOOPBACK_HOSTS.includes(u.hostname)) return no("In development mode only http://localhost, http://127.0.0.1 and http://[::1] are allowed.");
  if (!u.port) return no("Include the port of the local test site.");
  const origin = `http://${u.hostname}:${u.port}`;
  return { ok: true, value: { url: origin + (u.pathname === "/" ? "" : u.pathname) + u.search, origin } };
}

/** Checks and normalizes the fields of a destination. Unknown fields are refused, not ignored. */
export function checkDestinationInput(input, options = {}) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return bad("$", "Send an object.");
  for (const k of Object.keys(input)) if (!FIELDS.includes(k)) return bad(`$.${k}`, `Unknown field "${k.slice(0, 40)}".`);
  const name = text(input.name, LIMITS.name, "$.name", "Name");
  if (!name.ok) return name;
  const description = text(input.description, LIMITS.description, "$.description", "Description", { required: false });
  if (!description.ok) return description;
  const url = checkUrl(input.url, options);
  if (!url.ok) return url;

  const rawAliases = input.aliases ?? [];
  if (!Array.isArray(rawAliases)) return bad("$.aliases", "Aliases must be a list.");
  if (rawAliases.length > LIMITS.aliases) return bad("$.aliases", `Use at most ${LIMITS.aliases} aliases.`);
  const aliases = [];
  for (const [i, a] of rawAliases.entries()) {
    const t = text(a, LIMITS.alias, `$.aliases[${i}]`, "An alias");
    if (!t.ok) return t;
    aliases.push(t.value);
  }

  const mode = input.mode ?? "unknown";
  if (!MODES.includes(mode)) return bad("$.mode", "Choose how the destination opens from the list.");
  const rawGroups = input.groupIds ?? [];
  if (!Array.isArray(rawGroups) || rawGroups.length > LIMITS.groupsPerDestination || !rawGroups.every((g) => typeof g === "string" && ID.test(g)))
    return bad("$.groupIds", `Choose at most ${LIMITS.groupsPerDestination} groups.`);
  return { ok: true, value: { name: name.value, description: description.value, url: url.value.url, origin: url.value.origin, aliases, mode, groupIds: [...new Set(rawGroups)] } };
}

export function checkGroupInput(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return bad("$", "Send an object.");
  for (const k of Object.keys(input)) if (k !== "name") return bad(`$.${k}`, `Unknown field "${k.slice(0, 40)}".`);
  const name = text(input.name, LIMITS.group, "$.name", "Group name");
  return name.ok ? { ok: true, value: { name: name.value } } : name;
}

/**
 * Names and aliases of one person's destinations share a single namespace, so that "open sales" can never
 * mean two things. `others` are that person's other destinations; the caller has already left out the one being edited.
 */
export function findCollision(others, value) {
  const mine = [[value.name, "name", "$.name"], ...value.aliases.map((a, i) => [a, "alias", `$.aliases[${i}]`])];
  const code = (kind) => (kind === "name" ? "duplicate_name" : "alias_collision");
  const seen = new Set();
  for (const [t, kind, path] of mine) {
    const k = nameKey(t);
    if (seen.has(k)) return bad(path, `"${t}" appears twice in this destination. Each name and alias must be different.`, code(kind));
    seen.add(k);
  }
  for (const [t, kind, path] of mine) {
    const k = nameKey(t);
    for (const o of others) {
      if (nameKey(o.name) === k) return bad(path, `"${t}" is already the name of "${o.name}". Names and aliases must be unique so Claude opens the right one.`, code(kind));
      if (o.aliases.some((a) => nameKey(a) === k)) return bad(path, `"${t}" is already an alias of "${o.name}". Names and aliases must be unique so Claude opens the right one.`, code(kind));
    }
  }
  return null;
}
