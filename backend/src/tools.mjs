// The MCP tools. They only read and write declarative dashboard documents: no code is ever executed.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { allowed, allowedDestination } from "./authz.mjs";
import { MESSAGES } from "./sessions.mjs";
import { runBinding } from "./data.mjs";
import { sampleDashboard, SCHEMAS } from "./dashboards.mjs";
import { listSources, table } from "./sources.mjs";
import { ID } from "./destinations.mjs";

const out = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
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
const definition = z.record(z.string(), z.unknown()).describe(`A Nexus dashboard document (NDS v2). Call schema_get and source_describe first. The server sets id and revision. Widgets get values from "data" queries over sources: never type data values into the document. Example: ${EXAMPLE}`);

// Every argument that names a resource, and how its trusted record is loaded. `sourceId` names an entry of the shared
// synthetic catalog: it has no owner, and its data is always generated for the principal's own organization.
const RESOURCES = { dashboardId: (s, id) => s.get(id), workspaceId: (s, id) => s.workspace(id), destinationId: (s, id) => s.destination(id), sourceId: null };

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
  const conversation = Object.hasOwn(options, "tabId");
  const server = new McpServer({ name: "nexus-poc", version: "0.0.0" });
  const tool = (name, description, shape, run) => {
    checkResources(name, Object.keys(shape));
    const handler = async (args) => {
    const targets = Object.entries(RESOURCES).flatMap(([arg, load]) => load && args[arg] !== undefined ? [load(store, args[arg])] : []);
    const gate = (targets.length ? targets : [undefined]).map((t) => allowed(actor, name, t)).reduce((worst, g) => worst.ok ? g : worst);
    return gate.ok ? run(/** @type {any} */ (args)) : no(gate.code);
    };
    collect?.set(name, { description, schema: z.strictObject(shape), handler });
    if (external === undefined) return void server.registerTool(name, { description, inputSchema: z.strictObject(shape) }, handler);
    if (!external?.offers(name)) return; // not listed, and a direct call finds no such tool
    server.registerTool(name, { description, inputSchema: z.strictObject(shape) }, async (args) => {
      const grant = external.check(name);
      if (!grant) return no("consent_required");
      let raw, value;
      try { raw = await handler(args); value = JSON.parse(raw.content[0].text); } catch { return no("failed"); }
      const result = external.minimize(name, raw.isError ? { ok: false, error: value?.error } : { ok: true, value });
      if (!external.still(grant)) return no("consent_required");
      if (!result.ok) return no(result.error);
      return external.secret(JSON.stringify(result.value)) ? no("blocked_content") : out(result.value);
    });
  };
  // A write is decided again under the lock, for the person as they are then.
  const write = async (name, load, apply) => saved(options.commit
    ? await options.commit((fresh) => allowed(fresh, name, load ? load() : undefined), apply)
    : { ok: false, reason: "forbidden", message: "Not allowed." });
  const mine = (who) => (id) => allowed(who, "get_dashboard", store.get(id)).ok;
  const title = z.string().min(1).max(120);
  const panels = z.array(z.record(z.string(), z.unknown())).max(50).describe('Panels: {panelId, dashboardId, grid: {wide: {x, y, w, h} on 12 columns, compact: {order}}}. Panels must not overlap.');

  tool("whoami", "Who this connection acts as, and what it may do.", {}, () => out({ userId: actor.userId, organizationId: actor.orgId, role: actor.role, scopes: actor.scopes }));
  tool("list_dashboards", "List your dashboards.", {}, () =>
    out(store.list().filter((d) => allowed(actor, "get_dashboard", d).ok).map((d) => ({ id: d.id, title: d.definition.title, revision: d.definition.revision }))));
  tool("get_dashboard", "Read one of your dashboards.", { dashboardId: z.string().max(64) }, (a) => out(store.get(a.dashboardId).definition));
  tool("create_dashboard", "Create a dashboard you own.", { definition }, (a) => write("create_dashboard", null, (who) => store.create(who, a.definition)));
  tool("update_dashboard", "Replace one of your dashboards. Pass the revision you read.", { dashboardId: z.string().max(64), revision: z.number().int(), definition }, (a) =>
    write("update_dashboard", () => store.get(a.dashboardId), (who) => store.update(who, a.dashboardId, a.revision, a.definition)));

  // Navigation. Claude can only name a destination by its id; there is no way to give an address. The tools return only
  // what belongs to this user and organization, and a command is reported done only after the browser tab confirms it.
  tool("destination_list", "List your registered destinations (websites and dashboards that open inside Nexus). Use an id from here with destination_open.", {}, () =>
    out(store.destinations().filter((d) => allowedDestination(actor, "read", d).ok).map((d) => d.definition).sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({ id: d.id, name: d.name, aliases: d.aliases, description: d.description, groups: d.groupIds.map((g) => store.group(g)?.definition.name).filter(Boolean), mode: d.mode, host: new URL(d.url).host }))));
  tool("nexus_status", "Is a Nexus browser tab connected to Claude? Reports how many tabs have the Claude link enabled. The user turns the link on in the tab. documentVisible is the browser's page-visibility state as the tab last reported it (lastReportedSecondsAgo seconds ago): false means the browser has hidden the page (minimized, covered or in a background tab); true does not prove a person is looking at it. It never blocks navigation.", {}, () => {
    if (conversation) {
      // In a conversation only the bound tab matters.
      const ok = options.tabId !== null && hub.hasTab(actor.userId, actor.orgId, options.tabId);
      return out({ connected: ok, bound: options.tabId !== null, ...(ok ? {} : { code: options.tabId === null ? "no_bound_tab" : "bound_tab_unavailable", message: MESSAGES[options.tabId === null ? "no_bound_tab" : "bound_tab_unavailable"] }) });
    }
    const s = hub.status(actor.userId, actor.orgId);
    const code = s.tabs === 0 ? "no_active_session" : s.tabs > 1 ? "multiple_active_sessions" : undefined;
    return out({ connected: s.tabs > 0, tabs: s.tabs, ambiguous: s.tabs > 1, ...(code ? { code, message: MESSAGES[code] } : {}), ...(s.active ? { active: s.active } : {}) });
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
  tool("destination_open", "Open one of your registered destinations in your connected Nexus tab. Pass an id from destination_list. Addresses are never accepted.",
    { destinationId: z.string().max(64).regex(ID) }, (a) => navigate({ type: "open", destinationId: a.destinationId }, store.destination(a.destinationId)));
  tool("workspace_home", "Show the Nexus home screen in your connected Nexus tab.", {}, () => navigate({ type: "home" }));
  tool("navigate_back", "Go back one step in your connected Nexus tab's Nexus history.", {}, () => navigate({ type: "back" }));

  tool("schema_get", "The JSON schema of dashboard and workspace documents, including the widget types.", {}, () => out(SCHEMAS));
  tool("source_list", "Data sources available to your organization. All data is synthetic.", {}, () => out(listSources()));
  tool("source_describe", "Field names and types of one source. Values are not returned: widgets read them directly.", { sourceId: z.string().max(64) }, (a) => {
    const t = table(actor.orgId, a.sourceId, "data");
    return t ? out({ id: a.sourceId, dataset: "data", fields: t.fields, rowCount: t.rows.length }) : no("not_found");
  });

  // Limits and patterns follow the query contract (vendor/query.schema.json).
  const field = z.string().min(1).max(64).regex(/^[A-Za-z_][A-Za-z0-9_.]*$/);
  const scalar = z.union([z.string().max(200).regex(/^[^\u0000-\u001f\u007f]*$/), z.number(), z.boolean()]);
  const unique = (list) => new Set(list).size === list.length;
  tool("source_query", "Run a read-only query on one of your organization's sources with the Nexus query engine, to explore real values before designing a dashboard. Same fields as a dashboard data binding, without controls. At most 100 rows. Every field used in filter, groupBy, aggregates or range must also be listed in select. With groupBy or aggregates, the result has only the groupBy fields and the aggregate outputs. count counts the non-empty values of one named field, for example select: [\"ticket\"], aggregates: [{field: \"ticket\", fn: \"count\", as: \"tickets\"}]; \"*\" is not supported. sum and avg need a number field; min and max need a number or datetime field. in takes a list of values; every other filter operator takes a single value of the field's type.", {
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

  tool("workspace_list", "List your workspaces.", {}, () =>
    out(store.workspaces().filter((w) => allowed(actor, "workspace_get", w).ok).map((w) => ({ id: w.id, title: w.definition.title, revision: w.definition.revision, panels: w.definition.panels.length }))));
  tool("workspace_get", "Read one of your workspaces.", { workspaceId: z.string().max(64) }, (a) => out(store.workspace(a.workspaceId).definition));
  tool("workspace_create", "Arrange several of your dashboards in one workspace.", { title, panels }, (a) => write("workspace_create", null, (who) => store.createWorkspace(who, a.title, a.panels, mine(who))));
  tool("workspace_update", "Replace one of your workspaces. Pass the revision you read.", { workspaceId: z.string().max(64), revision: z.number().int(), title, panels }, (a) =>
    write("workspace_update", () => store.workspace(a.workspaceId), (who) => store.updateWorkspace(who, a.workspaceId, a.revision, a.title, a.panels, mine(who))));
  return server;
}
