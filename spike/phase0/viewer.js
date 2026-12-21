// Draws frames and returns input. Stores nothing.
const token = location.hash.slice(1);
const headers = { authorization: `Bearer ${token}` };
const $ = (id) => document.getElementById(id);
const canvas = $("screen"), context = canvas.getContext("2d");
let queue = Promise.resolve(), moving = null, sentAt = 0, down = false;
const samples = [];

// Inputs are sent one at a time so that their order is kept.
const send = (event) => {
  if (["down", "up", "key", "text", "wheel", "choose"].includes(event.type)) sentAt = performance.now();
  queue = queue.then(() => fetch("/input", { method: "POST", headers, body: JSON.stringify(event) })).catch(() => {});
};
const point = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

canvas.addEventListener("mousemove", (e) => {
  const waiting = moving;
  moving = { type: "move", ...point(e), down };
  if (!waiting) requestAnimationFrame(() => { send(moving); moving = null; });
});
canvas.addEventListener("mousedown", (e) => { if (e.button) return; e.preventDefault(); canvas.focus(); down = true; send({ type: "down", ...point(e), clicks: e.detail }); });
addEventListener("mouseup", (e) => { if (!down) return; down = false; send({ type: "up", ...point(e), clicks: e.detail }); });
canvas.addEventListener("wheel", (e) => { e.preventDefault(); send({ type: "wheel", ...point(e), dx: e.deltaX, dy: e.deltaY }); }, { passive: false });
canvas.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey) return; // leave browser shortcuts and paste alone
  e.preventDefault();
  if (e.key.length === 1 && e.key !== " ") send({ type: "text", text: e.key });
  else send({ type: "key", key: e.key, shift: e.shiftKey });
});
addEventListener("paste", (e) => { if (document.activeElement === canvas) send({ type: "text", text: e.clipboardData.getData("text/plain") }); });

$("reload").addEventListener("click", () => send({ type: "reload" }));
$("auth").addEventListener("submit", (e) => {
  e.preventDefault();
  // Outside the input queue, so nothing waiting there can hold the sign-in back.
  fetch("/input", { method: "POST", headers, body: JSON.stringify({ type: "auth", username: $("user").value, password: $("pass").value }) }).catch(() => {});
  $("auth").reset();
});
$("choice").addEventListener("change", () => { send({ type: "choose", index: $("choice").selectedIndex }); $("chooser").hidden = true; });
$("choice").addEventListener("keydown", (e) => { if (e.key === "Escape") $("chooser").hidden = true; });

let resizing;
const resize = () => send({ type: "resize", width: $("stage").clientWidth, height: $("stage").clientHeight, scale: devicePixelRatio });
new ResizeObserver(() => { clearTimeout(resizing); resizing = setTimeout(resize, 200); }).observe($("stage"));

async function frame(data) {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/jpeg" }));
  canvas.width = image.width; canvas.height = image.height;
  context.drawImage(image, 0, 0); image.close();
  if (sentAt) {
    samples.push(performance.now() - sentAt); sentAt = 0;
    const sorted = [...samples].sort((a, b) => a - b);
    $("latency").textContent = `input to picture: median ${Math.round(sorted[sorted.length >> 1])} ms (${samples.length} samples)`;
  }
}

async function listen() {
  const res = await fetch("/stream", { headers });
  if (!res.ok) throw new Error();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (buffer + value).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      if (m.type === "frame") await frame(m.data);
      else if (m.type === "state") { $("state").textContent = m.state; $("auth").hidden = m.state !== "sign_in_required"; }
      else if (m.type === "select") {
        $("choice").replaceChildren(...m.options.map((text) => new Option(text)));
        $("choice").selectedIndex = m.index; $("chooser").hidden = false; $("choice").focus();
      }
    }
  }
}
listen().catch(() => {}).finally(() => { $("state").textContent = "disconnected"; });
