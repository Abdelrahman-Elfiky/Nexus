// Nexus-side authorization changes (the part Clerk does not do).
//   node src/admin.mjs list | viewer <userId> <orgId> | editor <userId> <orgId> | disconnect <userId> <clientId> | reconnect <userId> <clientId>
//   node src/admin.mjs egress status | global-on | global-off | org-enable <orgId> <days> | org-enable-standing <orgId> --i-understand-no-expiry | org-disable <orgId>   (operator only)
//   node src/admin.mjs label <clientId>   prints the pseudonym that logs show for a client id. Offline: it reads and changes nothing.
import { clientLabel } from "./log-safe.mjs";

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "label") {
  // Handled before the store and configuration are even loaded. An invalid id is not echoed back.
  const label = b === undefined ? clientLabel(a) : null;
  if (label) console.log(label);
  else { console.error("usage: node src/admin.mjs label <clientId>"); process.exitCode = 2; }
} else if (cmd === "egress") {
  // The operator's external-AI switches. Running this command is the operator's authority: it needs write access to data/.
  const { ROOT } = await import("./config.mjs");
  const { createSwitches } = await import("./switches.mjs");
  const { createAudit } = await import("./audit.mjs");
  const switches = createSwitches(`${ROOT}data/egress-switches.json`, { audit: createAudit(`${ROOT}data/consent-audit.jsonl`) });
  const [, action, org, days] = process.argv.slice(2);
  if (action === "status") console.log(JSON.stringify(switches.status(), null, 2));
  else {
    const done = action === "global-on" ? switches.setGlobal(true) : action === "global-off" ? switches.setGlobal(false)
      : action === "org-enable" && org ? switches.enableOrg(org, Number(days)) : action === "org-disable" && org ? switches.disableOrg(org)
      // A standing (no expiry) authorization for exactly ONE workspace. It needs the explicit flag and nothing else after it.
      : action === "org-enable-standing" && org && days === "--i-understand-no-expiry" && process.argv.length === 6 ? switches.enableOrgStanding(org) : null;
    if (done === null) { console.error("usage: node src/admin.mjs egress status | global-on | global-off | org-enable <orgId> <days 1-30> | org-enable-standing <orgId> --i-understand-no-expiry | org-disable <orgId>"); process.exitCode = 2; }
    else if (!done) { console.error("not confirmed: nothing was switched on; a switch-off may have applied without an audit line (check with: egress status)"); process.exitCode = 1; }
    else console.log(action === "org-enable-standing" ? `done: standing authorization (no expiry) for workspace ${org} only; turn it off with: egress org-disable ${org}` : "done");
  }
} else {
  const { ROOT } = await import("./config.mjs");
  const { Store } = await import("./store.mjs");
  // The operator waits longer for the lock than a request does.
  const store = new Store(`${ROOT}data/store.json`, { lockTimeoutMs: 30000 });
  const change = (cmd === "viewer" || cmd === "editor") && a && b ? () => store.setRole(a, b, cmd)
    : (cmd === "disconnect" || cmd === "reconnect") && a && b ? () => store.setRevoked(a, b, cmd === "disconnect") : null;
  if (cmd !== "list" && !change) { console.error("usage: see the top of src/admin.mjs"); process.exit(2); }
  try {
    if (change) { change(); console.log("done"); }
    else console.log(JSON.stringify({ ...store.read(), dashboards: store.list().map((d) => ({ id: d.id, owner: d.ownerId, org: d.orgId, title: d.definition.title, revision: d.definition.revision })) }, null, 2));
  } catch (e) {
    // Only a code or a name: a parse error's message can quote the file.
    console.error(`${change ? "NOT APPLIED" : "could not read the store"}: ${e?.code ?? e?.name}`);
    process.exitCode = 1;
  }
}
