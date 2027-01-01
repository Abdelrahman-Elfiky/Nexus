// A conservative limiter for requests that arrive under the PUBLIC name (a tunnel or proxy). Local requests are never counted.
// Fixed one-minute windows, in memory, per caller: normal Claude traffic (a handful of calls a minute) is far below every limit.
// It is a speed bump, not a defence against a determined flood: see the residual-risk notes in NATIVE-AUTH.md / the security review.
export const DEFAULT_PUBLIC_LIMITS = Object.freeze({
  windowMs: 60_000,
  perCaller: 240,        // any request, per caller per window
  failuresPerCaller: 30, // 401/403/404 answers, per caller per window: stops token and path guessing early
  global: 1200,          // everything under the public name, per window
  maxBody: 128 * 1024,   // declared body size; the phone's CSV upload route has its own larger bound
  maxUploadBody: 2 * 1024 * 1024 + 64 * 1024,
  maxCallers: 5000,      // tracked callers; beyond this the table is reset rather than grown
});

const IP = /^[0-9a-fA-F:.]{3,45}$/;
/** Who is calling. Behind Cloudflare the tunnel's own connection is local, so the edge's `cf-connecting-ip` names the caller. It is only trusted for requests under the public name. */
export const callerOf = (req) => { const h = req.headers["cf-connecting-ip"]; return typeof h === "string" && IP.test(h) ? h : (req.socket.remoteAddress ?? "unknown"); };

export function createPublicGuard(limits = {}, now = () => Date.now()) {
  const L = { ...DEFAULT_PUBLIC_LIMITS, ...limits };
  let windowStart = now(), total = 0;
  let callers = new Map(); // key -> { n, bad }
  const roll = () => { const t = now(); if (t - windowStart >= L.windowMs) { windowStart = t; total = 0; callers = new Map(); } return t; };
  const retryAfter = (t) => Math.max(1, Math.ceil((windowStart + L.windowMs - t) / 1000));
  return {
    /** Before anything else is done with a request under the public name. */
    admit(req, path) {
      const t = roll();
      const declared = req.headers["content-length"];
      if (declared !== undefined) {
        const n = Number(declared), max = path.startsWith("/api/mobile/v1/datasets") ? L.maxUploadBody : L.maxBody;
        if (!Number.isFinite(n) || n < 0 || n > max) return { ok: false, status: 413, error: "request too large" };
      }
      if (total >= L.global) return { ok: false, status: 429, error: "too many requests", retryAfter: retryAfter(t) };
      const key = callerOf(req);
      if (!callers.has(key) && callers.size >= L.maxCallers) callers = new Map();
      const c = callers.get(key) ?? (callers.set(key, { n: 0, bad: 0 }), callers.get(key));
      if (c.n >= L.perCaller || c.bad >= L.failuresPerCaller) return { ok: false, status: 429, error: "too many requests", retryAfter: retryAfter(t) };
      c.n++; total++;
      return { ok: true, key };
    },
    /** After the answer is known: refusals count against the caller. */
    settle(key, status) { if (status === 401 || status === 403 || status === 404) { const c = callers.get(key); if (c) c.bad++; } },
  };
}
