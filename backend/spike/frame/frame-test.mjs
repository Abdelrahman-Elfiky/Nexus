// LOCAL TEST with fake sites only. `node frame-test.mjs` = manual test in your browser. `node frame-test.mjs auto` = automated checks.
// The Nexus stand-in never proxies the sites: the browser loads them directly. No password is ever logged.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

const auto = process.argv[2] === "auto";
const PASSWORD = "local-fake-test-only", USER = "tester";
const NEXUS = "http://localhost:8800", ALLOWED = "http://127.0.0.1:8801", BLOCKED = "http://127.0.0.1:8802", IMPOSTOR = "http://localhost:8803";
const log = []; // { server, path, hasAuthorization } only

const sitePage = (name) => `<!doctype html><meta charset="utf-8"><body style="font:13px system-ui;margin:16px;background:#fff;color:#111">
<h2>${name}</h2><p id="info"></p><table style="border-collapse:collapse">${Array.from({ length: 8 }, (_, i) => `<tr>${Array.from({ length: 6 }, (_, j) => `<td style="border:1px solid #ccc;padding:3px 10px">${(i * 7919 + j * 1049) % 9000}</td>`).join("")}</tr>`).join("")}</table>
<script>const d={site:${JSON.stringify(name)},dpr:devicePixelRatio,width:innerWidth,signedIn:true};info.textContent="Device pixel ratio "+d.dpr+", width "+d.width;
fetch("/rendered");parent.postMessage(d,${JSON.stringify(NEXUS)});</script>`;

const nexusPage = `<!doctype html><meta charset="utf-8"><title>Frame test</title><link rel="stylesheet" href="/s.css">
<h1>Nexus stand-in (${NEXUS})</h1><p id="me"></p>
<h2>1. Site that allows Nexus</h2><p id="r1">No message from the framed page yet.</p>
<p><a href="${ALLOWED}/" target="_blank" rel="noopener">Open in a new tab</a> <button id="again">Reload frame</button></p><iframe id="a" src="${ALLOWED}/" referrerpolicy="no-referrer"></iframe>
<h2>2. Site that forbids framing (should stay empty or show a browser error)</h2><p id="r2">No message from the framed page (expected).</p><iframe id="b" src="${BLOCKED}/" referrerpolicy="no-referrer"></iframe>
<script src="/p.js"></script>`;
const script = `me.textContent="Nexus device pixel ratio "+devicePixelRatio;
addEventListener("message",e=>{const line=e.origin===${JSON.stringify(ALLOWED)}?r1:e.origin===${JSON.stringify(BLOCKED)}?r2:null;if(!line)return;
line.textContent="Rendered. Ratio "+Number(e.data.dpr)+", frame width "+Number(e.data.width)+(line===r2?"  <-- FAIL: blocked site ran":"");});
again.onclick=()=>{a.src=a.src};`;

function serve(name, port, handler) {
  const server = http.createServer((req, res) => {
    log.push({ server: name, path: req.url, hasAuthorization: req.headers.authorization !== undefined });
    handler(req, res);
  });
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, new URL(name).hostname === "localhost" ? "localhost" : "127.0.0.1", () => resolve(server)); });
}
const send = (res, type, body, csp, status = 200, extra = {}) => res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", ...(csp ? { "content-security-policy": csp } : {}), ...extra }).end(body);
const protectedSite = (name, ancestors) => (req, res) => {
  if (req.headers.authorization !== `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`)
    return send(res, "text/plain", "Sign-in required.", null, 401, { "www-authenticate": `Basic realm="Fake ${name}"` });
  send(res, "text/html", sitePage(name), `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors ${ancestors}`);
};
const nexusCsp = `default-src 'none'; script-src 'self'; style-src 'self'; frame-src ${ALLOWED} ${BLOCKED}; frame-ancestors 'none'`;
const nexus = (req, res) => req.url === "/p.js" ? send(res, "text/javascript", script, nexusCsp)
  : req.url === "/s.css" ? send(res, "text/css", "body{font:14px system-ui;margin:16px}iframe{width:100%;height:260px;border:1px solid #888}", nexusCsp)
  : send(res, "text/html", nexusPage, nexusCsp);
// Same page from a different origin: the allowed site must refuse to appear inside it.
const impostor = (req, res) => send(res, "text/html", `<!doctype html><iframe src="${ALLOWED}/"></iframe><script>window.got=false;addEventListener("message",()=>{got=true})</script>`, null);
// The impostor cannot receive messages aimed at Nexus, so its result is read from the browser's frame tree below.

await serve(NEXUS, 8800, nexus);
await serve(ALLOWED, 8801, protectedSite("Allowed fake site", NEXUS));
await serve(BLOCKED, 8802, protectedSite("Blocked fake site", "'none'"));
await serve(IMPOSTOR, 8803, impostor);

