// TEST LAUNCHER — a real Nexus server (real Clerk sign-in, real membership and role checks, the real tool bridge) whose conversation
// answers with a TEST-ONLY provider. The provider is NOT Claude and NOT an AI: it understands exactly three phrases, makes no network
// call, and labels everything it writes "TEST PROVIDER — NOT CLAUDE". It exists to exercise the conversation, tool bridge, bound-tab
// navigation and live updates in a real browser without any AI service.
//
//   $env:NEXUS_TEST_LAUNCHER = "1"; node scripts\test-launcher.mjs        (port 8795, 127.0.0.1 only, stops itself after 2 hours)
//
// Boundaries (enforced here and by test/test-launcher.test.mjs):
//   * its own data folder, `.state-test-launcher\`. There is no option to use any other store, and it never reads or writes `data\`;
//   * its own port; it never touches a process on another port; it opens no browser and starts no sign-in;
//   * refuses to start in production, without NEXUS_TEST_LAUNCHER=1, with any command-line argument, or while any AI-provider
//     credential variable is set (the variable's NAME is reported, never its value).
import http from "node:http";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const TEST_PORT = 8795;
export const HOST = "127.0.0.1";
export const STATE_DIR = join(ROOT, ".state-test-launcher") + sep;
const DATA_DIR = join(ROOT, "data");
export const MAX_RUNTIME_MS = 2 * 60 * 60 * 1000;
export const LABEL = "TEST PROVIDER — NOT CLAUDE";
export const GRAMMAR = Object.freeze(["list destinations", "open <name>", "status"]);

// ---- startup refusals ----
const AI_EXACT = new Set(["GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "AWS_BEARER_TOKEN_BEDROCK", "HF_TOKEN", "HUGGINGFACE_API_KEY", "REPLICATE_API_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]);
const AI_PREFIX = ["ANTHROPIC_", "OPENAI_", "AZURE_OPENAI_", "GEMINI_", "MISTRAL_", "COHERE_", "GROQ_", "XAI_", "OPENROUTER_", "DEEPSEEK_", "PERPLEXITY_", "TOGETHER_", "FIREWORKS_", "CLAUDE_CODE_USE_"];
/** Why this process must not start. Environment variable NAMES only; values are never read into a message. */
export function startupRefusals({ env, argv = [] }) {
  const why = [];
  if (String(env.NODE_ENV ?? "").toLowerCase() === "production") why.push("NODE_ENV is production: the test launcher never runs in production");
  if (env.NEXUS_TEST_LAUNCHER !== "1") why.push("NEXUS_TEST_LAUNCHER=1 is not set: the test launcher must be asked for explicitly");
  if (argv.length) why.push("no command-line arguments are accepted (there is no option to change the store, port or provider)");
  for (const name of Object.keys(env)) {
    const up = name.toUpperCase();
    if (env[name] && (AI_EXACT.has(up) || AI_PREFIX.some((p) => up.startsWith(p)))) why.push(`an AI-provider credential variable is set: ${name} (unset it; the test launcher must never be able to reach an AI service)`);
  }
  return why;
}

// ---- the test provider ----
const norm = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const say = (t) => ({ type: "text_delta", text: `[${LABEL}] ${t}` });
/** Exact name or alias first; only if none, a name or alias that contains the query. Each step must give exactly one destination. */
export function matchDestination(list, query) {
  const q = norm(query);
  if (!q) return { kind: "none" };
  const names = (d) => [d.name, ...(Array.isArray(d.aliases) ? d.aliases : [])].map(norm).filter(Boolean);
  const uniq = (xs) => [...new Map(xs.map((d) => [d.id, d])).values()];
  for (const hit of [uniq(list.filter((d) => names(d).includes(q))), q.length >= 2 ? uniq(list.filter((d) => names(d).some((n) => n.includes(q)))) : []]) {
    if (hit.length === 1) return { kind: "one", destination: hit[0] };
    if (hit.length > 1) return { kind: "many", destinations: hit };
  }
  return { kind: "none" };
}

