// What a person can choose about sharing with an external AI. It draws only what the server reported; every change goes to the server.
import { h } from "./render.js";

const on = (node, handlers) => { node.on = handlers; return node; };
const button = (id, label, click) => on(h("button", { type: "button", id }, label), { click });

/** One recipient's choices. `state` is the server's description of the grant, `kind` and `clientId` say which recipient. */
function choices(prefix, state, organizationEnabled, target, actions) {
  const give = (tier) => actions.grant({ ...target, tier, revision: state.revision });
  return h("div", { class: "actions" },
    organizationEnabled && !state.active ? button(`${prefix}-t0`, "Allow conversation text", () => give("T0")) : null,
    organizationEnabled && state.tier === "T0" ? button(`${prefix}-t1`, "Also allow navigation", () => give("T1")) : null,
    button(`${prefix}-revoke`, "Turn off sharing", () => actions.revoke(target)));
}
const label = (state) => (state.active ? (state.tier === "T1" ? "On: conversation text and navigation" : "On: conversation text only") : "Off");

export function consentPanel(sharing, actions) {
  if (!sharing) return h("section", { class: "consent", id: "consent" }, h("p", { class: "muted small" }, "Sharing settings are not available right now."));
  const { provider, chat, mcp = [], organizationEnabled } = sharing;
  return h("section", { class: "consent", id: "consent" },
    h("h4", {}, "Sharing with an external AI"),
    h("p", { class: "small" }, provider ? `If you allow it, your text is sent to ${provider.vendor} (${provider.endpoint}), model ${provider.model}, account “${provider.account}”.` : "No AI provider is configured, so nothing can be sent to one."),
    h("ul", { class: "small" },
      h("li", {}, "Sharing is off until you turn it on. Only messages written while it is on can be sent."),
      h("li", {}, "Conversation text: the messages of this conversation and the replies to them."),
      h("li", {}, "Navigation (a separate choice): the names of your destinations, whether your tab is connected, and opening one after you allow it each time."),
      h("li", {}, "Dashboard definitions, schemas, source data and query results are never included."),
      h("li", {}, "Nexus blocks text that looks like a password or key. That check is not complete and does not find personal information."),
      h("li", {}, "You can turn sharing off at any time. What was already sent cannot be taken back. A Nexus restart turns it off."),
      h("li", {}, "A Nexus operator controls whether your organization can use it at all.")),
    organizationEnabled ? null : h("p", { class: "small", id: "consent-org-off" }, "External AI is not enabled for your organization."),
    provider && chat ? h("div", {}, h("p", { id: "consent-chat-state" }, `This chat: ${label(chat)}`), choices("consent-chat", chat, organizationEnabled, { kind: "chat" }, actions)) : null,
    mcp.map((m, i) => h("div", {}, h("p", {}, `Connected program ${m.clientId}: ${label(m)}`), choices(`consent-mcp-${i}`, m, organizationEnabled, { kind: "mcp", clientId: m.clientId }, actions))));
}
