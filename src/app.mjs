// The resource server: OAuth protected resource metadata, the MCP endpoint and a small read API.
// Clerk is the authorization server. This process issues no tokens.
import http from "node:http";
import { dirname, join } from "node:path";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { isSessionToken } from "./auth.mjs";
import { admit, allowed, allowedChat, allowedDestination, allowedSession, NEEDS } from "./authz.mjs";
import { CONV_ID, ConversationStore, cleanText } from "./conversations.mjs";
import { providerStatus } from "./provider.mjs";
import { TurnRunner, Presence } from "./turn.mjs";
import { createToolBridge } from "./bridge.mjs";
import { SCOPE_READ, SCOPES } from "./config.mjs";
import { ID, devLoopbackAllowed } from "./destinations.mjs";
import { TICKET, ViewerTickets, framePlan, viewerHeaders, viewerPage } from "./viewer.mjs";
import { COMMAND_ID, SessionHub, TAB_ID } from "./sessions.mjs";
import { runDashboard } from "./data.mjs";
import { serveWeb } from "./static.mjs";
import { listSources } from "./sources.mjs";
import { buildServer } from "./tools.mjs";
import { clientLabel, toolLabel } from "./log-safe.mjs";
import { createConsent } from "./consent.mjs";
import { hasSecret } from "./content.mjs";
import { createCommit, createVerifiedCommit, createMembershipWatch, MEMBERSHIP_TIMEOUT_MS } from "./commit.mjs";
import { createBoundedLookup } from "./membership-wait.mjs";

const MAX_BODY = 128 * 1024;

