// PHASE 0 THROWAWAY SPIKE: is a streamed headless Edge usable inside a web page? Not part of Nexus.
// Never logs or writes: credentials, keys, typed text, frames. Only timings and counts.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const DASHBOARD = "https://newsletter-growth-dashboard-secure.pages.dev/";
const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);

/** Control of Edge over inherited pipes (fd 3 and 4): no debugging port exists. */
function launchEdge() {
  // A run that was killed could not delete its profile; do it now. (One run at a time.)
  rmSync(`${HERE}.tmp`, { recursive: true, force: true });
  mkdirSync(`${HERE}.tmp`, { recursive: true });
  const profile = mkdtempSync(`${HERE}.tmp/profile-`);
  const child = spawn(EDGE, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-sync", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-breakpad",
    "--hide-scrollbars=false", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map(), listeners = [];
  let id = 0, buffer = "";
  const writer = /** @type {any} */ (child.stdio[3]), reader = /** @type {any} */ (child.stdio[4]);
  reader.setEncoding("utf8");
  reader.on("data", (chunk) => {
    const parts = (buffer + chunk).split("\0");
    buffer = parts.pop();
    for (const part of parts) {
      const m = JSON.parse(part);
      if (m.id === undefined) { for (const fn of listeners) fn(m); continue; }
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p?.reject(new Error(m.error.message)); else p?.resolve(m.result);
    }
  });
  writer.on("error", () => {});
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    writer.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
  async function close() {
    const exited = new Promise((r) => (child.exitCode === null ? child.once("exit", r) : r(undefined)));
    send("Browser.close").catch(() => {});
    const timer = setTimeout(() => child.kill(), 5000);
    await exited; clearTimeout(timer);
    for (let i = 0; i < 20; i++) {
      try { rmSync(profile, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); }
    }
    return !existsSync(profile);
  }
  return { child, profile, send, on: (fn) => listeners.push(fn), close };
}

const KEYS = { Enter: 13, Tab: 9, Backspace: 8, Delete: 46, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32 };

export async function start({ target = DASHBOARD, port = 8790 } = {}) {
  if (!EDGE) throw new Error("Microsoft Edge not found");
  const url = new URL(target);
  // Only the dashboard, or a fake site on this computer for the self-test.
  if (url.href !== DASHBOARD && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) throw new Error("target not allowed");
  const token = randomBytes(32).toString("base64url");
  const edge = launchEdge();
  const { browserContextId } = await edge.send("Target.createBrowserContext", { disposeOnDetach: true });
  await edge.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId });
  const { targetId } = await edge.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await edge.send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => edge.send(method, params, sessionId);

  let client = null, lastFrame = null, waiting = null, authId = null, state = "loading", size = { width: 1100, height: 700, scale: 1 };
  const stats = { frames: 0, frameBytes: 0, dropped: 0, blockedRequests: 0, inputs: {}, inputToFrameMs: [], loadMs: null };
  let inputAt = 0, loadFrom = 0;
  const emit = (message) => client?.write(`${JSON.stringify(message)}\n`);
  const setState = (s) => { state = s; emit({ type: "state", state }); };
  const sendFrame = () => {
    if (!client || !waiting) return;
    if (client.writableNeedDrain) return; // keep only the newest frame until the viewer catches up
    emit({ type: "frame", data: waiting }); waiting = null;
  };

  edge.on((m) => {
    const p = m.params;
    if (m.method === "Target.targetCreated" && p.targetInfo.type === "page" && p.targetInfo.targetId !== targetId) edge.send("Target.closeTarget", { targetId: p.targetInfo.targetId }).catch(() => {});
    if (m.sessionId !== sessionId) return;
    if (m.method === "Page.screencastFrame") {
      page("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {});
      stats.frames++; stats.frameBytes += Math.floor(p.data.length * 0.75);
      if (inputAt) { stats.inputToFrameMs.push(Date.now() - inputAt); inputAt = 0; }
      if (client && waiting) stats.dropped++;
      lastFrame = waiting = p.data; sendFrame();
    } else if (m.method === "Fetch.requestPaused") {
      // The streamed browser may talk to the registered origin only.
      const u = p.request.url;
      const ok = u.startsWith("data:") || new URL(u).origin === url.origin;
      if (!ok) stats.blockedRequests++;
      page(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId: p.requestId } : { requestId: p.requestId, errorReason: "BlockedByClient" }).catch(() => {});
    } else if (m.method === "Fetch.authRequired") {
      if (new URL(p.request.url).origin !== url.origin) return void page("Fetch.continueWithAuth", { requestId: p.requestId, authChallengeResponse: { response: "CancelAuth" } }).catch(() => {});
      authId = p.requestId; setState("sign_in_required");
    } else if (m.method === "Page.loadEventFired") {
      if (loadFrom) { stats.loadMs = Date.now() - loadFrom; loadFrom = 0; }
      if (state !== "sign_in_required") setState("loaded");
    }
  });

  await edge.send("Target.setDiscoverTargets", { discover: true });
  await page("Page.enable");
  await page("Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: "*" }] });
  async function resize({ width, height, scale }) {
    size = { width, height, scale };
    await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
    await page("Page.stopScreencast").catch(() => {});
    await page("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: Math.round(width * scale), maxHeight: Math.round(height * scale) });
  }
  await resize(size);
  const navigate = () => { setState("loading"); loadFrom = Date.now(); page("Page.navigate", { url: url.href }).catch(() => setState("failed")); };
  navigate();

  // Headless Edge does not draw the pop-up list of a <select>, so the viewer shows its own.
  const selectAt = async (x, y) => (await page("Runtime.evaluate", { returnByValue: true, expression:
    `(()=>{const e=document.elementFromPoint(${x},${y});if(!e||e.tagName!=="SELECT"||e.disabled)return null;window.__spikeSelect=e;return{options:[...e.options].map(o=>o.text),index:e.selectedIndex}})()` })).result.value;

  const num = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
  async function input(e) {
    const count = () => { stats.inputs[e.type] = (stats.inputs[e.type] ?? 0) + 1; };
    // Not awaited: Edge answers these only after a pending sign-in is settled.
    if (e.type === "resize") return void resize({ width: num(e.width, 2000) || 1100, height: num(e.height, 1500) || 700, scale: Math.min(2, Math.max(1, Number(e.scale) || 1)) }).catch(() => {});
    if (e.type === "reload") return navigate();
    if (e.type === "auth") {
      if (!authId) return;
      const requestId = authId; authId = null; setState("loading"); loadFrom = Date.now();
      // Handed to Edge and not kept. A wrong password raises a new challenge.
      return page("Fetch.continueWithAuth", { requestId, authChallengeResponse: { response: "ProvideCredentials", username: String(e.username).slice(0, 200), password: String(e.password).slice(0, 500) } });
    }
    if (authId) return; // nothing to interact with until the sign-in is answered
    count();
    const x = num(e.x, size.width), y = num(e.y, size.height);
    if (e.type !== "move") inputAt = Date.now();
    if (e.type === "move") return page("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: e.down ? "left" : "none", buttons: e.down ? 1 : 0 });
    if (e.type === "down") {
      const select = await selectAt(x, y);
      if (select) return emit({ type: "select", ...select });
      return page("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: num(e.clicks, 3) || 1 });
    }
    if (e.type === "up") return page("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: num(e.clicks, 3) || 1 });
    if (e.type === "wheel") return page("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: Number(e.dx) || 0, deltaY: Number(e.dy) || 0 });
    if (e.type === "text") return page("Input.insertText", { text: String(e.text).slice(0, 2000) });
    if (e.type === "key" && Object.hasOwn(KEYS, e.key)) {
      const base = { key: e.key, windowsVirtualKeyCode: KEYS[e.key], modifiers: e.shift ? 8 : 0 };
      const text = e.key === "Enter" ? "\r" : e.key === " " ? " " : undefined;
      await page("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
      return page("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    }
    if (e.type === "choose") return page("Runtime.evaluate", { expression:
      `(()=>{const e=window.__spikeSelect;if(!e)return;e.selectedIndex=${num(e.index, 10000)};e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))})()` });
  }

  const summary = () => {
    const l = [...stats.inputToFrameMs].sort((a, b) => a - b), at = (q) => (l.length ? l[Math.min(l.length - 1, Math.floor(q * l.length))] : null);
    return { state, loadMs: stats.loadMs, frames: stats.frames, averageFrameKB: stats.frames ? Math.round(stats.frameBytes / stats.frames / 1024) : 0, droppedFrames: stats.dropped,
      blockedRequests: stats.blockedRequests, inputs: stats.inputs, inputToFrameMs: { samples: l.length, median: at(0.5), p95: at(0.95) } };
  };

  const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const FILES = { "/": ["viewer.html", "text/html"], "/viewer.js": ["viewer.js", "text/javascript"], "/viewer.css": ["viewer.css", "text/css"] };
  const server = http.createServer(async (req, res) => {
    try {
      const self = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== self) return void res.writeHead(421).end();
      if (req.method === "GET" && Object.hasOwn(FILES, req.url)) {
        const [name, type] = FILES[req.url];
        return void res.writeHead(200, { "content-type": `${type}; charset=utf-8`, "content-security-policy": csp, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" }).end(readFileSync(`${HERE}${name}`));
      }
      if ((req.headers.origin !== undefined && req.headers.origin !== `http://${self}`) || req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
      if (req.method === "GET" && req.url === "/stream") {
        client?.end(); client = res;
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
        res.on("drain", sendFrame);
        res.on("close", () => { if (client === res) client = null; });
        emit({ type: "state", state }); waiting = lastFrame; return sendFrame();
      }
      if (req.method === "GET" && req.url === "/stats") return void res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(summary()));
      if (req.method === "POST" && req.url === "/input") {
        let body = "";
        for await (const chunk of req) { body += chunk; if (body.length > 10_000) return void res.writeHead(413).end(); }
        await input(JSON.parse(body));
        return void res.writeHead(204).end();
      }
      res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(500); res.end(); // deliberately no error detail: it could echo input
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", () => resolve(undefined)); });

  let closed;
  const close = () => (closed ??= (async () => { client?.end(); server.closeAllConnections(); server.close(); return { profileDeleted: await edge.close(), ...summary() }; })());
  return { address: `http://127.0.0.1:${server.address().port}/#${token}`, token, port: server.address().port, edgePid: edge.child.pid, profile: edge.profile, summary, close };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await start();
  console.log(`Phase 0 test is running. Open this address (it works only on this computer):\n\n  ${app.address}\n\nPress Ctrl+C when finished.`);
  const stop = async () => { console.log(JSON.stringify(await app.close(), null, 2)); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  setTimeout(stop, 30 * 60_000);
}
