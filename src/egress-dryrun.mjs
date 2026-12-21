// B-5.2 / B-5.2.1 / B-5.2.2: OBSERVATION ONLY. Records what the pure egress policy WOULD decide for an MCP tool call. It never
// enforces: the observer returns nothing, and a decision recorded here is not consent and not authorization. Nothing reads these
// records to allow or deny anything, and a record is deliberately shaped so that it cannot pass as a consent record.
//
// Wiring: createApp({ egressDryRun }) calls the observer. src/server.mjs does NOT create one, so the running server records
// nothing until a later, approved stage turns it on. No production sink exists.
//
// Meaning of a record: a request-shaped tools/call that passed Nexus's HTTP scope check and was handed to the MCP handler
// ("attempted"). It does NOT mean the tool ran: the handler can still refuse it, and the SDK rejects a whole body if any message
// in it is invalid. See observeAttempts in app.mjs.
//
// What a record holds (and nothing else): event, ts, tool (only a tool Nexus registers, else null), allow, reason, observedTier,
// user / org (only if well-formed, else null), client (a short hash of the verified client id, never the raw id), policy
// (version), enforced:false. It never holds tool arguments, results, tokens, cookies or any other request value.
//
// WHAT RUNS WHERE. On the request path the observer does only this: check two counters, copy at most three short strings and a
// tool name that matches the fixed table, take Date.now(), and push onto a bounded queue. The policy resolver, the consent resolver
// and the sink all run LATER, from setImmediate, one delivery at a time, so a resolver or a sink can never delay the request that
// triggered it. Because evaluation is deferred, a decision reflects the policy and consent at delivery time, not at request time
// (acceptable for observation; an enforcing stage must decide on the request path and then needs its own design).
//
// Delivery is bounded. Overflow policy: when the queue is full the NEW record is dropped and counted (stats().dropped). An
// asynchronous sink that does not settle within deliverTimeoutMs (at most 60 s) is abandoned and counted as timedOut. At most
// maxAbandoned abandoned deliveries may still be unsettled, after which the sink is suspended (records are dropped and counted)
// until they settle. Queue length and outstanding sink promises are therefore bounded.
//
// CONTRACT FOR RESOLVERS AND SINKS (cannot be enforced in-process):
//   - policy() and consentFor() must be strictly synchronous, in-memory and fast. They are not on the request path, but they run on
//     the same event loop: blocking I/O in them stalls the whole server. Do not read files or sockets there.
//   - A sink that blocks SYNCHRONOUSLY (a blocking write, a busy loop) blocks the event loop while it runs. A timeout cannot
//     interrupt synchronous JavaScript.
//   - A sink must not raise errors from its own timers, streams or callbacks outside the promise it returns. Those escape this
//     module, and an uncaught error can end the process. This module installs no process-level handler and hides no unrelated
//     error. Only a synchronous throw and a rejection of the returned promise are contained.
//   - A sink should keep records access-restricted and short-lived (suggested: days, not months). Records hold pseudonymous user
//     and organization ids.
import { POLICY_VERSION, classify, decide, isId } from "./egress-policy.mjs";
import { clientLabel } from "./log-safe.mjs";

export { clientLabel };

// No consent store exists yet (a later stage), so by default nothing is enabled and nothing has consent: every
// observation is a deny. Tests inject a policy and consent resolver to exercise the allow branch.
const DEFAULT_POLICY = Object.freeze({ version: POLICY_VERSION, globalEnabled: false, orgEnabled: false, ceiling: "T0" });
const MAX_TIMEOUT_MS = 60000;
const short = (v) => (typeof v === "string" && v.length <= 600 ? v : undefined);

/**
 * @param {{ sink: (record: object) => unknown, policy?: () => object, consentFor?: (identity: {userId:string, orgId:string, clientId:string}) => object|null,
 *           maxQueue?: number, deliverTimeoutMs?: number, maxAbandoned?: number }} o
 */
