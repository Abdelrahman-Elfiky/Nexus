// The MCP tools. They only read and write declarative dashboard documents: no code is ever executed.
import { APP_MIME, APP_URI, appHtml, appResourceMeta, appToolMeta } from "./app-view.mjs";
import { CONNECTOR, CONNECT_PATH, serverIcons, toolAnnotations, toolTitle } from "./connector-meta.mjs";
import { McpServer } from "@modelcontextprotocol/server";
import { TOOL_REGISTRY, RESOURCE_ARGUMENTS, registryByName } from "./tool-registry.mjs";
import { z } from "zod";
import { allowed, allowedDestination } from "./authz.mjs";
import { MESSAGES } from "./sessions.mjs";
import { runBinding } from "./data.mjs";
import { sampleDashboard, SCHEMAS } from "./dashboards.mjs";
import { listSources, table } from "./sources.mjs";
import { ID } from "./destinations.mjs";

const out = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
// What a newly connected customer reads (through Claude) until they approve this connection on their phone. Says what to do; reveals nothing about the account.
export const NEEDS_APPROVAL = "Sharing with Claude is turned off for this workspace, so nothing was shared. In the Nexus app open Account, then Claude connection, turn on sharing with Claude and allow this connection. Then ask Claude again.";
const no = (code, path, message) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: code, ...(path ? { path } : {}), ...(message ? { message } : {}) }) }] });
const saved = (r) => (r.ok ? out(r.value) : no(r.reason, r.path, r.message));
/**
 * What the engine would get wrong or hide in a source_query: it is checked here, never rewritten.
 * Unknown fields are left to the engine. Returns { path, message } or undefined.
 */
function queryProblem(fields, { filter = [], groupBy = [], aggregates = [] }) {
  const types = new Map(fields.map((f) => [f.name, f.type]));
  const outputs = new Set(groupBy);
  for (const [i, a] of aggregates.entries()) {
    if (outputs.has(a.as)) return { path: `$.aggregates[${i}].as`, message: "output name is already used by a groupBy field or another aggregate" };
    outputs.add(a.as);
  }
  for (const [i, { field, op, value }] of filter.entries()) {
    const bad = (message) => ({ path: `$.filter[${i}].value`, message });
    if (op === "in") {
      if (!Array.isArray(value)) return bad("in needs a list of values");
    } else if (Array.isArray(value)) return bad(`${op} needs a single value`);
    const type = types.get(field);
    if (type === undefined) continue;
    const ordering = ["lt", "lte", "gt", "gte"].includes(op);
    if (op === "contains" && type !== "string") return bad("contains needs a string field");
    if (ordering && type === "boolean") return bad(`${op} cannot be used on a boolean field`);
    const fits = (v) =>
      type === "integer" || type === "number" ? typeof v === "number"
      : type === "datetime" ? (typeof v === "string" && !Number.isNaN(Date.parse(v))) || (ordering && typeof v === "number")
      : typeof v === type;
    if (![value].flat().every(fits)) return bad(`the value does not match the ${type} field`);
  }
  return undefined;
}
const EXAMPLE = JSON.stringify(sampleDashboard("ignored", "My dashboard", "Some **Markdown** text."));
const proposal = z.record(z.string(), z.unknown()).describe("A complete Nexus dashboard document (NDS v2), as described by the document schema. It is not saved until the customer approves it in the Nexus mobile app. Data bindings may reference only data sources the customer has, or files sent with this proposal. The server sets id and revision.");
const definition = z.record(z.string(), z.unknown()).describe(`A Nexus dashboard document (NDS v2). Call schema_get and source_describe first. The server sets id and revision. Widgets get values from "data" queries over sources: never type data values into the document. Example: ${EXAMPLE}`);

// Every argument that names a resource, and how its trusted record is loaded. `sourceId` names an entry of the shared
// synthetic catalog: it has no owner, and its data is always generated for the principal's own organization.
const RESOURCES = { dashboardId: (s, id) => s.get(id), workspaceId: (s, id) => s.workspace(id), destinationId: (s, id) => s.destination(id), sourceId: null };
if ([...Object.keys(RESOURCES)].sort().join() !== [...RESOURCE_ARGUMENTS].sort().join()) throw new Error("tool registry and tools.mjs disagree on the resource arguments");