export function createApp({ verify, verifySession = verify, publishableKey = "", isMember: lookupMembership, store, issuer, resource, log = (_event, _fields) => {}, hub = new SessionHub(), tickets = new ViewerTickets(), devLoopback = false, env = process.env, chats = new ConversationStore(join(dirname(store.path), "conversations.json")), provider = null, chatToolsFor = undefined, turnTimeoutMs = 120000, streamBeatMs = 10000, sessionGraceMs = 30000, membershipTimeoutMs = undefined, membershipFreshMs = undefined, membershipWatchMs = undefined, releaseBatchMs = undefined, egressDryRun = null, instanceLock = null, providerIdentity = null, requestMembershipTimeoutMs = MEMBERSHIP_TIMEOUT_MS, consent = createConsent({ store, lock: instanceLock, providerIdentity }) }) {
  hub.setLog(log);
  // Every authoritative membership answer, wherever it was asked, also ends the grants it shows to be void.
  const watch = createMembershipWatch();
  const isMember = async (userId, orgId, options) => { const answer = await lookupMembership(userId, orgId, options); watch.note(userId, orgId, answer); consent.membership(userId, orgId, answer); return answer; };
  // No request waits without limit for that answer (membership-wait.mjs): /mcp, /api, the viewer and the lookups the chat engine
  // makes. A late answer can still END a grant, never give one.
  const lookups = createBoundedLookup({ lookup: isMember, timeoutMs: requestMembershipTimeoutMs, log });
  const background = lookups.forRequest(null);
  // Whatever was streaming when the last process ended can no longer be: say so, honestly.
  chats.markInterrupted();
  // The tools a conversation's provider may ask for: the real ones, re-authorized at every call, acting on the bound tab only.
  const toolsFor = chatToolsFor ?? ((actor, conversationId) => createToolBridge({ actor, store, hub, tabId: () => chats.get(conversationId)?.tabId ?? null,
    recheck: async () => { const a = await admit(actor, { store, isMember: background }); return a.ok ? a.actor : null; } }));
  const presence = new Presence();
  const turns = new TurnRunner({ chats, provider, toolsFor, timeoutMs: turnTimeoutMs, presence, graceMs: sessionGraceMs, log,
    store, membership: (actor) => background(actor.userId, actor.orgId), lookupTimeoutMs: membershipTimeoutMs, freshMs: membershipFreshMs, watchMs: membershipWatchMs, batchMs: releaseBatchMs });
  consent.onChange(() => turns.recheck()); // a revoked or replaced grant stops its running replies at once
  const streamsOf = new Map();
  const sendTimes = new Map();
  const origin = new URL(resource).origin;
  // Development-only plain-http loopback destinations. Refused outright (the server will not start) in production or when
  // Nexus itself is not on a loopback address.
  if (devLoopback && !devLoopbackAllowed({ resource, env })) throw new Error("devLoopback is for development on a loopback address only; it cannot be enabled here.");
  const checkOptions = { devLoopback };
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(body)); };
  const challenge = (res, status, error, scope = SCOPES.join(" ")) =>
    json(res, status, { error }, { "www-authenticate": `Bearer error="${error}", resource_metadata="${metadataUrl}", scope="${scope}"` });

  const read = async (req) => {
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > MAX_BODY) return null; chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return null; }
  };

  async function handle(req, res) {
    const port = new URL(resource).port;
    if (![`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(req.headers.host)) return json(res, 421, { error: "bad host" });
    const url = new URL(req.url, origin);
    const path = url.pathname;
    // MCP is for programs, never browsers. The web app may only call us from our own origin.
    if (req.headers.origin !== undefined && (path === "/mcp" || req.headers.origin !== `http://${req.headers.host}`)) return json(res, 403, { error: "browser requests are not accepted" });
    if (req.method === "GET" && serveWeb(path, res, { publishableKey, issuer })) return;
    if (req.method === "GET" && path.startsWith("/view/")) return viewer(res, path.slice(6));
    if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource/mcp" || path === "/.well-known/oauth-protected-resource"))
      return json(res, 200, { resource, authorization_servers: [issuer], scopes_supported: SCOPES, bearer_methods_supported: ["header"] });
    if (path !== "/mcp" && !path.startsWith("/api/")) return json(res, 404, { error: "not found" });

    // Browser sessions reach the read-only API and nothing else; /mcp takes OAuth access tokens only.
    const v = await (path.startsWith("/api/") && isSessionToken(req.headers.authorization) ? verifySession : verify)(req.headers.authorization);
    if (!v.ok) { log("refused", { path, reason: v.reason }); return challenge(res, 401, "invalid_token"); }
    const epoch = store.connectionEpoch(v.principal.userId, v.principal.clientId);
    const lookup = lookups.forRequest(res);
    const a = await admit(v.principal, { store, isMember: lookup });
    if (!a.ok) { log("denied", { path, user: v.principal.userId, reason: a.reason }); return json(res, 403, { error: "forbidden" }); }
    let actor = a.actor;
    // Every write this request makes is decided again under the store lock, against the mark read before admission.
    // /mcp asks about membership BEFORE taking the store lock (createVerifiedCommit). /api writes keep the M7 rule of asking again
    // under the lock, so that a removal while waiting for it still stops the write; that wait is now bounded, capped and
    // cancelled when the browser leaves, and the backstop below only matters if the bounded lookup is somehow bypassed.
    const writing = { store, principal: v.principal, epoch, expiresAt: v.expiresAt, log, isMember: lookup };
    const commit = path === "/mcp" ? createVerifiedCommit({ ...writing, watch }) : createCommit({ ...writing, membershipTimeoutMs: requestMembershipTimeoutMs + 500 });
    if (actor.scopes.includes(SCOPE_READ) && !store.isSeeded(actor.userId, actor.orgId)) {
      const seeded = await commit(() => ({ ok: true }), (fresh) => { store.seed(fresh.userId, fresh.orgId); return { ok: true }; });
      if (!seeded.ok) return seeded.reason === "store_unavailable" ? json(res, 503, { error: seeded.reason }) : json(res, 403, { error: "forbidden" });
    }

    if (path.startsWith("/api/")) {
      // The web app's own API: a signed-in browser session only. A program holding an OAuth token is a possible outside recipient
      // and may see data only through /mcp, where consent is enforced.
      if (actor.viaSession !== true) return json(res, 403, { error: "forbidden" });
      const kind = path.split("/")[2];
      if (kind === "destinations" && path.split("/")[4] === "view") return viewTicket(req, res, actor, path.split("/"));
      if (kind === "destinations" || kind === "groups") return registry(req, res, actor, url, kind, commit);
      if (kind === "conversations") return chatRoutes(req, res, actor, url, v.expiresAt, commit);
      if (kind === "consent") return consentRoutes(req, res, actor, url);
      if (kind === "session") return linkRoutes(req, res, actor, url, v.expiresAt);
      if (req.method !== "GET") return json(res, 405, { error: "read only" });
      return api(res, actor, url);
    }

    const external = consent.mcpGuard(actor);
    let body;
    const attempted = []; // tools/call names that passed the scope check and are handed to the MCP handler (dry run, B-5.2.1)
    if (req.method === "POST") {
      const fresh = await readAs(req, res, actor, lookup);
      if (!fresh) return;
      ({ body, actor } = fresh);
      if (body === null) return json(res, 400, { error: "invalid or oversized body" });
      // A missing scope is answered at the HTTP level so that a client can ask the user for more.
      for (const m of [body].flat()) {
        // Only a tool that exists for MCP can ask for more scope; a disabled one is simply not there.
        const need = m?.method === "tools/call" && Object.hasOwn(NEEDS, m.params?.name) && external.offers(m.params.name) ? NEEDS[m.params.name] : undefined;
        if (need && !actor.scopes.includes(need)) return challenge(res, 403, "insufficient_scope", [...new Set([...actor.scopes, need])].join(" "));
        if (m?.method === "tools/call" && m.jsonrpc === "2.0" && (typeof m.id === "string" || typeof m.id === "number")) attempted.push(m.params?.name); // a request, not a notification
        if (m?.method === "tools/call") log("tool", { user: actor.userId, org: actor.orgId, client: clientLabel(actor.clientId) ?? "unknown", tool: toolLabel(m.params?.name) });
      }
    }
    observeAttempts(actor, body, attempted);
    const mcp = createMcpHandler(() => buildServer(actor, store, hub, { external, commit }));
    await toNodeHandler(mcp)(/** @type {any} */ (req), res, body);
  }

  // A body can take as long as its sender likes. Admission is repeated once it has arrived, so that a membership removal,
  // disconnect or role change in between applies to this request. Answers 403 itself and returns null when refused.
  async function readAs(req, res, actor, lookup = lookups.forRequest(res)) {
    const body = await read(req);
    const a = await admit(actor, { store, isMember: lookup });
    if (!a.ok) { log("denied", { path: req.url.split("?")[0], user: actor.userId, reason: a.reason }); json(res, 403, { error: "forbidden" }); return null; }
    return { body, actor: a.actor };
  }

  // A person's own consent. A verified browser session from this very origin only; no MCP tool and no model output reaches this.
  async function consentRoutes(req, res, actor, url) {
    const [, , , sub, ...rest] = url.pathname.split("/");
    if (rest.length || (sub !== undefined && sub !== "revoke")) return json(res, 404, { error: "not_found" });
    if (actor.viaSession !== true) return json(res, 403, { error: "forbidden" });
    const state = () => ({ organizationEnabled: consent.switches.on(actor.orgId), provider: provider ? consent.provider() : null,
      chat: provider ? consent.describe(actor, "chat") : null, mcp: consent.clients(actor).map((clientId) => ({ clientId, ...consent.describe(actor, "mcp", clientId) })) });
    if (req.method === "GET" && sub === undefined) return json(res, 200, state());
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });
    if (req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: "forbidden" });
    if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { error: "unsupported_media_type" });
    const fresh = await readAs(req, res, actor);
    if (!fresh) return;
    const { body } = fresh;
    actor = fresh.actor;
    const allowedKeys = sub === "revoke" ? ["kind", "clientId"] : ["kind", "clientId", "tier", "revision"];
    if (body === null || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => !allowedKeys.includes(k))) return json(res, 400, { error: "invalid" });
    const result = sub === "revoke" ? consent.revoke(actor, body) : consent.grant(actor, body);
    if (!result.ok) {
      const status = { audit_failed: 503, audit_unavailable: 503, unknown_recipient: 404 }[result.reason] ?? 409;
      return json(res, status, { error: result.reason, message: result.reason === "audit_failed"
        ? "Sharing is stopped, but Nexus could not save a record of this revocation. Nothing more will be sent for you until Nexus restarts."
        : "That choice could not be applied.", ...state() });
    }
    return json(res, 200, state());
  }

  // Egress dry run (B-5.2.1, B-5.2.2). OBSERVATION ONLY. A record means "a request-shaped tools/call (jsonrpc 2.0 with an id) passed
  // Nexus's HTTP scope check and was handed to the MCP handler". It does NOT mean the tool ran: the handler can still refuse it,
  // and the SDK rejects a whole body when any message in it is invalid (so a batch holding one malformed message can leave records
  // for its valid-looking siblings). A notification-style tools/call (no id), a message without jsonrpc "2.0", a request refused by
  // the scope check, a batch over 100 messages and a batch containing a non-object (such as a nested array) produce no records.
  // Nothing here can change the response: the whole helper is isolated by try/catch, the observer gets a frozen copy of the
  // identity (not the actor), a non-function option is ignored, and a throwing or rejecting observer is swallowed.
  function observeAttempts(actor, body, names) {
    try {
      if (typeof egressDryRun !== "function" || names.length === 0) return;
      const items = Array.isArray(body) ? body : [body];
      if (items.length > 100 || !items.every((m) => m !== null && typeof m === "object" && !Array.isArray(m))) return;
      const who = Object.freeze({ userId: actor.userId, orgId: actor.orgId, clientId: actor.clientId });
      for (const name of names) {
        try {
          const out = egressDryRun(who, name);
          if (out && typeof out.then === "function") out.then(undefined, () => {});
        } catch { /* one failing observation never stops the next */ }
      }
    } catch { /* never affects the request */ }
  }

  // Read only. Every object goes through the same scope, organization and owner check as the MCP tools.
  function api(res, actor, url) {
    const [, , kind, id, sub, ...rest] = url.pathname.split("/");
    const refuse = (code) => code === "insufficient_scope" ? challenge(res, 403, code) : json(res, code === "not_found" ? 404 : 403, { error: code });
    const tools = { dashboards: ["list_dashboards", "get_dashboard"], workspaces: ["workspace_list", "workspace_get"], sources: ["source_list"] };
    if (rest.length || !Object.hasOwn(tools, kind) || (id !== undefined && (!tools[kind][1] || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) || (sub !== undefined && !(kind === "dashboards" && sub === "data")))
      return json(res, 404, { error: "not_found" });
    const one = (x) => kind === "dashboards" ? store.get(x) : store.workspace(x);
    const gate = allowed(actor, tools[kind][id === undefined ? 0 : 1], id === undefined ? undefined : one(id));
    if (!gate.ok) return refuse(gate.code);
    if (kind === "sources") return json(res, 200, listSources());
    if (id !== undefined) return json(res, 200, sub === "data" ? runDashboard(actor.orgId, one(id).definition, Object.fromEntries(url.searchParams)) : one(id).definition);
    const all = kind === "dashboards" ? store.list() : store.workspaces();
    return json(res, 200, all.filter((d) => allowed(actor, tools[kind][1], d).ok).map((d) => d.definition));
  }

  // Destinations and groups. Reading is for any token with the read scope; writing is for a signed-in browser session only
  // (see allowedDestination). No route here ever opens, fetches or follows an address.
  async function registry(req, res, actor, url, kind, commit) {
    const [, , , id, ...rest] = url.pathname.split("/");
    const action = { GET: id === undefined ? "list" : "read", POST: "create", PUT: "update", DELETE: "delete" }[req.method];
    const collection = action === "list" || action === "create";
    if (rest.length || (id !== undefined && !ID.test(id))) return json(res, 404, { error: "not_found" });
    if (!action || collection !== (id === undefined)) return json(res, 405, { error: "method_not_allowed" });
    const one = kind === "destinations" ? (x) => store.destination(x) : (x) => store.group(x);
    const gate = allowedDestination(actor, action, id === undefined ? undefined : one(id));
    if (!gate.ok) return gate.code === "insufficient_scope" ? challenge(res, 403, gate.code) : json(res, gate.code === "not_found" ? 404 : 403, { error: gate.code });
    if (action === "list") {
      const all = kind === "destinations" ? store.destinations() : store.groups();
      return json(res, 200, all.filter((x) => allowedDestination(actor, "read", x).ok).map((x) => x.definition).sort((a, b) => a.name.localeCompare(b.name)));
    }
    if (action === "read") return json(res, 200, one(id).definition);

    const may = (fresh) => allowedDestination(fresh, action, id === undefined ? undefined : one(id));
    let result;
    if (action === "delete") result = await commit(may, (fresh) => kind === "destinations" ? store.deleteDestination(fresh, id) : store.deleteGroup(fresh, id));
    else {
      // JSON only: a form post from another site cannot be made to look like this.
      if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { error: "unsupported_media_type" });
      const fresh = await readAs(req, res, actor);
      if (!fresh) return;
      const { body } = fresh;
      actor = fresh.actor;
      if (!allowedDestination(actor, action, id === undefined ? undefined : one(id)).ok) return json(res, 403, { error: "forbidden" });
      if (body === null || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "invalid", path: "$", message: "Send a JSON object." });
      const save = kind === "destinations" ? "Destination" : "Group";
      if (action === "create") result = await commit(may, (who) => store[`create${save}`](who, body, checkOptions));
      else {
        const { revision, ...fields } = body;
        if (!Number.isInteger(revision)) return json(res, 400, { error: "invalid", path: "$.revision", message: "Send the revision you read." });
        result = await commit(may, (who) => store[`update${save}`](who, id, revision, fields, checkOptions));
      }
    }
    if (!result.ok) {
      const status = { forbidden: 403, insufficient_scope: 403, store_unavailable: 503, not_found: 404, conflict: 409, duplicate_name: 409, alias_collision: 409, limit: 409 }[result.reason] ?? 400;
      return json(res, status, { error: result.reason, path: result.path, message: result.message });
    }
    log("registry", { user: actor.userId, org: actor.orgId, action: `${action}_${kind === "destinations" ? "destination" : "group"}` });
    return json(res, action === "create" ? 201 : 200, result.value);
  }

  // POST /api/destinations/<id>/view -> a single-use ticket for the viewer page. Browser sessions only (never an OAuth token);
  // the destination must be the caller's own; the address is judged from the store, not from anything the browser sends.
  // The in-Nexus conversation. No route here calls Claude directly: a message is stored, and a turn runs only if a real provider was
  // configured. With none, the message is saved as "not_processed" with an explicit notice, and nothing is sent anywhere.
  async function chatRoutes(req, res, actor, url, expiresAt, commit) {
    const [, , , id, sub, ...rest] = url.pathname.split("/");
    if (rest.length || (id !== undefined && !CONV_ID.test(id)) || (sub !== undefined && !["messages", "cancel", "binding", "events", "approvals"].includes(sub))) return json(res, 404, { error: "not_found" });
    const action = id === undefined ? { GET: "list", POST: "create" }[req.method]
      : sub === undefined ? { GET: "read", DELETE: "delete" }[req.method]
      : sub === "events" ? { GET: "read" }[req.method] : sub === "messages" ? { POST: "send" }[req.method] : sub === "cancel" ? { POST: "cancel" }[req.method] : sub === "approvals" ? { POST: "send" }[req.method] : { PUT: "bind" }[req.method];
    if (!action) return json(res, 405, { error: "method_not_allowed" });
    const doc = id === undefined ? undefined : chats.get(id);
    const gate = allowedChat(actor, action, doc);
    if (!gate.ok) return gate.code === "insufficient_scope" ? challenge(res, 403, gate.code) : json(res, gate.code === "not_found" ? 404 : 403, { error: gate.code });
    const status = providerStatus(provider);
    const view = (c) => ({ id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: c.messages,
      binding: { tabId: c.tabId, state: c.tabId === null ? "none" : hub.hasTab(actor.userId, actor.orgId, c.tabId) ? "connected" : "disconnected" },
      turn: { active: turns.isActive(c.id) }, provider: status });
    if (action === "list") return json(res, 200, { provider: status, conversations: chats.list(actor) });
    if (sub === "events") return chatStream(req, res, actor, id, view, expiresAt);
    if (action === "read") return json(res, 200, view(doc));
    // Every change to a conversation is made under the store lock, after deciding again who is asking and whose it is.
    const change = async (apply) => {
      const r = await commit((fresh) => allowedChat(fresh, action, id === undefined ? undefined : chats.get(id)), apply);
      if (r.reply) return r.reply();
      return json(res, { not_found: 404, store_unavailable: 503 }[r.reason] ?? 403, { error: r.reason });
    };
    const reply = (status, body) => ({ reply: () => json(res, status, typeof body === "function" ? body() : body) });
    if (action === "delete") return change(() => { turns.cancel(id); chats.remove(id); log("chat", { user: actor.userId, org: actor.orgId, action: "delete" }); return reply(200, { ok: true }); });
    if (action === "cancel") return json(res, 200, { cancelled: turns.cancel(id) });
    // JSON only (a form post from another site cannot look like this). A create may have no body at all.
    const hasBody = action !== "create" || Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
    if (hasBody && !/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { error: "unsupported_media_type" });
    let body = {};
    if (hasBody) {
      const fresh = await readAs(req, res, actor);
      if (!fresh) return;
      ({ body, actor } = fresh);
      const again = allowedChat(actor, action, id === undefined ? undefined : chats.get(id));
      if (!again.ok) return json(res, again.code === "not_found" ? 404 : 403, { error: again.code });
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "invalid", message: "Send a JSON object." });
    if (action === "create") {
      return change((fresh) => {
        const r = chats.create(fresh, typeof body.title === "string" ? body.title : "");
        if (!r.ok) return reply(409, { error: r.reason, message: r.message });
        log("chat", { user: actor.userId, org: actor.orgId, action: "create" });
        return reply(201, view(r.value));
      });
    }
    if (action === "bind") {
      return change(() => {
        if (body.tabId !== null && (typeof body.tabId !== "string" || !TAB_ID.test(body.tabId) || !hub.hasTab(actor.userId, actor.orgId, body.tabId))) return reply(409, { error: "tab_not_connected", message: "That tab does not have the Claude link on for you. Turn the link on in that tab first." });
        chats.setBinding(id, body.tabId);
        return reply(200, view(chats.get(id)));
      });
    }
    if (sub === "approvals") {
      // Only the signed-in person, from this origin, can answer a request to open something. There is no other path.
      if (actor.viaSession !== true || req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: "forbidden" });
      if (typeof body.approvalId !== "string" || !["approve", "decline"].includes(body.decision)) return json(res, 400, { error: "invalid" });
      return turns.answer(id, body.approvalId, body.decision === "approve") ? json(res, 200, { ok: true }) : json(res, 409, { error: "not_pending" });
    }
    // send
    return change((who) => send(res, who, id, body, status, view));
  }

  // Runs inside the commit: everything here is synchronous. Answers { reply } like the other conversation changes.
  function send(res, actor, id, body, status, view) {
    const reply = (code, out) => ({ reply: () => json(res, code, out) });
    const text = cleanText(body.text);
    if (!text.ok) return reply(400, { error: text.reason, message: text.message });
    const now = Date.now(), recent = (sendTimes.get(actor.userId) ?? []).filter((t) => now - t < 60000);
    if (recent.length >= 20) return reply(429, { error: "rate_limited", message: "Too many messages in the last minute. Try again shortly." });
    sendTimes.set(actor.userId, [...recent, now]);
    if (turns.isActive(id)) return reply(409, { error: "busy", message: "A reply is still being produced for the previous message." });
    // Without a current grant, or with something that looks like a secret, the message is kept here and never becomes sendable.
    const guard = status.configured ? consent.chatTurn(actor) : null;
    const held = !status.configured ? null : !guard ? { code: "consent_required", message: "Sharing with the AI provider is off, so this message was kept in Nexus and was not sent." }
      : hasSecret(text.text) ? { code: "secret_detected", message: "This message looks like it contains a password or key, so it was not sent." } : null;
    const saved = chats.append(id, { role: "user", text: text.text, status: status.configured && !held ? "saved" : "not_processed" });
    if (!saved.ok) return reply(saved.reason === "limit" ? 409 : 404, { error: saved.reason, message: saved.message });
    log("chat", { user: actor.userId, org: actor.orgId, action: "message" });
    const unsent = !status.configured ? status : held;
    if (unsent) {
      chats.append(id, { role: "system", text: unsent.message, status: "notice", code: unsent.code });
      return reply(201, { processed: false, code: unsent.code, message: unsent.message, conversation: view(chats.get(id)) });
    }
    guard.remember(saved.value.id);
    presence.touch(id);
    const started = turns.start({ actor, conversation: chats.get(id), guard });
    if (!started.ok) return reply(409, { error: started.code, message: started.message });
    return reply(202, { processed: "pending", conversation: view(chats.get(id)) });
  }

  // Live updates for ONE conversation of the caller, as newline-delimited JSON. A snapshot first, then upserts by message id (so a
  // reconnect or a repeated event can never duplicate a message). The stream ends at the session token's expiry (the page reconnects
  // with a fresh one), when the conversation is deleted, or when the person is no longer admitted (checked every 20 s).
  function chatStream(req, res, actor, id, view, expiresAt) {
    const open = streamsOf.get(actor.userId) ?? 0;
    if (open >= 8) return json(res, 429, { error: "too_many_streams" });
    const closeAt = Math.min((expiresAt ?? 0) * 1000 - 1500, Date.now() + 55000);
    if (closeAt < Date.now() + 1000) return challenge(res, 401, "invalid_token");
    streamsOf.set(actor.userId, open + 1);
    const release = presence.open(id);
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-accel-buffering": "no" });
    req.socket.setTimeout(0);
    let ended = false;
    const send = (o) => { if (!ended) res.write(JSON.stringify(o) + "\n"); };
    const bindingOf = () => { const c = chats.get(id); return c ? { tabId: c.tabId, state: c.tabId === null ? "none" : hub.hasTab(actor.userId, actor.orgId, c.tabId) ? "connected" : "disconnected" } : null; };
    const end = (reason) => { if (ended) return; if (reason) send({ type: "closed", reason }); ended = true; release(); clearTimeout(closer); clearInterval(beat); stop(); streamsOf.set(actor.userId, Math.max(0, (streamsOf.get(actor.userId) ?? 1) - 1)); res.end(); };
    // Subscribe BEFORE the snapshot: anything that happens in between arrives as an upsert, never as a gap.
    const stop = chats.subscribe(id, (e) => {
      if (e.type === "closed") return end(e.reason);
      if (e.type === "message") return send({ type: "message", message: e.message });
      if (e.type === "turn") return send({ type: "turn", active: e.active });
      if (e.type === "binding") return send({ type: "binding", binding: bindingOf() });
    });
    send({ type: "snapshot", conversation: view(chats.get(id)) });
    const closer = setTimeout(() => end("renew"), Math.max(0, closeAt - Date.now()));
    let n = 0;
    const beat = setInterval(async () => {
      send({ type: "ping" });
      if (++n % 2 === 0 || streamBeatMs < 1000) { const a = await admit(actor, { store, isMember: lookups.forRequest(res) }).catch(() => ({ ok: false })); if (!a.ok) end("not_authorized"); }
    }, streamBeatMs);
    req.on("close", () => end());
  }

  async function viewTicket(req, res, actor, parts) {
    if (parts.length !== 5 || !ID.test(parts[3] ?? "")) return json(res, 404, { error: "not_found" });
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });
    if (actor.viaSession !== true) return json(res, 403, { error: "forbidden" });
    const destination = store.destination(parts[3]);
    const gate = allowedDestination(actor, "read", destination);
    if (!gate.ok) return gate.code === "insufficient_scope" ? challenge(res, 403, gate.code) : json(res, gate.code === "not_found" ? 404 : 403, { error: gate.code });
    const plan = framePlan({ destination, userId: actor.userId, orgId: actor.orgId, nexusOrigin: origin, devLoopback });
    if (!plan.ok) return json(res, plan.code === "not_found" ? 404 : 422, { error: plan.code });
    const made = tickets.issue({ userId: actor.userId, orgId: actor.orgId, destinationId: destination.id, clientId: actor.clientId, epoch: store.connectionEpoch(actor.userId, actor.clientId) });
    if (!made.ok) return json(res, 429, { error: made.code });
    log("view", { user: actor.userId, org: actor.orgId, event: "ticket_issued", destinationId: destination.id });
    return json(res, 200, { src: `/view/${made.ticket}`, expiresInSeconds: 30 });
  }

  // GET /view/<ticket>: the page that frames ONE destination. The ticket is the authorization (single use, short, bound), so
  // everything it names is checked again here against the store and Clerk membership.
  async function viewer(res, ticket) {
    const plain = (status) => { res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; frame-ancestors 'self'", "x-frame-options": "SAMEORIGIN" }); res.end(status === 404 ? "This view link is not valid any more. Reload the page in Nexus." : "This destination cannot be shown here."); };
    if (!TICKET.test(ticket)) return plain(404);
    const t = tickets.take(ticket);
    if (!t) return plain(404);
    let member = false;
    try { member = await lookups.forRequest(res)(t.userId, t.orgId); } catch { /* treated as not a member */ }
    if (!member) return plain(404);
    // A link issued before a disconnect is dead, also after a later reconnect.
    if (store.isRevoked(t.userId, t.clientId) || store.connectionEpoch(t.userId, t.clientId) !== t.epoch) return plain(404);
    const plan = framePlan({ destination: store.destination(t.destinationId), userId: t.userId, orgId: t.orgId, nexusOrigin: origin, devLoopback });
    if (!plan.ok) return plain(plan.code === "not_found" ? 404 : 422);
    log("view", { user: t.userId, org: t.orgId, event: "viewer_served", destinationId: t.destinationId });
    res.writeHead(200, viewerHeaders(plan.origin));
    res.end(viewerPage(plan));
  }

  // The browser side of the Claude link. Session tokens only (see allowedSession). Turning the link on is the stream itself:
  // a tab that never opens it is never known to the server, so it can never be sent anything.
  async function linkRoutes(req, res, actor, url, expiresAt) {
    const gate = allowedSession(actor);
    if (!gate.ok) return gate.code === "insufficient_scope" ? challenge(res, 403, gate.code) : json(res, 403, { error: gate.code });
    const [, , , a, b, c, ...rest] = url.pathname.split("/");
    const who = (tabId) => ({ userId: actor.userId, orgId: actor.orgId, tabId });
    const jsonBody = async () => {
      if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) { json(res, 415, { error: "unsupported_media_type" }); return null; }
      const fresh = await readAs(req, res, actor);
      if (!fresh) return null;
      const { body } = fresh;
      if (!allowedSession(fresh.actor).ok) { json(res, 403, { error: "forbidden" }); return null; }
      if (body === null || typeof body !== "object" || Array.isArray(body) || typeof body.tabId !== "string" || !TAB_ID.test(body.tabId)) { json(res, 400, { error: "invalid" }); return null; }
      return body;
    };

    if (req.method === "GET" && a === "events" && b === undefined) {
      const tabId = url.searchParams.get("tab") ?? "";
      if (!TAB_ID.test(tabId)) return json(res, 400, { error: "invalid" });
      // A browser session token lives about a minute. The stream ends before it does and the tab reconnects with a fresh one.
      const closeAt = Math.min((expiresAt ?? 0) * 1000 - 1500, Date.now() + 55000);
      if (closeAt < Date.now() + 1000) return challenge(res, 401, "invalid_token");
      res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-accel-buffering": "no" });
      const stream = { send: (o) => res.write(JSON.stringify(o) + "\n"), end: () => res.end() };
      const link = hub.connect(who(tabId), stream, { closeAt });
      if (!link.ok) { res.end(JSON.stringify({ type: "refused", code: link.code }) + "\n"); return; }
      req.socket.setTimeout(0);
      // Same boundary as a conversation stream: a person who is no longer admitted loses the link at the next re-check.
      const beat = setInterval(async () => {
        const a = await admit(actor, { store, isMember: lookups.forRequest(res) }).catch(() => ({ ok: false }));
        if (!a.ok || !allowedSession(a.actor).ok) { clearInterval(beat); hub.disconnect(who(tabId)); }
      }, streamBeatMs);
      res.on("close", () => { clearInterval(beat); link.detach(); });
      return;
    }
    if (req.method === "POST" && a === "state" && b === undefined) {
      const body = await jsonBody(); if (!body) return;
      return hub.update(who(body.tabId), { visible: body.visible, view: body.view }) ? json(res, 200, { ok: true, tabs: hub.status(actor.userId, actor.orgId).tabs }) : json(res, 409, { error: "not_connected" });
    }
    if (req.method === "POST" && a === "disconnect" && b === undefined) {
      const body = await jsonBody(); if (!body) return;
      hub.disconnect(who(body.tabId));
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && a === "commands" && c === "ack" && rest.length === 0 && typeof b === "string" && COMMAND_ID.test(b)) {
      const body = await jsonBody(); if (!body) return;
      const r = hub.ack(who(body.tabId), b, body);
      return r.ok ? json(res, 200, { ok: true }) : json(res, r.status, { error: { 404: "not_found", 409: "already_answered", 410: "expired" }[r.status] });
    }
    return json(res, 404, { error: "not_found" });
  }

  const handler = (req, res) => handle(req, res).catch((e) => { log("error", { name: e?.name }); if (!res.headersSent) json(res, 500, { error: "internal" }); else res.end(); });
  handler.hub = hub;
  handler.membershipLookups = lookups.stats;
  return handler;
}

/** Loopback only, both address families, so that "localhost" reaches it whichever one a client picks. */
export async function listen(handler, port) {
  const servers = [];
  for (const host of ["127.0.0.1", "::1"]) {
    const s = http.createServer(handler);
    await new Promise((resolve, reject) => { s.once("error", reject); s.listen(port, host, () => resolve(undefined)); });
    servers.push(s);
  }
  return () => Promise.all(servers.map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
}
