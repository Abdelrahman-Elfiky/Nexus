// Diagnostic only: what pixel size, byte size and capture time does headless Edge give, on a FAKE dense page?
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const W = 1200, H = 750;
const page = `<meta charset="utf-8"><body style="font:12px system-ui;margin:16px"><h1 id="t">Fake figures</h1><table style="width:100%;border-collapse:collapse">${
  Array.from({ length: 28 }, (_, i) => `<tr>${Array.from({ length: 8 }, (_, j) => `<td style="border-bottom:1px solid #ddd;padding:3px">${(i * 7919 + j * 104729) % 100000}</td>`).join("")}</tr>`).join("")
}</table><svg width="1100" height="120">${Array.from({ length: 60 }, (_, i) => `<rect x="${i * 18}" y="${110 - (i * 37) % 100}" width="12" height="${(i * 37) % 100}" fill="#257de0"/>`).join("")}</svg></body>`;

async function run(label, extraFlags, scale) {
  mkdirSync(`${HERE}.tmp`, { recursive: true });
  const profile = mkdtempSync(`${HERE}.tmp/measure-`);
  const child = spawn(EDGE, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--disable-sync", "--disable-extensions", "--disable-background-networking", ...extraFlags, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map(); let id = 0, buffer = "", onEvent = () => {};
  const out = /** @type {any} */ (child.stdio[4]); out.setEncoding("utf8");
  out.on("data", (c) => { const parts = (buffer + c).split("\0"); buffer = parts.pop(); for (const p of parts) { const m = JSON.parse(p); if (m.id === undefined) onEvent(m); else { pending.get(m.id)?.(m.result); pending.delete(m.id); } } });
  const send = (method, params = {}, sessionId) => new Promise((r) => { pending.set(++id, r); /** @type {any} */ (child.stdio[3]).write(`${JSON.stringify({ id, method, params, sessionId })}\0`); });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (m, p) => send(m, p, sessionId);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: scale, mobile: false });
  await cdp("Page.navigate", { url: `data:text/html,${encodeURIComponent(page)}` });
  await sleep(800);
  const jpegSize = (b) => { for (let i = 2; i < b.length - 9; ) { const marker = b[i + 1], len = b.readUInt16BE(i + 2); if (marker >= 0xc0 && marker <= 0xc3) return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`; i += 2 + len; } return "?"; };
  let cast;
  onEvent = (m) => { if (m.method === "Page.screencastFrame") { cast = Buffer.from(m.params.data, "base64"); cdp("Page.screencastFrameAck", { sessionId: m.params.sessionId }); } };
  await cdp("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: Math.round(W * scale), maxHeight: Math.round(H * scale) });
  for (let k = 0; k < 15; k++) { await cdp("Runtime.evaluate", { expression: "t.textContent='Fake figures " + k + "'" }); await sleep(200); }
  await cdp("Page.stopScreencast");
  const result = { label, requested: `${Math.round(W * scale)}x${Math.round(H * scale)}`, screencast: cast ? `${jpegSize(cast)} ${Math.round(cast.length / 1024)}KB` : "none" };
  for (const [name, params] of /** @type {[string, any][]} */ ([["jpeg90", { format: "jpeg", quality: 90 }], ["png", { format: "png" }], ["webp90", { format: "webp", quality: 90 }]])) {
    const times = []; let bytes;
    for (let i = 0; i < 8; i++) {
      await cdp("Runtime.evaluate", { expression: `t.textContent='Fake figures ${i}'` });
      const from = performance.now();
      bytes = Buffer.from((await cdp("Page.captureScreenshot", params)).data, "base64");
      times.push(performance.now() - from);
    }
    times.sort((a, b) => a - b);
    const dims = name === "png" ? `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}` : name === "jpeg90" ? jpegSize(bytes) : "";
    result[name] = `${dims} ${Math.round(bytes.length / 1024)}KB ${Math.round(times[4])}ms`.trim();
  }
  send("Browser.close"); await new Promise((r) => child.once("exit", r)); await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  return result;
}

for (const scale of [1.25, 1.5, 2]) {
  console.log(JSON.stringify(await run(`emulated ${scale} (current method)`, [], scale)));
  if (scale !== 1) console.log(JSON.stringify(await run(`launch flag ${scale}`, [`--force-device-scale-factor=${scale}`], scale)));
}
