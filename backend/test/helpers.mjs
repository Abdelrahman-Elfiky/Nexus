// OFFLINE tests: tokens are signed with a key generated here, NOT by Clerk. The Clerk SDK's real verification
// code runs (via jwtKey); only the membership lookup is replaced.
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createApp, listen } from "../src/app.mjs";
import { createSessionVerifier, createVerifier } from "../src/auth.mjs";
import { createCommit } from "../src/commit.mjs";
import { createMobileVerifier, mobileAudience } from "../src/mobile-auth.mjs";
import { createNativeVerifier, combineMobileVerifiers, NATIVE_CLIENT_ID } from "../src/mobile-native-auth.mjs";
import { ROOT, SCOPES } from "../src/config.mjs";
import { createConsent } from "../src/consent.mjs";
import { NEEDS } from "../src/authz.mjs";
import { buildServer } from "../src/tools.mjs";
import { Store } from "../src/store.mjs";

export const keys = () => generateKeyPairSync("rsa", { modulusLength: 3072, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
export const KEY = keys();
export const PK = `pk_test_${Buffer.from("offline-test.clerk.accounts.dev$").toString("base64")}`;
export const ISSUER = "https://offline-test.clerk.accounts.dev";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

export function sign(resource, { user = "user_alice", org = "org_a", scope = SCOPES.join(" "), claims = {}, header = {}, key = KEY.privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: ISSUER, sub: user, aud: resource, org_id: org, scope, client_id: "client_test", iat: now - 5, nbf: now - 5, exp: now + 600, jti: randomBytes(8).toString("hex"), ...claims };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  const input = `${b64({ alg: "RS256", typ: "at+jwt", kid: "test", ...header })}.${b64(payload)}`;
  return `${input}.${createSign("RSA-SHA256").update(input).sign(key).toString("base64url")}`;
}

/** A synthetic membership ID, as the real lookup returns one. */
export const memberId = (user, org) => `orgmem_${user}_${org}`;
export const TEST_IDENTITY = Object.freeze({ vendor: "test-vendor", endpoint: "http://127.0.0.1/fake", model: "test-model-name", account: "test-account", configVersion: "1" });

// TEST FIXTURES ONLY: what an operator and then a person would do, through the real consent service. Nothing in src calls these.
export function enableOrg(consent, org = "org_a") {
  if (!consent.switches.setGlobal(true) || !consent.switches.enableOrg(org, 1)) throw new Error("fixture: switch not enabled");
}
function give(consent, actor, kind, tier) {
  const g = (t) => { const r = consent.grant(actor, { kind, clientId: actor.clientId, tier: t, revision: consent.describe(actor, kind, actor.clientId).revision }); if (!r.ok) throw new Error(`fixture grant refused: ${r.reason}`); };
  g("T0");
  if (tier === "T1" || tier === "T2" || tier === "T3") g("T1");
  if (tier === "T2" || tier === "T3") g("T2");
  if (tier === "T3") g("T3");
}
export function allowChat(consent, user = "user_alice", org = "org_a", tier = "T1") {
  if (!consent.switches.on(org)) enableOrg(consent, org);
  give(consent, { userId: user, orgId: org, clientId: "nexus-web", membershipId: memberId(user, org) }, "chat", tier);
}
export function allowMcp(consent, user = "user_alice", org = "org_a", clientId = "client_test", tier = "T1") {
  if (!consent.switches.on(org)) enableOrg(consent, org);
  consent.mcpGuard({ userId: user, orgId: org, clientId }); // the server has seen this client
  give(consent, { userId: user, orgId: org, clientId, membershipId: memberId(user, org) }, "mcp", tier);
}

/** Write access must be recorded. Records the editor role for these `user|org` pairs where no role is recorded yet. */
export function editors(store, pairs = ["user_alice|org_a", "user_alice|org_b", "user_bob|org_a", "user_bob|org_b", "user_carol|org_a", "u|o"]) {
  store.change((d) => { for (const p of pairs) d.roles[p] ??= "editor"; });
}

export async function start(port, { hub = undefined, devLoopback = false, env = undefined, store: shared = undefined, chat = {}, mobileClientIds = null, nativeAudience = null, nativeWorkspace = null, publicOrigin = null, publicLimits = undefined, fingerprintKey = Buffer.alloc(32, 7) } = {}) {
  const resource = publicOrigin ? `${publicOrigin}/mcp` : `http://localhost:${port}/mcp`;
  const members = new Set(["user_alice|org_a", "user_bob|org_b"]);
  const memberIds = new Map(); // set a key to give a re-added person a new membership ID
  mkdirSync(`${ROOT}.state`, { recursive: true }); // runtime folder, not in Git: tests create it
  const dir = mkdtempSync(`${ROOT}.state/test-`);
  const store = shared ?? new Store(`${dir}/store.json`);
  editors(store);
  const logs = [];
  const verify = createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey });
  // The real consent service with a held instance lock and a FAKE provider identity. Sharing is still off until a test turns it on.
  const consent = createConsent({ store, lock: { held: () => true }, providerIdentity: TEST_IDENTITY });
  const close = await listen(createApp({ fingerprintKey, publicLimits, verify, verifySession: createSessionVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, origin: new URL(resource).origin, jwtKey: KEY.publicKey }), publishableKey: PK, isMember: async (u, o) => members.has(`${u}|${o}`) && (memberIds.get(`${u}|${o}`) ?? memberId(u, o)), store, issuer: ISSUER, resource, ...(hub ? { hub } : {}), ...(devLoopback ? { devLoopback } : {}), ...(env ? { env } : {}), consent, ...chat, ...(mobileClientIds || nativeAudience ? (() => { const oauth = mobileClientIds ? createMobileVerifier({ verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource: mobileAudience(resource), jwtKey: KEY.publicKey }), clientIds: mobileClientIds, store }) : null; const native = nativeAudience ? createNativeVerifier({ secretKey: "sk_test_offline_dummy", issuer: ISSUER, audience: nativeAudience, authorizedParties: ["nexus-mobile-app"], store, jwtKey: KEY.publicKey, workspaceFor: async (u) => nativeWorkspace ? nativeWorkspace(u) : [...members].filter((k) => k.startsWith(u + "|")).map((k) => k.split("|")[1])[0] }) : null; return { mobile: { clientIds: [...(mobileClientIds ?? []), ...(native ? [NATIVE_CLIENT_ID] : [])], audience: mobileAudience(resource), verify: native ? combineMobileVerifiers({ oauth, native, audience: nativeAudience }) : oauth } }; })() : {}), log: (e, f) => { logs.push(JSON.stringify([e, f])); } }), port);
  return { resource, store, members, memberIds, logs, verify, dir, close, consent, hub };
}

