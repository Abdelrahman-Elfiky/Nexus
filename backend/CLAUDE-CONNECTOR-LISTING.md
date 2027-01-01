# Nexus as a Claude connector: what the platform supports, what is built, what is not

Sources: Anthropic's connector documentation (directory-vs-custom, submission, review-criteria, authentication, add-unlisted, managing-your-listing), read 2026-12-31. Where a page does not say something, this document says "not stated" and does not guess.

## What the platform supports (official)

| Question | Answer from the docs |
|---|---|
| Branded connector from a custom MCP URL? | **Partly.** A custom (unlisted) connector shows in the customer's connector list **labeled as custom**. Its display name is the one the customer confirms in the Add dialog; a developer can **prefill** it (`connectorName`). A logo/icon, description and "named card" are described only for **directory** connectors. |
| Custom connector icon from the server (favicon / `serverInfo.icons`)? | **Not stated.** Nexus publishes `icons` in `serverInfo` anyway (harmless); do not rely on it. |
| One-click add for every customer, no directory? | **Yes.** Install link: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=NAME&connectorUrl=ENCODED_MCP_URL`. The customer reviews and confirms; the link grants nothing. Individual plans (Free: one custom connector) add it themselves. **Team/Enterprise: an organization Owner adds it first**, then members press Connect. |
| Public directory listing (the Gmail/Drive-style named card, logo, discoverability, "suggested connectors")? | **Yes, by submission** at `claude.ai/directory/manage` -> Submit new -> MCP connector, from any paid plan (Team/Enterprise: an Owner, or a member with the "Directory" permission). Automatic policy scan; default listing is **Community**; some are escalated to **Verified** review (a reviewer tests every tool, a test account may be requested). Review time is "not fixed". |
| Sign-in | Directory and custom both support `oauth_dcr` and `oauth_cimd` (Nexus advertises CIMD and DCR is not enabled; the readiness check reports `selfService: true`, `mode: cimd`). Anthropic-held pre-registered credentials are directory-only. PKCE S256 and a 401 with `WWW-Authenticate ... resource_metadata` are required (Nexus does both). Hosted Claude callback: `https://claude.ai/api/mcp/auth_callback`. |
| Where it appears in a chat | The **+** menu -> Connectors (toggle per chat). Whether custom connectors get a separate "sidebar" entry in Claude Desktop is **not stated**; the connectors list is `claude.ai/customize/connectors/yours`. |

## What is implemented (this change)

- `serverInfo`: `name: nexus`, `title: Nexus`, `version: 1.0.0`, description, and (when the public origin is known) `websiteUrl` and `icons` pointing at the public icon. Was `nexus-poc` / `0.0.0`.
- **Tool titles and annotations on every tool** (a directory requirement): `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`, derived from the registry's access level (`src/connector-meta.mjs`). Read tools are read-only; the two `propose_*` tools are not read-only but **not destructive** (they leave a pending proposal, nothing is published); in-place writes are marked destructive. Tested through the official MCP client.
- Two new **public static pages** on the stable origin: `GET /connect` (what Nexus is, an "Add Nexus to Claude" install link, the customer steps, the manual-add steps) and `GET /brand/nexus-icon.svg`. No script, no cookies, no customer data, strict CSP; `POST` and every other path stay 404 through the public name.
- Unchanged: the public MCP endpoint and OAuth, independent Nexus and Claude identities, per-customer isolation, phone approval being the only approval path, and SQLite storage.

## What a new customer does today (unlisted, self-service)

1. Install the Nexus app and sign in with their own Nexus account (separate from Claude).
2. Open the install link on the public `/connect` page (or add the connector by hand with the connector URL). Individual plan: confirm in the dialog. Team/Enterprise: an Owner adds it under Organization settings -> Connectors first.
3. Press **Connect** next to Nexus in Claude and sign in to their Nexus account.
4. In a chat, enable Nexus from **+** -> Connectors, attach CSV files, ask for a dashboard.
5. Claude proposes; the proposal appears in the Nexus phone app; only the customer approves or rejects there.

No personal account of the owner is involved in onboarding.

## Needs Anthropic review or the owner

- **Directory listing** (named card with logo, discoverability): must be submitted by the owner (a paid plan holder) in the portal; Anthropic scans and may escalate to Verified. Timeline is not fixed. Not done: it is the owner's account and the owner's submission.
- **Owner-supplied items the portal requires, which this repository must not invent:** a privacy policy URL (needs real legal text), a support contact (an email or page the owner chooses), company name/website, a documentation URL (the `/connect` page can serve as the documentation URL), the final icon (the SVG here is a placeholder; the docs state no icon format or size), and a permanent URL slug. Two things to prepare before submitting: `PRIVACY-DATA-INVENTORY.md` is the factual base for the privacy policy, and the policy must be reviewed by the owner.
- Anthropic must be able to reach the public origin on 443 (it already is) and any WAF must not block discovery (none in the path).

## Still not possible or not verified

- A **branded card/logo for an unlisted connector** is not documented; only a directory listing gives that. Until then Nexus shows as a custom connector named "Nexus".
- Whether Claude Desktop shows a **dedicated sidebar entry** for a custom connector is not stated; the verified-by-docs surface is Customize -> Connectors and the + menu.
- **Nothing here has been verified in the real Claude Desktop UI by me** (I cannot control Claude Desktop). Do not describe this as Gmail-level until the owner has opened the install link in Claude Desktop and seen it work.
- Real second-customer sign-up, real workspace creation for a new user, and real phone traffic remain unverified with live services.