if (!auto) {
  console.log(`Open ${NEXUS}/ in Edge or Chrome.\nFake sign-in for both sites: ${USER} / ${PASSWORD}\nPress Ctrl+C when finished.`);
} else {
  const HERE = fileURLToPath(new URL(".", import.meta.url));
  const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  rmSync(`${HERE}.tmp`, { recursive: true, force: true }); mkdirSync(`${HERE}.tmp`);
  const profile = mkdtempSync(`${HERE}.tmp/p-`);
  const child = spawn(EDGE, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--disable-sync", "--disable-extensions", "--force-device-scale-factor=1.25", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map(), sessions = []; let id = 0, buffer = "";
  const out = /** @type {any} */ (child.stdio[4]); out.setEncoding("utf8");
  const send_ = (method, params = {}, sessionId) => new Promise((r) => { pending.set(++id, r); /** @type {any} */ (child.stdio[3]).write(`${JSON.stringify({ id, method, params, sessionId })}\0`); });
  const prepare = async (sessionId) => {
    sessions.push(sessionId);
    // Frames from another site run in their own process and need the same handling.
    await send_("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
    await send_("Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: "*" }] }, sessionId);
    await send_("Page.enable", {}, sessionId);
    await send_("Runtime.runIfWaitingForDebugger", {}, sessionId);
  };
  out.on("data", (c) => {
    const parts = (buffer + c).split("\0"); buffer = parts.pop();
    for (const part of parts) {
      const m = JSON.parse(part);
      if (m.id !== undefined) { pending.get(m.id)?.(m.result); pending.delete(m.id); continue; }
      if (m.method === "Target.attachedToTarget") prepare(m.params.sessionId);
      if (m.method === "Fetch.requestPaused") send_("Fetch.continueRequest", { requestId: m.params.requestId }, m.sessionId);
      if (m.method === "Fetch.authRequired") send_("Fetch.continueWithAuth", { requestId: m.params.requestId, authChallengeResponse: { response: "ProvideCredentials", username: USER, password: PASSWORD } }, m.sessionId);
    }
  });
  const { targetId } = await send_("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send_("Target.attachToTarget", { targetId, flatten: true });
  await prepare(sessionId);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = async (expression) => (await send_("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
  const results = {}, check = (n, ok) => { results[n] = ok ? "PASS" : "FAIL"; };

  await send_("Page.navigate", { url: `${NEXUS}/` }, sessionId); await sleep(4000);
  const [r1, r2, me] = [await read("r1.textContent"), await read("r2.textContent"), await read("devicePixelRatio")];
  check("allowed site renders inside Nexus after Basic sign-in", r1.startsWith("Rendered"));
  check("framed page has the same pixel ratio as Nexus (native)", me === 1.25 && r1.includes("Ratio 1.25,"));
  const ran = (origin) => log.filter((e) => e.server === origin && e.path === "/rendered").length;
  check("blocked site did not render", r2.startsWith("No message") && ran(BLOCKED) === 0);
  check("control: the rendered signal works for the allowed site", ran(ALLOWED) === 1);
  check("blocked site was really requested and signed in", log.some((e) => e.server === BLOCKED && e.hasAuthorization));
  check("Nexus server never received an Authorization header", log.filter((e) => e.server === NEXUS).every((e) => !e.hasAuthorization));
  const headers = async (origin) => (await fetch(`${origin}/`, { headers: { authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}` } })).headers.get("content-security-policy");
  check("allowed site names exactly the Nexus origin", (await headers(ALLOWED)).endsWith(`frame-ancestors ${NEXUS}`));
  check("blocked site keeps frame-ancestors 'none'", (await headers(BLOCKED)).endsWith("frame-ancestors 'none'"));

  // Other parents: a different port, and a different host name for the same Nexus server.
  for (const [label, parent] of [["another origin", `${IMPOSTOR}/`], ["127.0.0.1 instead of localhost", "http://127.0.0.1:8803/"]]) {
    if (parent.startsWith("http://127")) await serve("http://127.0.0.1:8803", 8803, impostor);
    const rendered = ran(ALLOWED), requests = log.filter((e) => e.server === ALLOWED && e.hasAuthorization).length;
    await send_("Page.navigate", { url: parent }, sessionId); await sleep(3000);
    check(`allowed site refused by ${label}`, log.filter((e) => e.server === ALLOWED && e.hasAuthorization).length > requests && ran(ALLOWED) === rendered);
  }
  console.log(JSON.stringify(results, null, 2));
  send_("Browser.close"); await new Promise((r) => child.once("exit", r)); await sleep(500);
  rmSync(`${HERE}.tmp`, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(Object.values(results).includes("FAIL") ? 1 : 0);
}