export async function rpc(resource, token, method, params = {}) {
  const res = await fetch(resource, { method: "POST", headers: { connection: "close", accept: "application/json, text/event-stream", "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const text = await res.text();
  const body = text.startsWith("{") ? JSON.parse(text) : JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? "{}");
  return { status: res.status, headers: res.headers, body };
}
export async function tool(resource, token, name, args = {}) {
  const r = await rpc(resource, token, "tools/call", { name, arguments: args });
  const c = r.body.result?.content?.[0]?.text;
  const isError = r.body.result?.isError === true || !!r.body.error;
  let value; try { value = isError ? undefined : JSON.parse(c); } catch { value = undefined; }
  return { status: r.status, value, error: isError ? (c ?? r.body.error.message) : undefined };
}

// TEST FIXTURES ONLY. Creates documents straight in the test store, as the owner, so that test setup does not depend on
// the MCP document-write tools. It runs the same validator and ownership fields as the tools (Store.create). It is not
// used by any production code, and the tests that exercise the tools themselves still call them over MCP.
export function seedDashboard(store, { user = "user_alice", org = "org_a" } = {}, definition) {
  store.seed(user, org); // what the first authenticated request does
  const r = store.create({ userId: user, orgId: org }, definition);
  if (!r.ok) throw new Error(`fixture dashboard refused: ${r.reason} ${r.path ?? ""}`);
  return r.value;
}

// TEST FIXTURES ONLY. Runs a tool handler directly, with the same argument schema, scope, membership, disconnect, role and owner
// checks as a request would get. It exists because MCP now offers only the consented navigation-metadata tools: the behavior of
// the other handlers (kept, unavailable to any outside recipient) is still tested. Same shape of answer as `tool()`.
export const directTool = (s, hub) => async (_resource, token, name, args = {}) => {
  await new Promise((r) => setTimeout(r, 30)); // a request over HTTP takes this long: lets a tab that just left be noticed
  const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  const actor = { userId: claims.sub, orgId: claims.org_id, clientId: claims.client_id ?? "unknown", scopes: String(claims.scope ?? "").split(" "), role: s.store.role(claims.sub, claims.org_id) };
  if (!s.members.has(`${actor.userId}|${actor.orgId}`) || s.store.isRevoked(actor.userId, actor.clientId) || (NEEDS[name] && !actor.scopes.includes(NEEDS[name]))) return { status: 403, value: undefined, error: "forbidden" };
  s.store.seed(actor.userId, actor.orgId);
  const registry = new Map();
  const commit = createCommit({ store: s.store, isMember: async (u, o) => s.members.has(`${u}|${o}`), principal: actor, epoch: s.store.connectionEpoch(actor.userId, actor.clientId) });
  buildServer(actor, s.store, hub, { collect: registry, commit });
  const spec = registry.get(name), parsed = spec?.schema.safeParse(args);
  if (!parsed?.success) return { status: 200, value: undefined, error: spec ? `Input validation error: ${parsed.error.message}` : "unknown tool" };
  const r = await spec.handler(parsed.data), text = r.content[0].text;
  return { status: 200, value: r.isError ? undefined : JSON.parse(text), error: r.isError ? text : undefined };
};

/** What the person would press: approves every "may this be opened?" request waiting in a conversation. */
export async function approvePending(resource, token, conversation) {
  for (const m of conversation.messages) {
    if (m.role !== "tool" || m.status !== "running") continue;
    let approvalId; try { approvalId = JSON.parse(m.detail ?? "{}").approvalId; } catch { approvalId = undefined; }
    if (approvalId) await fetch(new URL(`/api/conversations/${conversation.id}/approvals`, resource), { method: "POST", headers: { authorization: `Bearer ${token}`, origin: new URL(resource).origin, "content-type": "application/json" }, body: JSON.stringify({ approvalId, decision: "approve" }) });
  }
}

/** What the turn engine needs besides a provider: the store whose lock guards its writes, and a membership lookup. */
export const runnerDeps = (store) => ({ store, membership: async (a) => memberId(a.userId, a.orgId) });

/** For tests that drive the turn engine itself: a real grant for this actor, with the given conversation's messages written under it. */
export function guardFor(consent, actor, conversation) {
  allowChat(consent, actor.userId, actor.orgId);
  const guard = consent.chatTurn({ ...actor, membershipId: memberId(actor.userId, actor.orgId) });
  for (const m of conversation.messages) guard.remember(m.id);
  return guard;
}

/** The signed-in browser session of the same person an OAuth test token names (the web app's own kind of token). */
export function browserToken(resource, { user = "user_alice", org = "org_a" } = {}) {
  return sign(resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" }, claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: new URL(resource).origin, sid: "sess_test", o: { id: org } } });
}
/** For tests of /api, which takes browser sessions only. Tokens that must be refused anyway (none, junk, no read scope, no organization) pass through unchanged. */
export function asBrowser(resource, token) {
  let c; try { c = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()); } catch { return token; }
  return c.org_id && String(c.scope).includes("nexus:dashboards.read") ? browserToken(resource, { user: c.sub, org: c.org_id }) : token;
}
