// The Nexus panel that opens inside Claude (MCP Apps, spec 2026-01-26, extension io.modelcontextprotocol/ui).
// One static, public HTML document: it contains no customer data and no secret, and makes no network request of its own. Everything it shows
// arrives through tools/call proxied by the host with the customer's own connector sign-in, so the tenant rules of the tools apply unchanged.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const APP_URI = "ui://nexus/home";
export const APP_MIME = "text/html;profile=mcp-app";
export const APP_TOOL = "dashboard_overview"; // the tool that opens the panel (its title is "Open Nexus")
const HTML = readFileSync(fileURLToPath(new URL("./app-view.html", import.meta.url)), "utf8");
export const appHtml = () => HTML;

/** Claude serves an app from <first 32 hex of sha256(the exact connector URL)>.claudemcpcontent.com. */
export const appDomain = (publicOrigin) => `${createHash("sha256").update(`${publicOrigin}/mcp`).digest("hex").slice(0, 32)}.claudemcpcontent.com`;

/** Tool _meta: links the tool to the panel and makes it a global entry point (the documented way for an app to appear as a tile and be pinned). */
export const appToolMeta = (name) => (name === APP_TOOL ? { ui: { resourceUri: APP_URI }, "openai/ui": { entrypoints: [{ type: "global" }] } } : undefined);

/** Resource content _meta. No csp: the default blocks every outside origin, which is what is wanted. */
export const appResourceMeta = (publicOrigin) => ({ ui: { prefersBorder: true, ...(publicOrigin ? { domain: appDomain(publicOrigin) } : {}), preferredDisplayMode: "fullscreen" } });