export function createTestProvider() {
  return {
    name: "test-launcher", test: true,
    async *send({ messages, tools, signal }) {
      const last = [...messages].reverse().find((m) => m.role === "user")?.text ?? "";
      const text = String(last).trim().slice(0, 200);
      const has = (n) => tools.some((t) => t.name === n);
      const help = `I am a test stand-in, not an AI. I only understand: ${GRAMMAR.map((g) => `"${g}"`).join(", ")}.`;
      if (norm(text) === "list destinations") {
        if (!has("destination_list")) { yield say("That tool is not available to you."); return yield { type: "done" }; }
        const r = yield { type: "tool_call", id: "list", name: "destination_list", args: {} };
        yield say(!r.ok ? `The list could not be read (${r.error}).` : r.value.length ? `Your destinations (${r.value.length}): ${r.value.slice(0, 20).map((d) => d.name).join(", ")}.` : "You have no destinations registered in this test environment.");
      } else if (norm(text) === "status") {
        if (!has("nexus_status")) { yield say("That tool is not available to you."); return yield { type: "done" }; }
        const r = yield { type: "tool_call", id: "status", name: "nexus_status", args: {} };
        yield say(!r.ok ? `The status could not be read (${r.error}).` : r.value.connected ? "The browser tab bound to this conversation is connected." : r.value.bound ? "A tab is bound to this conversation but it is not connected." : "No browser tab is bound to this conversation.");
      } else if (/^open\s+\S/i.test(text)) {
        const query = text.replace(/^open\s+/i, "").replace(/^["“'‘](.*)["”'’]$/, "$1");
        if (!has("destination_list") || !has("destination_open")) { yield say("That tool is not available to you."); return yield { type: "done" }; }
        const r = yield { type: "tool_call", id: "list", name: "destination_list", args: {} };
        if (!r.ok) yield say(`The list could not be read (${r.error}).`);
        else {
          const m = matchDestination(r.value, query);
          if (m.kind === "none") yield say(`No destination of yours matches "${query.slice(0, 60)}". Nothing was opened. Say "list destinations" to see them.`);
          else if (m.kind === "many") yield say(`More than one destination matches "${query.slice(0, 60)}": ${m.destinations.slice(0, 10).map((d) => d.name).join(", ")}. Nothing was opened. Please say "open" and the full name of one.`);
          else {
            const o = yield { type: "tool_call", id: "open", name: "destination_open", args: { destinationId: m.destination.id } };
            yield say(o.ok ? `Asked the bound tab to open "${m.destination.name}" (frame: ${o.value?.frame ?? "no report"}). Nexus cannot see inside the site, so this does not confirm its content.`
              : o.outcomeUnknown ? `It is not known whether "${m.destination.name}" opened (${o.error}). I will not try again; please look at the tab.`
              : `Could not open "${m.destination.name}" (${o.error}).`);
          }
        }
      } else yield say(help);
      if (!signal?.aborted) yield { type: "done" };
    },
  };
}

// ---- launching ----
/** The only place the launcher may keep data. Anything outside it, and `data\`, is refused. */
export function assertIsolatedDir(dir) {
  const d = resolve(dir), base = resolve(STATE_DIR);
  if (d !== base && !d.startsWith(base + sep)) throw new Error("the test launcher may only use its own .state-test-launcher folder");
  if (d === resolve(DATA_DIR) || d.startsWith(resolve(DATA_DIR) + sep)) throw new Error("the test launcher never uses the development data folder");
  return d;
}

/**
 * Starts the server and returns { close, port }. Real verification functions are passed in (see main); nothing here can create an
 * identity. `avoidPort` is the port of the normal Nexus server, which is never used.
 */
export async function launch({ cfg, verify, verifySession, isMember, avoidPort, port = TEST_PORT, dir = STATE_DIR, maxRuntimeMs = MAX_RUNTIME_MS, onExit = () => {}, env = process.env, log = () => {} }) {
  const why = startupRefusals({ env, argv: [] });
  if (why.length) throw new Error(why.join("; "));
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === avoidPort) throw new Error("the test launcher needs its own port, different from the normal Nexus server's");
  const folder = assertIsolatedDir(dir);
  const [{ createApp }, { SessionHub }, { Store }, { createConsent }, { acquireInstanceLock }] = await Promise.all([import("../src/app.mjs"), import("../src/sessions.mjs"), import("../src/store.mjs"), import("../src/consent.mjs"), import("../src/instance-lock.mjs")]);
  const resource = `http://localhost:${port}/mcp`;
  const hub = new SessionHub();
  const store = new Store(join(folder, "store.json"));
  const lock = await acquireInstanceLock(folder);
  if (!lock.held()) throw new Error("another test launcher is using this folder");
  // Sharing is still off until the person allows it in the page. Only the operator switch is preset, because the "recipient" here
  // is the stand-in above, which makes no network call.
  const consent = createConsent({ store, lock, providerIdentity: { vendor: "TEST PROVIDER - NOT CLAUDE", endpoint: "none (no network)", model: "none", account: "none", configVersion: "1" },
    switches: { stamp: () => "test-launcher", on: () => true } });
  // This launcher has its own empty store, and a person with no role record only reads. Record the editor role for whoever
  // really signed in here, unless a role was already recorded. This folder is for testing only.
  const signedIn = async (header) => {
    const v = await verifySession(header);
    if (v.ok && v.principal.orgId) store.change((d) => { d.roles[`${v.principal.userId}|${v.principal.orgId}`] ??= "editor"; });
    return v;
  };
  const app = createApp({ verify, verifySession: signedIn, publishableKey: cfg.publishableKey, isMember, store, consent, issuer: cfg.issuer, resource, log, hub,
    provider: createTestProvider(), devLoopback: env.NEXUS_DEV_LOOPBACK === "1" });
  const server = http.createServer(app);
  await new Promise((res, rej) => { server.once("error", (e) => { lock.release().finally(() => rej(e)); }); server.listen(port, HOST, () => res(undefined)); });   // 127.0.0.1 only; if the port is taken this fails and nothing else is touched
  let closed = false, timer;
  const close = async (reason = "closed") => {
    if (closed) return; closed = true; clearTimeout(timer);
    hub.close(); server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await lock.release();
    onExit(reason);
  };
  timer = setTimeout(() => { close("max_runtime"); }, maxRuntimeMs);
  return { close, port, resource, address: server.address().address };
}

async function main() {
  const why = startupRefusals({ env: process.env, argv: process.argv.slice(2) });
  if (why.length) { console.error("Test launcher refused to start:\n - " + why.join("\n - ")); process.exit(2); }
  const [{ loadConfig }, { clerkMembership, createSessionVerifier, createVerifier }, { clerkSecretKey }] = await Promise.all([import("../src/config.mjs"), import("../src/auth.mjs"), import("../src/secret.mjs")]);
  const cfg = loadConfig();
  const resource = `http://localhost:${TEST_PORT}/mcp`;
  const secretKey = clerkSecretKey();
  const log = (event, fields) => console.log(new Date().toISOString(), event, JSON.stringify(fields));
  const run = await launch({ cfg, avoidPort: cfg.port, log,
    verify: createVerifier({ secretKey, publishableKey: cfg.publishableKey, issuer: cfg.issuer, resource }),
    verifySession: createSessionVerifier({ secretKey, issuer: cfg.issuer, origin: new URL(resource).origin }),
    isMember: clerkMembership(secretKey, cfg.publishableKey),
    onExit: (reason) => { console.log(`test launcher stopped (${reason})`); process.exit(0); } });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => run.close(sig));
  console.log(`TEST LAUNCHER (provider: ${LABEL}) listening on http://localhost:${run.port}/app/ — bound to ${run.address} only; data in .state-test-launcher; stops itself after 2 hours. No browser was opened and no sign-in was started.`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error("Test launcher failed:", e?.code === "EADDRINUSE" ? "its port is already in use (nothing else was touched)" : String(e?.message ?? e).slice(0, 200)); process.exit(1); });
