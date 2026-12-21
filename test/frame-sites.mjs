// HARMLESS local test websites for the viewer, loopback only. They contain no real data; the Basic-auth password below is
// a made-up test value. Each one stands for a kind of real website:
//   8801 allows framing            8802 refuses with CSP frame-ancestors 'none'     8803 refuses with X-Frame-Options: DENY
//   8804 hostile page that tries to leave its frame, open popups and spoof Nexus    8805 asks for Basic auth (fake credentials)
//   8808 accepts the connection and never answers (a slow or hung site)
//   8806 allows framing only by http://localhost:8790 (the preview's address)       8807 allows framing only by another site
import http from "node:http";

export const FAKE_USER = "tester", FAKE_PASSWORD = "fake-test-password-123";

const page = (title, body, script = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui;margin:0;padding:16px;background:#eef6ff;color:#102}table{border-collapse:collapse}td,th{border:1px solid #89a;padding:4px 10px}
th{cursor:pointer;background:#cde}button{padding:6px 12px}.badge{display:inline-block;background:#102;color:#fff;border-radius:4px;padding:2px 8px}</style></head>
<body><h2>${title} <span class="badge">ORIGINAL SITE · port <span id="port"></span></span></h2>${body}<script>document.getElementById("port").textContent=location.port;${script}</script></body></html>`;

const dashboard = (title) => page(title, `
<p>Filter: <input id="f" placeholder="type to filter rows" size="20"> <button id="count">Clicked 0 times</button> <span title="This is a native tooltip from the original site">hover me</span></p>
<table id="t"><thead><tr><th data-k="0">Brand</th><th data-k="1">Subscribers</th></tr></thead><tbody>
<tr><td>Alpha</td><td>120</td></tr><tr><td>Beta</td><td>45</td></tr><tr><td>Gamma</td><td>300</td></tr><tr><td>Delta</td><td>8</td></tr></tbody></table>
<p id="in">window.top === window: <b id="top"></b></p>`, `
const rows=()=>[...document.querySelectorAll("#t tbody tr")];
document.getElementById("f").addEventListener("input",e=>rows().forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(e.target.value.toLowerCase())));
document.querySelectorAll("th").forEach(th=>th.addEventListener("click",()=>{const k=+th.dataset.k,b=document.querySelector("#t tbody");
  rows().sort((a,c)=>k?a.cells[1].textContent-c.cells[1].textContent:a.cells[0].textContent.localeCompare(c.cells[0].textContent)).forEach(r=>b.append(r));}));
let n=0;document.getElementById("count").addEventListener("click",e=>{e.target.textContent="Clicked "+(++n)+" times";});
document.getElementById("top").textContent=String(window.top===window);`);

const hostile = page("Hostile page (test)", `<p>This page tries to leave its frame. Results (what the browser allowed):</p><pre id="out">running…</pre>
<p><button id="gesture">Try again with a real click</button></p>`, `
const out=document.getElementById("out"), log=(k,v)=>{out.textContent+="\\n"+k+": "+v;};
function attempt(label){
  out.textContent=label;
  try{ top.location.href="http://localhost:8804/hijacked"; log("top.location=","NO ERROR (check the address bar!)"); }catch(e){ log("top.location=","blocked: "+e.name); }
  try{ const w=window.open("http://localhost:8804/popup","_blank"); log("window.open",w?"OPENED A WINDOW":"returned null (blocked)"); }catch(e){ log("window.open","blocked: "+e.name); }
  try{ log("top.document.title", top.document.title); }catch(e){ log("top.document","blocked: "+e.name); }
  try{ log("parent.document", parent.document.title); }catch(e){ log("parent.document","blocked: "+e.name); }
  try{ log("parent.location.href", parent.location.href); }catch(e){ log("parent.location.href","blocked: "+e.name); }
  try{ parent.location.href="http://localhost:8804/hijacked-parent"; log("parent.location=","NO ERROR (check)"); }catch(e){ log("parent.location=","blocked: "+e.name); }
  try{ top.postMessage({source:"nexus-viewer",state:"timeout"},"*"); parent.postMessage({source:"nexus-viewer",state:"timeout"},"*"); log("spoofed state message","sent"); }catch(e){ log("postMessage",e.name); }
  try{ log("alert", typeof alert); }catch(e){}
  try{ log("document.cookie", document.cookie.length+" chars"); }catch(e){ log("cookie","blocked: "+e.name); }
  try{ log("localStorage", typeof localStorage.length); }catch(e){ log("localStorage","blocked: "+e.name); }
}
attempt("automatic attempt on load:");
document.getElementById("gesture").addEventListener("click",()=>attempt("attempt triggered by a real click:"));`);

const send = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers }); res.end(body); };

export function startSites() {
  const defs = {
    8801: (req, res) => send(res, 200, dashboard("Allowed site")),
    8802: (req, res) => send(res, 200, dashboard("CSP-protected site"), { "content-security-policy": "frame-ancestors 'none'" }),
    8803: (req, res) => send(res, 200, dashboard("XFO-protected site"), { "x-frame-options": "DENY" }),
    8804: (req, res) => send(res, req.url === "/hijacked" || req.url === "/hijacked-parent" ? 200 : 200, req.url.startsWith("/hijacked") ? page("HIJACKED: this page replaced Nexus", "<p>If you see this in the Nexus tab, the sandbox failed.</p>") : req.url === "/popup" ? page("POPUP opened", "<p>A popup was allowed.</p>") : hostile),
    8805: (req, res) => {
      const ok = req.headers.authorization === "Basic " + Buffer.from(`${FAKE_USER}:${FAKE_PASSWORD}`).toString("base64");
      if (!ok) return send(res, 401, "Sign-in required.", { "www-authenticate": 'Basic realm="Test only (fake credentials)"' });
      send(res, 200, dashboard("Basic-auth site (fake credentials)"));
    },
    8806: (req, res) => send(res, 200, dashboard("Allows only the Nexus preview origin"), { "content-security-policy": "frame-ancestors http://localhost:8790" }),
    8808: () => { /* never answers */ },
    8807: (req, res) => send(res, 200, dashboard("Allows only another site"), { "content-security-policy": "frame-ancestors https://example.org" }),
  };
  const servers = Object.entries(defs).map(([port, fn]) => http.createServer(fn).listen(Number(port), "127.0.0.1"));
  return () => Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
}
