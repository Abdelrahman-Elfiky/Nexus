// What Claude shows about Nexus as a connector: its name, description, icon and install link, and what each tool declares about itself
// (a title and read-only / destructive hints). Static facts only: nothing here reads a customer's data and nothing here grants anything.
export const CONNECTOR = Object.freeze({
  name: "nexus",
  title: "Nexus",
  version: "1.0.0",
  description: "Turn your CSV files into dashboards. Claude proposes a dashboard from your data; nothing is published until you approve it in the Nexus mobile app.",
});

/** Titles for the tool list. A tool the table does not know is humanized from its name. */
const TITLES = Object.freeze({
  whoami: "Who am I", nexus_status: "Connection status", destination_list: "List destinations", destination_open: "Open a destination",
  workspace_home: "Go to workspace home", navigate_back: "Go back", list_dashboards: "List dashboards", get_dashboard: "Get a dashboard",
  create_dashboard: "Create a dashboard", update_dashboard: "Update a dashboard", propose_dashboard: "Propose a dashboard for approval",
  propose_source: "Propose a data source for approval", user_source_list: "List my data sources", dashboard_overview: "Open Nexus", source_list: "List sample data sources",
  source_describe: "Describe a data source", source_query: "Query a data source", schema_get: "Get the dashboard format",
  workspace_list: "List workspaces", workspace_get: "Get a workspace", workspace_create: "Create a workspace", workspace_update: "Update a workspace",
});
export const toolTitle = (name) => TITLES[name] ?? name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/**
 * MCP tool annotations from the registry's access level. "propose" tools only leave a PENDING proposal that the customer approves or rejects
 * on the phone: they publish nothing and delete nothing. "write" tools change a dashboard or workspace in place.
 */
export function toolAnnotations(name, access) {
  const base = { title: toolTitle(name), openWorldHint: false };
  if (access === "read") return { ...base, readOnlyHint: true };
  if (access === "propose") return { ...base, readOnlyHint: false, destructiveHint: false, idempotentHint: false };
  if (access === "navigate") return { ...base, readOnlyHint: false, destructiveHint: false, idempotentHint: false };
  return { ...base, readOnlyHint: false, destructiveHint: true, idempotentHint: false }; // write
}

export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Nexus"><rect width="512" height="512" rx="112" fill="#1f3a5f"/><path d="M144 384V128h44l180 170V128h44v256h-44L188 214v170z" fill="#ffffff"/></svg>`;
export const ICON_PATH = "/brand/nexus-icon.svg";
export const CONNECT_PATH = "/connect";
export const FAVICON_PATH = "/favicon.ico";
export const ICON_PNG_PATH = "/brand/nexus-icon-512.png";

export const serverIcons = (origin) => (origin ? [{ src: `${origin}${ICON_PATH}`, mimeType: "image/svg+xml", sizes: ["any"] }] : undefined);

/** The one-click link that opens Claude's "Add custom connector" dialog with Nexus prefilled. The customer still reviews and confirms it. */
export const installLink = (origin) => `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(CONNECTOR.title)}&connectorUrl=${encodeURIComponent(`${origin}/mcp`)}`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** The public "Connect Nexus to Claude" page: static, no script, no customer data. */
export function connectPage(origin) {
  const link = installLink(origin), mcp = `${origin}/mcp`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect Nexus to Claude</title>
<link rel="icon" href="${FAVICON_PATH}" sizes="any"><link rel="icon" href="${ICON_PATH}" type="image/svg+xml"><style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#1b2430}h1{font-size:1.6rem}a.btn{display:inline-block;background:#1f3a5f;color:#fff;padding:.7rem 1.1rem;border-radius:.5rem;text-decoration:none}code{background:#eef2f7;padding:.1rem .3rem;border-radius:.25rem}li{margin:.4rem 0}</style></head><body>
<img src="${ICON_PATH}" alt="" width="64" height="64"><h1>Connect Nexus to Claude</h1>
<p>${esc(CONNECTOR.description)}</p>
<p><a class="btn" href="${esc(link)}">Add Nexus to Claude</a></p>
<p><b>Two separate accounts.</b> Your Claude account and your Nexus account are independent and can use different e-mail addresses. Nexus never reads your Claude e-mail, and Claude never sees your Nexus password. You sign in to each one yourself.</p>
<h2>What you do</h2><ol>
<li>Install the Nexus app on your phone and create or sign in to your own Nexus account.</li>
<li>Select <b>Add Nexus to Claude</b> above. Claude opens its Add custom connector dialog with the name and address filled in. Review it and confirm. (On a Team or Enterprise plan an organization Owner adds it first; you then connect it yourself.)</li>
<li>In Claude choose <b>Connect</b> next to Nexus and sign in to your Nexus account when asked.</li>
<li>In a chat, turn Nexus on from the <b>+</b> menu under Connectors, attach your CSV files and ask for a dashboard.</li>
<li>Claude can only <b>propose</b> a dashboard. It appears in the Nexus phone app, and nothing is created until you approve it there.</li></ol>
<h2>What Claude can and cannot do</h2><p>Claude can read the list of your data sources and <b>propose</b> dashboards or CSV files. It cannot approve, publish, change or delete anything. You can turn sharing off, or disconnect Claude, in the Nexus app at any time, and you can delete your Nexus account in the app.</p>
<h2>Adding it by hand</h2><p>In Claude open Settings, then Connectors, then Add custom connector, name it <code>Nexus</code> and enter <code>${esc(mcp)}</code>. Leave the OAuth client fields empty: Nexus registers itself.</p>
</body></html>`;
}
