// THE TOOL REGISTRY: the ONE declaration of every tool Nexus has. Nothing else may define a tool, a scope, a role, an exposure, a
// classification or a result field; the other modules derive their tables from this list (authz NEEDS, the bridge's tool list,
// tool registration and descriptions, the resource-argument rule, result filtering). Default deny: a tool absent from here
// cannot be registered, offered, authorized or returned. The module validates itself when it is loaded, so an inconsistent
// registry stops the server from starting (fail closed).
//
//   access     read | navigate | write | propose.  read needs the read scope; navigate and write need the write scope AND the editor role.
//              propose records a PENDING proposal and changes nothing else: it needs the read scope and the editor role, and a person
//              must approve it in a verified browser/mobile session (there is no tool that approves).
//   resources  arguments naming a stored record; each is loaded and ownership-checked before the tool runs (tools.mjs).
//   surfaces   mcp  = listed on the external /mcp endpoint (only: read or propose access, lowest sensitivity tier, no confirmation, a result allowlist)
//              chat = callable by the backend's own conversation engine through the internal bridge (no MCP transport involved)
//              A write tool is on no surface.
//   egress     the sensitivity classification the consent layer applies. The consent module verifies at startup that its table
//              equals this one (that table stays a separate import-free module by an earlier security decision).
//   result     the ONLY fields an external recipient ever receives, and how each is validated (word | bool | text:<max> | json:<max>, the
//              last for a static public document such as a schema: it passes only if its JSON text is at most <max> characters).
import { SCOPE_READ, SCOPE_WRITE } from "./config.mjs";

export const ACCESS = Object.freeze(["read", "navigate", "write", "propose"]);
export const SURFACES = Object.freeze(["mcp", "chat"]);
export const RESOURCE_ARGUMENTS = Object.freeze(["dashboardId", "workspaceId", "destinationId", "sourceId"]);
const TIERS = [null, "T0", "T1", "T2", "T3", "T4", "T5"];
const FIELD_TYPES = /^(word|bool|text:[1-9][0-9]{0,3}|json:[1-9][0-9]{0,4})$/;
const NAME = /^[a-z][a-z_]{1,39}$/;

