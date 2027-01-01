// The web app's own files: a fixed list, no user data, no path from the request ever reaches the disk.
import { readFileSync } from "node:fs";

const FILES = { "/app/": ["index.html", "text/html"], "/app/app.js": ["app.js", "text/javascript"], "/app/render.js": ["render.js", "text/javascript"], "/app/consent.js": ["consent.js", "text/javascript"], "/app/destinations.js": ["destinations.js", "text/javascript"], "/app/chat.js": ["chat.js", "text/javascript"], "/app/link.js": ["link.js", "text/javascript"], "/app/viewer.js": ["viewer.js", "text/javascript"], "/app/viewer-frame.js": ["viewer-frame.js", "text/javascript"], "/app/viewer-frame.css": ["viewer-frame.css", "text/css"], "/app/sources.js": ["sources.js", "text/javascript"], "/app/main.js": ["main.js", "text/javascript"], "/app/style.css": ["style.css", "text/css"] };
// ClerkJS 6.50.5, served from the verified local archive. Wallet, payment and password chunks are not served.
const CLERK = new URL("../vendor/clerk-js-6.50.5/extracted/package/dist/", import.meta.url);
const CLERK_FILE = /^\/app\/clerk\/(clerk\.browser\.js|(?:\d+|vendors|query-core-vendors|cookieSuffix)_clerk\.browser_[a-f0-9]+_6\.50\.5\.js)$/;

// Clerk's API is the only outside host. Its remotely hosted bot-protection script stays blocked by script-src.
export const csp = (issuer) => `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ${issuer}; img-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function serveWeb(path, res, { publishableKey, issuer }) {
  const chunk = CLERK_FILE.exec(path)?.[1];
  if (!chunk && !Object.hasOwn(FILES, path)) return false;
  const [name, type] = chunk ? [chunk, "text/javascript"] : FILES[path];
  let body;
  try { body = readFileSync(chunk ? new URL(name, CLERK) : new URL(`../web/${name}`, import.meta.url)); } catch { return false; }
  // The publishable key is public by design; it is the only value placed into a page.
  if (path === "/app/") body = body.toString("utf8").replace("__PUBLISHABLE_KEY__", String(publishableKey).replace(/[^A-Za-z0-9_=]/g, ""));
  res.writeHead(200, { "content-type": `${type}; charset=utf-8`, "content-security-policy": csp(issuer), "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" });
  res.end(body);
  return true;
}
