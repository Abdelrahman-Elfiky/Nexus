// The public privacy page. It is served ONLY when the policy text has no unresolved placeholder: an unfinished legal text is never exposed.
// Source: legal/privacy-policy.md (read per request, so finishing the text needs no restart). Rendering is minimal and escapes everything.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
export const PRIVACY_PATH = "/privacy";
const SOURCE = fileURLToPath(new URL("../legal/privacy-policy.md", import.meta.url));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
/** The policy as HTML, or null while any "[OWNER" placeholder remains (or the file is missing). */
export function privacyPage(read = () => readFileSync(SOURCE, "utf8")) {
  let md; try { md = read(); } catch { return null; }
  if (!md || /\[OWNER/.test(md)) return null;
  const out = []; let list = false;
  for (const line of md.split(/\r?\n/)) {
    const li = /^- (.*)$/.exec(line), h = /^(#{1,2}) (.*)$/.exec(line);
    if (!li && list) { out.push("</ul>"); list = false; }
    if (li) { if (!list) { out.push("<ul>"); list = true; } out.push(`<li>${inline(li[1])}</li>`); }
    else if (h) out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nexus Privacy Policy</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#1b2430}h1{font-size:1.6rem}li{margin:.3rem 0}</style></head><body>${out.join("\n")}</body></html>`;
}
