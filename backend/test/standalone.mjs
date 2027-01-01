// Feasibility test: does the downloaded ClerkJS browser bundle run from local files only?
// Serves nothing but the bundle and this probe page on loopback port 8793. Signs nobody in.
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";

const dist = new URL("../vendor/clerk-js-6.50.5/extracted/package/dist/", import.meta.url);
const { publishableKey } = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8"));
const fapi = `https://${Buffer.from(publishableKey.split("_")[2], "base64").toString().replace(/\$$/, "")}`;
const csp = `default-src 'none'; script-src 'self'; connect-src 'self' ${fapi}; img-src 'self'; base-uri 'none'`;
const probe = `const violations = [];
addEventListener("securitypolicyviolation", (e) => violations.push(e.violatedDirective + " " + e.blockedURI));
window.probe = (async () => {
  const clerk = window.Clerk;
  if (!clerk?.load) return { clerk: typeof clerk, violations };
  try { await clerk.load({ telemetry: false }); } catch (e) { return { loadError: String(e.message), violations }; }
  return { version: clerk.version, loaded: clerk.loaded, signedIn: !!clerk.user,
    signIn: ["create", "prepareFirstFactor", "attemptFirstFactor"].filter((m) => typeof clerk.client?.signIn?.[m] === "function"),
    setActive: typeof clerk.setActive, violations };
})();`;

http.createServer((req, res) => {
  const path = req.url ?? "";
  const send = (type, body) => { res.writeHead(200, { "content-type": type, "content-security-policy": csp, "cache-control": "no-store" }); res.end(body); };
  if (path === "/") return send("text/html", `<!doctype html><title>probe</title><script src="/clerk/clerk.browser.js" data-clerk-publishable-key="${publishableKey}"></script><script src="/probe.js"></script>`);
  if (path === "/probe.js") return send("text/javascript", probe);
  const file = /^\/clerk\/([A-Za-z0-9._-]+\.js)$/.exec(path)?.[1];
  console.log(file ?? path, file && existsSync(new URL(file, dist)) ? "served" : "missing");
  if (file && existsSync(new URL(file, dist))) return send("text/javascript", readFileSync(new URL(file, dist)));
  res.writeHead(404); res.end();
}).listen(8793, "127.0.0.1", () => console.log("probe: http://localhost:8793/"));