const deepFreeze = (o) => { if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
const entry = (e) => deepFreeze(e);

/** Throws (naming the tool) unless every declaration is complete and consistent. Used at load time and by the tests. */
export function validateRegistry(entries) {
  const fail = (name, why) => { throw new Error(`tool registry: ${name ?? "(entry)"}: ${why}`); };
  if (!Array.isArray(entries) || entries.length === 0) fail(null, "no tools declared");
  const seen = new Set();
  for (const e of entries) {
    const n = e?.name;
    if (typeof n !== "string" || !NAME.test(n)) fail(n, "invalid name");
    if (seen.has(n)) fail(n, "declared twice");
    seen.add(n);
    if (typeof e.description !== "string" || e.description.length < 1 || e.description.length > 2000) fail(n, "missing or invalid description");
    if (!ACCESS.includes(e.access)) fail(n, "missing or unsupported access");
    if (!Array.isArray(e.resources) || new Set(e.resources).size !== e.resources.length || e.resources.some((r) => !RESOURCE_ARGUMENTS.includes(r))) fail(n, "invalid resource arguments");
    if (!Array.isArray(e.surfaces) || new Set(e.surfaces).size !== e.surfaces.length || e.surfaces.some((s) => !SURFACES.includes(s))) fail(n, "unsupported exposure surface");
    const g = e.egress;
    if (!g || !TIERS.includes(g.tier) || typeof g.kind !== "string" || typeof g.mvpOffered !== "boolean" || typeof g.confirm !== "boolean") fail(n, "missing or invalid egress classification");
    if (g.tier === null && g.mvpOffered) fail(n, "a tool never available externally cannot be offered");
    if (e.access === "write" && e.surfaces.length) fail(n, "a write tool cannot be exposed on any surface");
    if (e.surfaces.includes("mcp") && !(["read", "propose"].includes(e.access) && (g.tier === "T1" || g.tier === "T2" || g.tier === "T3") && g.mvpOffered && !g.confirm && e.result)) fail(n, "an external tool must be read-only or propose-only, T1, offered, unconfirmed and have a result allowlist");
    if (e.access === "propose" && (e.surfaces.length !== 1 || e.surfaces[0] !== "mcp" || e.resources.length)) fail(n, "a propose tool is external only and names no stored record");
    if (g.mvpOffered && !e.result) fail(n, "an offered tool needs a result allowlist");
    if (e.result !== null && e.result !== undefined) {
      const r = e.result, f = r?.fields;
      if (!r || !["list", "object"].includes(r.kind) || !f || typeof f !== "object" || !Object.keys(f).length || Object.keys(f).some((k) => !/^[A-Za-z]{1,30}$/.test(k) || !FIELD_TYPES.test(f[k]))) fail(n, "invalid result allowlist");
      if (r.kind === "list" && (!Number.isInteger(r.max) || r.max < 1 || r.max > 1000 || !Array.isArray(r.required) || r.required.some((k) => !Object.hasOwn(f, k)))) fail(n, "invalid list result allowlist");
    }
  }
  return entries;
}

export const TOOL_REGISTRY = validateRegistry(Object.freeze([
  entry({
    name: "whoami",
    description: "Who this connection acts as, and what it may do.",
    access: "read", resources: [], surfaces: [],
    egress: { tier: null, kind: "identity", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "destination_list",
    description: "Lists the customer's registered destinations (websites and dashboards that open inside Nexus). Read-only.",
    access: "read", resources: [], surfaces: ["mcp", "chat"],
    egress: { tier: "T1", kind: "navigation-metadata", mvpOffered: true, confirm: false },
    result: { kind: "list", max: 100, required: ["id", "name"], fields: { id: "word", name: "text:60" } },
  }),
  entry({
    name: "nexus_status",
    description: "Returns the state of this authenticated Nexus connection: authenticated (true for any call that reaches this tool); workspace (a short non-reversible fingerprint of the customer's workspace, never an id); phoneApprovalRequired and approval (dashboard and data proposals only take effect after the customer approves them in the Nexus mobile app, never in Claude). The fields connected, bound and code describe only the optional legacy browser link (browserLinkConnected and browserLinkCode repeat the same values plainly): a Nexus browser tab with the Claude link enabled. Phone-only customers normally have no such tab, so connected=false and no_active_session describe that tab, not this connection. documentVisible is the browser's page-visibility state as that tab last reported it, lastReportedSecondsAgo seconds ago; false means the browser has hidden the page, and true does not prove a person is looking at it.",
    access: "read", resources: [], surfaces: ["mcp", "chat"],
    egress: { tier: "T1", kind: "status", mvpOffered: true, confirm: false },
    result: { kind: "object", fields: { authenticated: "bool", workspace: "word", phoneApprovalRequired: "bool", approval: "word", browserLinkConnected: "bool", browserLinkCode: "word", connected: "bool", bound: "bool", code: "word" } },
  }),
  entry({
    name: "list_dashboards",
    description: "List your dashboards.",
    access: "read", resources: [], surfaces: ["chat"],
    egress: { tier: "T2", kind: "metadata", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "get_dashboard",
    description: "Read one of your dashboards.",
    access: "read", resources: ["dashboardId"], surfaces: ["chat"],
    egress: { tier: "T4", kind: "business-data", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "workspace_list",
    description: "List your workspaces.",
    access: "read", resources: [], surfaces: ["chat"],
    egress: { tier: "T2", kind: "metadata", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "workspace_get",
    description: "Read one of your workspaces.",
    access: "read", resources: ["workspaceId"], surfaces: ["chat"],
    egress: { tier: "T4", kind: "business-data", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "schema_get",
    description: "The JSON schema of dashboard and workspace documents, including the widget types. Static and public: it describes the document format only, never a data source.",
    access: "read", resources: [], surfaces: ["chat", "mcp"],
    egress: { tier: "T1", kind: "static-schema", mvpOffered: true, confirm: false },
    result: { kind: "object", fields: { dashboard: "json:20000", workspace: "json:5000" } },
  }),
  entry({
    name: "propose_dashboard",
    description: "Creates a pending dashboard proposal for the customer. Nothing is created until the customer reviews and approves the proposal in the Nexus mobile app; Claude cannot approve, reject or publish it. Inputs: definition, a complete dashboard document matching the Nexus dashboard schema; files (optional), CSV files attached in the conversation, each with a ref label (for example file-mailings), a name and the exact CSV text, which data bindings in the definition can use as their source by ref so the customer approves the dashboard and its data together, once. Sending files requires the customer's separate permission to send data files. The server assigns id and revision. A data-source reference that Nexus cannot resolve is refused when the customer reviews the proposal. Returns a proposal id and the status pending_approval.",
    access: "propose", resources: [], surfaces: ["mcp"],
    egress: { tier: "T1", kind: "dashboard-proposal", mvpOffered: true, confirm: false },
    result: { kind: "object", fields: { proposalId: "word", status: "word", expiresAt: "text:40", message: "text:200" } },
  }),
  entry({
    name: "propose_source",
    description: "Creates a pending proposal to add a CSV data file for the customer. Nothing is saved until the customer reviews the file's columns and rows and approves it in the Nexus mobile app; Claude cannot approve it. Inputs: name, and csv, the file text exactly as it is with a header row (about 90,000 characters at most; a larger file is refused, not truncated). After approval the file appears in the customer's data-source list. Returns a proposal id and the status pending_approval.",
    access: "propose", resources: [], surfaces: ["mcp"],
    egress: { tier: "T3", kind: "source-proposal", mvpOffered: true, confirm: false },
    result: { kind: "object", fields: { proposalId: "word", status: "word", expiresAt: "text:40", message: "text:200" } },
  }),
  entry({
    name: "dashboard_overview",
    description: "Lists the customer's dashboards (id, title, revision, widget count) and the proposals still waiting for approval in the Nexus mobile app (kind, name, expiry). With dashboardId it returns the outline of that one dashboard: its title, description, and each widget's id, type and title, and the ids of the data sources it reads. No cell values or chart data are returned; values are shown only in the Nexus mobile app. Read-only.",
    access: "read", resources: ["dashboardId"], surfaces: ["mcp"],
    egress: { tier: "T2", kind: "metadata", mvpOffered: true, confirm: false },
    result: { kind: "object", fields: { dashboards: "json:6000", pendingProposals: "json:4000", outline: "json:8000" } },
  }),
  entry({
    name: "user_source_list",
    description: "Lists the data files (CSV uploads) the customer has added in Nexus: for each its id, name, row count, and column names and types. No cell values are returned. The id is what a dashboard data binding uses as its source (dataset \"data\"). Read-only.",
    access: "read", resources: [], surfaces: ["mcp"],
    egress: { tier: "T2", kind: "source-metadata", mvpOffered: true, confirm: false },
    result: { kind: "list", max: 10, required: ["id", "name"], fields: { id: "word", name: "text:60", rowCount: "text:12", columns: "json:4000" } },
  }),
  entry({
    name: "source_list",
    description: "Data sources available to your organization. All data is synthetic.",
    access: "read", resources: [], surfaces: ["chat"],
    egress: { tier: "T2", kind: "metadata", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "source_describe",
    description: "Field names and types of one source. Values are not returned: widgets read them directly.",
    access: "read", resources: ["sourceId"], surfaces: ["chat"],
    egress: { tier: "T3", kind: "schema", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "source_query",
    description: "Run a read-only query on one of your organization's sources with the Nexus query engine, to explore real values before designing a dashboard. Same fields as a dashboard data binding, without controls. At most 100 rows. Every field used in filter, groupBy, aggregates or range must also be listed in select. With groupBy or aggregates, the result has only the groupBy fields and the aggregate outputs. count counts the non-empty values of one named field, for example select: [\"ticket\"], aggregates: [{field: \"ticket\", fn: \"count\", as: \"tickets\"}]; \"*\" is not supported. sum and avg need a number field; min and max need a number or datetime field. in takes a list of values; every other filter operator takes a single value of the field's type.",
    access: "read", resources: ["sourceId"], surfaces: ["chat"],
    egress: { tier: "T5", kind: "business-data", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "destination_open",
    description: "Open one of your registered destinations in your connected Nexus tab. Pass an id from destination_list. Addresses are never accepted.",
    access: "navigate", resources: ["destinationId"], surfaces: ["chat"],
    egress: { tier: "T1", kind: "navigation-action", mvpOffered: true, confirm: true },
    result: { kind: "object", fields: { status: "word", destinationId: "word", frame: "word", contentVerified: "bool" } },
  }),
  entry({
    name: "workspace_home",
    description: "Show the Nexus home screen in your connected Nexus tab.",
    access: "navigate", resources: [], surfaces: ["chat"],
    egress: { tier: "T1", kind: "navigation-action", mvpOffered: false, confirm: true },
    result: null,
  }),
  entry({
    name: "navigate_back",
    description: "Go back one step in your connected Nexus tab's Nexus history.",
    access: "navigate", resources: [], surfaces: ["chat"],
    egress: { tier: "T1", kind: "navigation-action", mvpOffered: false, confirm: true },
    result: null,
  }),
  entry({
    name: "create_dashboard",
    description: "Create a dashboard you own.",
    access: "write", resources: [], surfaces: [],
    egress: { tier: null, kind: "document-write", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "update_dashboard",
    description: "Replace one of your dashboards. Pass the revision you read.",
    access: "write", resources: ["dashboardId"], surfaces: [],
    egress: { tier: null, kind: "document-write", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "workspace_create",
    description: "Arrange several of your dashboards in one workspace.",
    access: "write", resources: [], surfaces: [],
    egress: { tier: null, kind: "document-write", mvpOffered: false, confirm: false },
    result: null,
  }),
  entry({
    name: "workspace_update",
    description: "Replace one of your workspaces. Pass the revision you read.",
    access: "write", resources: ["workspaceId"], surfaces: [],
    egress: { tier: null, kind: "document-write", mvpOffered: false, confirm: false },
    result: null,
  }),
]));

export const registryByName = (entries = TOOL_REGISTRY) => new Map(entries.map((e) => [e.name, e]));
export const scopeOf = (e) => (e.access === "read" || e.access === "propose" ? SCOPE_READ : SCOPE_WRITE);
export const roleOf = (e) => (e.access === "read" ? "any" : "editor");
/** What authz.mjs used to list by hand: tool -> the scope it needs. */
export const needsFrom = (entries = TOOL_REGISTRY) => Object.freeze(Object.fromEntries(entries.map((e) => [e.name, scopeOf(e)])));
export const toolsOn = (surface, entries = TOOL_REGISTRY) => entries.filter((e) => e.surfaces.includes(surface)).map((e) => e.name);
/** The conversation engine's tools: its read tools first, then its navigation tools (the order the bridge always had). */
export const chatToolsFrom = (entries = TOOL_REGISTRY) => Object.freeze([...entries.filter((e) => e.surfaces.includes("chat") && e.access === "read"), ...entries.filter((e) => e.surfaces.includes("chat") && e.access === "navigate")].map((e) => e.name));
export const egressFrom = (entries = TOOL_REGISTRY) => Object.freeze(Object.fromEntries(entries.map((e) => [e.name, e.egress])));