export function createDryRunObserver({ sink, policy = () => DEFAULT_POLICY, consentFor = () => null, maxQueue = 100, deliverTimeoutMs = 5000, maxAbandoned = 8 }) {
  const cap = Number.isInteger(maxQueue) && maxQueue >= 1 ? Math.min(maxQueue, 10000) : 100;
  const wait = Number.isFinite(deliverTimeoutMs) && deliverTimeoutMs >= 1 ? Math.min(deliverTimeoutMs, MAX_TIMEOUT_MS) : 5000;
  const abandonedMax = Number.isInteger(maxAbandoned) && maxAbandoned >= 1 ? Math.min(maxAbandoned, 1000) : 8;
  const queue = [];
  const counts = { delivered: 0, dropped: 0, failed: 0, timedOut: 0 };
  let abandoned = 0;
  let busy = false;
  let scheduled = false;
  const idle = [];

  const settleIdle = () => { if (!busy && queue.length === 0) for (const f of idle.splice(0)) f(); };

  /** Runs at delivery time, never on the request path. Never throws. */
  function build(item) {
    const identity = { userId: item.userId, orgId: item.orgId, clientId: item.clientId };
    let verdict;
    try {
      // Consent and policy come from the server's own resolvers, keyed by the verified identity, never from the call.
      verdict = decide({ identity, tool: item.tool, policy: policy(), consent: consentFor({ ...identity }) });
    } catch {
      verdict = { allow: false, reason: "dry_run_error" };
    }
    return Object.freeze({
      event: "mcp_egress_dry_run",
      ts: new Date(item.at).toISOString(),
      tool: item.tool ?? null,
      allow: verdict.allow === true,
      reason: String(verdict.reason).slice(0, 40),
      observedTier: verdict.tier ?? null,
      // Deliberately NOT named userId/orgId/clientId/tier/policyVersion: a record must never pass for a consent record.
      user: isId(identity.userId) ? identity.userId : null,
      org: isId(identity.orgId) ? identity.orgId : null,
      client: clientLabel(identity.clientId),
      policy: POLICY_VERSION,
      enforced: false,
    });
  }

  function pump() {
    scheduled = false;
    if (busy) return;
    if (queue.length === 0) return settleIdle();
    if (abandoned >= abandonedMax) { // suspended: shed what is queued, keep memory bounded
      counts.dropped += queue.length; queue.length = 0; return settleIdle();
    }
    const item = queue.shift();
    busy = true;
    // `then` is read exactly once, inside the try: a getter or Proxy that throws is a failed delivery, not an uncaught exception.
    let out, then;
    try { out = sink(build(item)); then = out ? out.then : undefined; } catch { counts.failed++; busy = false; return next(); }
    if (typeof then !== "function") { counts.delivered++; busy = false; return next(); }
    // Per-delivery guard: whatever the thenable does (settle twice, settle then throw), this delivery is accounted exactly once,
    // and an abandoned delivery gives its slot back exactly once.
    let settled = false; let timedOut = false; let timer;
    const settle = (ok) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (timedOut) { abandoned = Math.max(0, abandoned - 1); return; } // late settlement of an abandoned delivery
      if (ok) counts.delivered++; else counts.failed++;
      busy = false; next();
    };
    timer = setTimeout(() => {
      if (settled || timedOut) return;
      timedOut = true; counts.timedOut++; abandoned++; busy = false; next();
    }, wait);
    timer.unref?.(); // a pending timer must not keep the process alive; the immediate below must (it carries the records)
    try { then.call(out, () => settle(true), () => settle(false)); } catch { settle(false); }
  }
  function next() { if (queue.length) schedule(); else settleIdle(); }
  function schedule() { if (scheduled) return; scheduled = true; setImmediate(pump); }

  function observe(actor, toolName) {
    try {
      if (queue.length >= cap || abandoned >= abandonedMax) { counts.dropped++; return; } // before any other work
      queue.push({ at: Date.now(), tool: classify(toolName) !== undefined ? toolName : undefined, userId: short(actor?.userId), orgId: short(actor?.orgId), clientId: short(actor?.clientId) });
      schedule();
    } catch {
      counts.failed++; // observation must never affect the request
    }
  }
  /** Counters and sizes for observation. A fresh object each time; contains no record data. */
  observe.stats = () => ({ ...counts, queued: queue.length, abandoned, suspended: abandoned >= abandonedMax, maxQueue: cap });
  /** Resolves when the queue is empty and nothing is being delivered (for tests and orderly shutdown). */
  observe.flush = () => new Promise((resolve) => { if (!busy && queue.length === 0) resolve(); else idle.push(resolve); });
  return observe;
}
