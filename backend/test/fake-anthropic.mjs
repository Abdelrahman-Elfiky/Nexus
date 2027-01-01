// A LOCAL fake of the Anthropic Messages API streaming protocol. It listens on 127.0.0.1 only, answers from scripts written in the tests,
// records what it was sent, and never forwards anything anywhere.
import http from "node:http";

export const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** A complete streamed message as SSE text. blocks: { type: "text", parts } | { type: "tool_use", id, name, json: [parts] } | { type: "thinking", text, signature } */
export function message({ blocks = [], stop = "end_turn", usage = { input: 10, output: 5 }, id = "msg_fake" } = {}) {
  let out = sse("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", content: [], model: "fake", stop_reason: null, usage: { input_tokens: usage.input, output_tokens: 1 } } });
  out += sse("ping", { type: "ping" });
  blocks.forEach((b, index) => {
    if (b.type === "text") {
      out += sse("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      for (const t of b.parts) out += sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: t } });
    } else if (b.type === "tool_use") {
      out += sse("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      for (const j of b.json) out += sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: j } });
    } else if (b.type === "thinking") {
      out += sse("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } });
      out += sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: b.text } });
      out += sse("content_block_delta", { type: "content_block_delta", index, delta: { type: "signature_delta", signature: b.signature } });
    }
    out += sse("content_block_stop", { type: "content_block_stop", index });
  });
  out += sse("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output } });
  return out + sse("message_stop", { type: "message_stop" });
}
export const text = (...parts) => ({ type: "text", parts });
export const toolUse = (id, name, ...json) => ({ type: "tool_use", id, name, json: json.length ? json : ["{}"] });

export async function startFake() {
  const requests = [];
  let handler = (_rec, res) => respond(res, message({ blocks: [text("ok")] }));
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not JSON */ }
      const rec = { method: req.method, url: req.url, headers: req.headers, body, closed: false };
      requests.push(rec); res.on("close", () => { rec.closed = true; });
      Promise.resolve(handler(rec, res, requests.length)).catch(() => { try { res.destroy(); } catch { /* gone */ } });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, set(h) { handler = h; }, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
export function respond(res, body, { status = 200, headers = {} } = {}) {
  res.writeHead(status, { "content-type": "text/event-stream", "cache-control": "no-store", ...headers });
  res.end(body);
}
/** Write chunks with a delay between them; the caller decides when (or whether) to end. */
export async function trickle(res, chunks, ms) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const c of chunks) { if (res.destroyed) return; res.write(c); await new Promise((r) => setTimeout(r, ms)); }
}