/** A tool cannot be registered with an id-like argument that has no declared ownership rule. */
export function checkResources(tool, argumentNames) {
  for (const a of argumentNames) if (/ids?$/i.test(a) && !Object.hasOwn(RESOURCES, a)) throw new Error(`${tool}: undeclared resource argument "${a}"`);
}

/**
 * `options.collect` (a Map) receives every tool's { description, schema, handler }: the in-process chat bridge runs the very same
 * gated handlers. `options.tabId` (null or a tab id) puts the navigation tools in conversation mode: they act on that one bound tab only.
 * `options.external` (the MCP endpoint) is the consent guard of an outside recipient: only the tools it offers exist at all, each
 * call needs a current grant before AND after it runs, and results are cut to an allowlist.
 * `options.commit` (commit.mjs) re-authorizes inside the store lock. Without it no document can be written.
 */
export function buildServer(actor, store, hub, options = {}) {
  const { collect, external } = options;
  // Every tool must be declared in the registry (its description, permissions and exposure come from there); `options.registry` is a test seam.
  const registry = registryByName(options.registry ?? TOOL_REGISTRY), declared = new Set();
  const conversation = Object.hasOwn(options, "tabId");
  const server = new McpServer({ name: CONNECTOR.name, title: CONNECTOR.title, version: CONNECTOR.version, description: CONNECTOR.description, ...(options.publicOrigin ? { websiteUrl: `${options.publicOrigin}${CONNECT_PATH}`, icons: serverIcons(options.publicOrigin) } : {}) });
  const tool = (name, shape, run) => {
    const decl = registry.get(name);
    if (!decl) throw new Error(`tool "${name}" has no registry declaration`);
    if (declared.has(name)) throw new Error(`tool "${name}" is registered twice`);
    declared.add(name);
    const description = decl.description;
    checkResources(name, Object.keys(shape));
    const named = Object.keys(shape).filter((a) => /ids?$/i.test(a));
    if (named.length !== decl.resources.length || named.some((a) => !decl.resources.includes(a))) throw new Error(`${name}: its resource arguments differ from the registry declaration`);
    const handler = async (args) => {
    const targets = Object.entries(RESOURCES).flatMap(([arg, load]) => load && args[arg] !== undefined ? [load(store, args[arg])] : []);
    const gate = (targets.length ? targets : [undefined]).map((t) => allowed(actor, name, t)).reduce((worst, g) => worst.ok ? g : worst);
    return gate.ok ? run(/** @type {any} */ (args)) : no(gate.code);
    };
    collect?.set(name, { description, schema: z.strictObject(shape), handler });
    if (external === undefined) return void server.registerTool(name, { title: toolTitle(name), description, inputSchema: z.strictObject(shape), annotations: toolAnnotations(name, decl.access), ...(appToolMeta(name) ? { _meta: appToolMeta(name) } : {}) }, handler);
    if (!external?.offers(name)) return; // not listed, and a direct call finds no such tool
    server.registerTool(name, { title: toolTitle(name), description, inputSchema: z.strictObject(shape), annotations: toolAnnotations(name, decl.access), ...(appToolMeta(name) ? { _meta: appToolMeta(name) } : {}) }, async (args) => {
      const grant = external.check(name);
      if (!grant) return no("consent_required", undefined, NEEDS_APPROVAL);
      let raw, value;
      try { raw = await handler(args); value = JSON.parse(raw.content[0].text); } catch { return no("failed"); }
      const result = external.minimize(name, raw.isError ? { ok: false, error: value?.error, detail: { path: value?.path, message: value?.message } } : { ok: true, value });
      if (!external.still(grant)) return no("consent_required", undefined, NEEDS_APPROVAL);
      if (!result.ok) return no(result.error, result.path, result.message); // path and message exist only for a refused dashboard definition (content.mjs safeDetail)
      return external.secret(JSON.stringify(result.value)) ? no("blocked_content") : out(result.value);
    });
  };
  // A write is decided again under the lock, for the person as they are then.
  const write = async (name, load, apply) => saved(options.commit
    ? await options.commit((fresh) => allowed(fresh, name, load ? load() : undefined), apply)
    : { ok: false, reason: "forbidden", message: "Not allowed." });
  // The panel itself: static, identical for everyone, no data in it. Only on the external /mcp server, and only when the tool that opens it is offered.
  if (external !== undefined && registry.has("dashboard_overview") && external.offers("dashboard_overview"))
    server.registerResource("Nexus", APP_URI, { title: "Nexus", description: "The Nexus panel: connection, dashboards and proposals waiting for approval.", mimeType: APP_MIME },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: APP_MIME, text: appHtml(), _meta: appResourceMeta(options.publicOrigin) }] }));
  const mine = (who) => (id) => allowed(who, "get_dashboard", store.get(id)).ok;
  const title = z.string().min(1).max(120);
  const panels = z.array(z.record(z.string(), z.unknown())).max(50).describe('Panels: {panelId, dashboardId, grid: {wide: {x, y, w, h} on 12 columns, compact: {order}}}. Panels must not overlap.');

  tool("whoami", {}, () => out({ userId: actor.userId, organizationId: actor.orgId, role: actor.role, scopes: actor.scopes }));
  tool("list_dashboards", {}, () =>
    out(store.list().filter((d) => allowed(actor, "get_dashboard", d).ok).map((d) => ({ id: d.id, title: d.definition.title, revision: d.definition.revision }))));
  // What the Nexus panel inside Claude shows: names and structure only (T2). Values and chart data are never returned; they stay in the mobile app.
  tool("dashboard_overview", { dashboardId: z.string().max(64).optional().describe("Optional. The id of one dashboard whose outline is wanted; without it the dashboards and the pending proposals are listed.") }, (a) => {
    if (a.dashboardId !== undefined) {
      const d = store.get(a.dashboardId).definition;
      return out({ outline: { id: d.id, title: d.title, description: d.description ?? "", revision: d.revision, widgets: d.widgets.map((w) => ({ id: w.id, type: w.type, title: w.title ?? "" })),
        dataSources: [...new Set(Object.values(d.data ?? {}).map((r) => r.source))] } });
    }
    return out({ dashboards: store.list().filter((d) => allowed(actor, "get_dashboard", d).ok).map((d) => ({ id: d.id, title: d.definition.title, revision: d.definition.revision, widgets: d.definition.widgets.length })), pendingProposals: store.pendingFor(actor) });
  });
  tool("get_dashboard", { dashboardId: z.string().max(64) }, (a) => out(store.get(a.dashboardId).definition));
  tool("create_dashboard", { definition }, (a) => write("create_dashboard", null, (who) => store.create(who, a.definition)));
  // A proposal only records a pending request under the actor's own organization and user. It cannot reach the dashboards table: that is
  // approveProposal, which has no tool and is reachable only from a verified browser or mobile session (app.mjs, allowedProposal).
  // With `files` the proposal is a BUNDLE: the dashboard plus the CSV data it is built on, approved together by one tap in the app. Sending data files is the
  // third level of consent, so a bundle needs it in addition to the one every proposal needs; without it nothing is stored.
  const bundleFile = z.strictObject({ ref: z.string().min(6).max(46).describe('A label for this file, used as the "source" of the dashboard data bindings that read it: "file-" followed by lower case letters, digits, - or _ (for example "file-mailings").'),
    name: z.string().min(1).max(60).describe("The name the data source will have once the user approves it. It must differ from the names of the user's existing sources."),
    csv: z.string().min(1).max(90000).describe("The complete CSV text of the file, with a header row. Up to 90,000 characters; the content is stored exactly as sent, not shortened.") });
  tool("propose_dashboard", { definition: proposal, files: z.array(bundleFile).min(1).max(5).optional().describe("Optional. CSV files this dashboard is built on, so the customer approves the dashboard and its data together, once. Each file's ref is the \"source\" of the data bindings that read it (dataset \"data\").") }, (a) => {
    if (a.files === undefined) return write("propose_dashboard", null, (who) => store.propose(who, who.clientId, a.definition));
    if (external !== undefined && !external.check("propose_source")) return no("consent_required", undefined, NEEDS_APPROVAL);
    return write("propose_dashboard", null, (who) => store.proposeBundle(who, who.clientId, a.definition, a.files));
  });
  // A data file the assistant sends is only ever PENDING: the person approves it in the app (a verified session), and only then does it become one of their sources.
  tool("propose_source", { name: z.string().min(1).max(60).describe("A short name for the data source."), csv: z.string().min(1).max(90000).describe("The complete CSV text of the file, with a header row. Up to 90,000 characters; the content is stored exactly as sent.") },
    (a) => write("propose_source", null, (who) => store.proposeSource(who, who.clientId, a.name, a.csv)));
  tool("update_dashboard", { dashboardId: z.string().max(64), revision: z.number().int(), definition }, (a) =>
    write("update_dashboard", () => store.get(a.dashboardId), (who) => store.update(who, a.dashboardId, a.revision, a.definition)));

  // Navigation. Claude can only name a destination by its id; there is no way to give an address. The tools return only
  // what belongs to this user and organization, and a command is reported done only after the browser tab confirms it.
  tool("destination_list", {}, () =>
    out(store.destinations().filter((d) => allowedDestination(actor, "read", d).ok).map((d) => d.definition).sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({ id: d.id, name: d.name, aliases: d.aliases, description: d.description, groups: d.groupIds.map((g) => store.group(g)?.definition.name).filter(Boolean), mode: d.mode, host: new URL(d.url).host }))));
  tool("nexus_status", {}, () => {
    if (conversation) {
      // In a conversation only the bound tab matters.
      const ok = options.tabId !== null && hub.hasTab(actor.userId, actor.orgId, options.tabId);
      return out({ connected: ok, bound: options.tabId !== null, ...(ok ? {} : { code: options.tabId === null ? "no_bound_tab" : "bound_tab_unavailable", message: MESSAGES[options.tabId === null ? "no_bound_tab" : "bound_tab_unavailable"] }) });
    }
    const s = hub.status(actor.userId, actor.orgId);
    const code = s.tabs === 0 ? "no_active_session" : s.tabs > 1 ? "multiple_active_sessions" : undefined;
    // The legacy fields (connected, tabs, ambiguous, code, message, active) keep their meaning: they describe ONLY an optional browser tab. What says this MCP
    // connection itself is up is `authenticated`: this handler runs only after the token, the membership and the customer's consent grant were all verified.
    return out({ authenticated: true, ...(options.fingerprint ? { workspace: options.fingerprint(actor.orgId) } : {}), phoneApprovalRequired: true, approval: "nexus_mobile_app",
      browserLinkConnected: s.tabs > 0, ...(code ? { browserLinkCode: code } : {}),
      connected: s.tabs > 0, tabs: s.tabs, ambiguous: s.tabs > 1, ...(code ? { code, message: MESSAGES[code] } : {}), ...(s.active ? { active: s.active } : {}) });
  });
  const NOTES = {
    loaded: "Nexus showed the destination page and the browser reported the frame's load event. Nexus cannot look inside the site, so it cannot confirm the site itself rendered: a site that refuses to be framed fires the same event.",
    timeout: "The frame did not report loading within a few seconds. The site may be slow, may need a sign-in, or may refuse to be shown inside other pages.",
    window_mode: "This destination is marked as needing its own window. Nexus did not load it; the user can open it from the page.",
    error: "Nexus showed the destination page but could not prepare the frame.",
  };
  const navigate = async (spec, destination) => {
    if (conversation && options.tabId === null) return no("no_bound_tab", undefined, MESSAGES.no_bound_tab);
    const r = await hub.issue(actor, spec, { destination, ...(conversation ? { tabId: options.tabId } : {}), ...(options.signal ? { signal: options.signal } : {}) });
    if (!r.ok) return no(r.code, undefined, r.message);
    return out({ status: spec.type === "open" ? "opened" : "ok", ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== "ok")),
      note: r.frame ? NOTES[r.frame] : "Confirmed by the browser tab." });
  };
  tool("destination_open", { destinationId: z.string().max(64).regex(ID) }, (a) => navigate({ type: "open", destinationId: a.destinationId }, store.destination(a.destinationId)));
  tool("workspace_home", {}, () => navigate({ type: "home" }));
  tool("navigate_back", {}, () => navigate({ type: "back" }));

  tool("schema_get", {}, () => out(SCHEMAS));
  // The person's OWN uploads, from the same owner-and-organization-scoped list the phone uses. Metadata only: no values, no paths, no hashes, no sizes.
  tool("user_source_list", {}, () =>
    out(store.sources.list(actor).map((s) => ({ id: s.id, name: s.name, rowCount: String(s.rowCount), columns: s.fields.map((f) => ({ name: String(f.name), type: String(f.type) })) }))));
  tool("source_list", {}, () => out(listSources()));
  tool("source_describe", { sourceId: z.string().max(64) }, (a) => {
    const t = table(actor.orgId, a.sourceId, "data");
    return t ? out({ id: a.sourceId, dataset: "data", fields: t.fields, rowCount: t.rows.length }) : no("not_found");
  });

  // Limits and patterns follow the query contract (vendor/query.schema.json).
  const field = z.string().min(1).max(64).regex(/^[A-Za-z_][A-Za-z0-9_.]*$/);
  const scalar = z.union([z.string().max(200).regex(/^[^\u0000-\u001f\u007f]*$/), z.number(), z.boolean()]);
  const unique = (list) => new Set(list).size === list.length;
  tool("source_query", {
    sourceId: field, select: z.array(field).min(1).max(50).refine(unique, "select fields must be unique"),
    filter: z.array(z.strictObject({ field, op: z.enum(["eq", "neq", "lt", "lte", "gt", "gte", "in", "contains"]), value: z.union([scalar, z.array(scalar).min(1).max(50)]) })).max(10).optional(),
    groupBy: z.array(field).max(5).refine(unique, "groupBy fields must be unique").optional(),
    aggregates: z.array(z.strictObject({ field, fn: z.enum(["count", "sum", "avg", "min", "max"]), as: field })).max(10).optional(),
    sort: z.array(z.strictObject({ field, dir: z.enum(["asc", "desc"]) })).max(3).optional(),
    range: z.strictObject({ field, preset: z.enum(["24h", "7d", "30d", "90d", "1y", "all"]) }).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, ({ sourceId, limit, ...query }) => {
    // The organization comes from the verified token, never from the caller.
    const source = table(actor.orgId, sourceId, "data");
    const problem = source && queryProblem(source.fields, query);
    if (problem) return no("invalid_query", problem.path, problem.message);
    const r = runBinding(actor.orgId, { ...query, source: sourceId, dataset: "data", limit: limit ?? 50 });
    return r.error ? no(r.error, "$", r.message) : out(r);
  });

  tool("workspace_list", {}, () =>
    out(store.workspaces().filter((w) => allowed(actor, "workspace_get", w).ok).map((w) => ({ id: w.id, title: w.definition.title, revision: w.definition.revision, panels: w.definition.panels.length }))));
  tool("workspace_get", { workspaceId: z.string().max(64) }, (a) => out(store.workspace(a.workspaceId).definition));
  tool("workspace_create", { title, panels }, (a) => write("workspace_create", null, (who) => store.createWorkspace(who, a.title, a.panels, mine(who))));
  tool("workspace_update", { workspaceId: z.string().max(64), revision: z.number().int(), title, panels }, (a) =>
    write("workspace_update", () => store.workspace(a.workspaceId), (who) => store.updateWorkspace(who, a.workspaceId, a.revision, a.title, a.panels, mine(who))));
  for (const name of registry.keys()) if (!declared.has(name)) throw new Error(`registry tool "${name}" has no implementation`);
  return server;
}
