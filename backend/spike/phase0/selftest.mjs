// Automated check against a FAKE protected site on this computer, with a throwaway password that exists only in memory.
// `node selftest.mjs` runs the checks; `node selftest.mjs serve` keeps the fake site and viewer up for a manual look.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { start } from "./stream.mjs";

const serve = process.argv[2] === "serve";
const password = serve ? "local-fake-test-only" : randomBytes(18).toString("base64url");
const seen = { clicks: 0, choice: "", typed: "" };
const page = `<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;margin:0;height:2000px}
button,select,input{position:absolute;left:40px;width:240px;height:36px}button{top:40px}select{top:100px}input{top:160px}#o{position:absolute;left:320px;top:40px}</style>
<button>Count clicks</button><select><option>Brand A</option><option>Brand B</option><option>Brand C</option></select><input placeholder="type here"><div id="o">ready</div>
<script>let n=0;const s=(k,v)=>{o.textContent=k+": "+v;fetch("/seen?"+k+"="+encodeURIComponent(v))};
document.querySelector("button").onclick=()=>s("clicks",++n);document.querySelector("select").onchange=e=>s("choice",e.target.value);
document.querySelector("input").oninput=e=>s("typed",e.target.value);</script>`;

const site = http.createServer((req, res) => {
  if (req.headers.authorization !== `Basic ${Buffer.from(`tester:${password}`).toString("base64")}`) return void res.writeHead(401, { "www-authenticate": 'Basic realm="Fake"' }).end("Sign-in required.");
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/seen") { for (const [k, v] of url.searchParams) seen[k] = k === "clicks" ? Number(v) : v; return void res.end(); }
  res.writeHead(200, { "content-type": "text/html", "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" }).end(page);
});
await new Promise((r) => site.listen(0, "127.0.0.1", () => r(undefined)));
const app = await start({ target: `http://127.0.0.1:${site.address().port}/`, port: serve ? 8790 : 0 });

if (serve) {
  console.log(`Fake site viewer: ${app.address}\nUser: tester   Password: ${password}`);
  setTimeout(async () => { await app.close(); process.exit(0); }, 10 * 60_000);
} else {
  const base = `http://127.0.0.1:${app.port}`, auth = { authorization: `Bearer ${app.token}` };
  const post = async (event, headers = auth) => (await fetch(`${base}/input`, { method: "POST", headers, body: JSON.stringify(event) })).status;
  const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; ) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
  const results = {};
  const check = (name, ok) => { results[name] = ok ? "PASS" : "FAIL"; };

  check("sign-in prompt detected", await until(() => app.summary().state === "sign_in_required"));
  const resized = await Promise.race([post({ type: "resize", width: 900, height: 600, scale: 1 }), new Promise((r) => setTimeout(() => r("hung"), 3000))]);
  check("resize during sign-in does not block", resized === 204);
  await post({ type: "auth", username: "tester", password: "wrong" });
  check("wrong password asks again", await until(() => app.summary().state === "sign_in_required"));
  await post({ type: "auth", username: "tester", password });
  check("frame-ancestors 'none' page loads after sign-in", await until(() => app.summary().state === "loaded"));
  const click = async (x, y) => { await post({ type: "down", x, y }); await post({ type: "up", x, y }); };
  for (let i = 1; i <= 20; i++) { await click(160, 58); await until(() => seen.clicks === i, 2000); }
  check("20 clicks arrive", seen.clicks === 20);
  await post({ type: "down", x: 160, y: 118 });
  await post({ type: "choose", index: 2 });
  check("dropdown choice applied", await until(() => seen.choice === "Brand C"));
  await click(160, 178);
  for (const c of "hello") await post({ type: "text", text: c });
  await post({ type: "key", key: "Backspace" });
  check("typing and Backspace arrive", await until(() => seen.typed === "hell"));
  const before = app.summary().frames;
  await post({ type: "wheel", x: 500, y: 300, dx: 0, dy: 400 });
  check("scroll redraws", await until(() => app.summary().frames > before));

  check("request without token refused", (await post({ type: "reload" }, {})) === 401);
  check("cross-origin request refused", (await post({ type: "reload" }, { ...auth, origin: "http://evil.example" })) === 401);

  const ps = (command) => execFileSync("powershell", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();
  const listening = ps(`$ids=@(${app.edgePid}); $all=Get-CimInstance Win32_Process -Filter "Name='msedge.exe'"; do { $new=@($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId); $ids+=$new } while ($new.Count); @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess }).Count`);
  check("streamed Edge listens on no TCP port", listening === "0");

  const needles = [password, Buffer.from(`tester:${password}`).toString("base64")].flatMap((s) => [Buffer.from(s), Buffer.from(s, "utf16le")]);
  let files = 0, unreadable = 0, hits = 0;
  const walk = (dir) => { for (const name of readdirSync(dir)) { const p = `${dir}/${name}`; try { if (statSync(p).isDirectory()) walk(p); else { const b = readFileSync(p); files++; if (needles.some((n) => b.includes(n))) hits++; } } catch { unreadable++; } } };
  walk(app.profile);
  check("test password absent from readable profile files", hits === 0);

  const final = await app.close();
  check("profile deleted on exit", final.profileDeleted && !existsSync(app.profile));
  site.close();
  console.log(JSON.stringify({ results, profileScan: { files, unreadable, hits }, timings: final }, null, 2));
  process.exit(Object.values(results).includes("FAIL") ? 1 : 0);
}
