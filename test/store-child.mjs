// A separate Node.js process for the concurrency and crash tests. Synthetic data in the test's own folder only.
// It imports each module only when a mode needs it, so that the race tests can also be run against older code.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [mode, dir, arg = "", count = "300"] = process.argv.slice(2);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const flag = (name) => writeFileSync(`${dir}/${name}`, "");
const until = (name) => { while (!existsSync(`${dir}/${name}`)) nap(5); };
const file = `${dir}/store.json`;
const store = async () => new (await import("../src/store.mjs")).Store(file);
const errors = {};
const attempt = (fn) => { try { fn(); return true; } catch (e) { const k = e?.code ?? e?.name; errors[k] = (errors[k] ?? 0) + 1; return false; } };
const say = (value) => console.log(JSON.stringify({ ...value, errors }));

if (mode === "hold") {
  // Stops in the middle of a write; on release makes the change named in `arg` as part of that same write.
  const s = await store();
  s.change((d) => {
    flag("entered"); until("go");
    const [what, user, extra] = arg.split(":");
    if (what === "disconnect" || what === "reconnected") {
      d.revoked[`${user}|${extra}`] = what === "disconnect";
      (d.connectionEpochs ??= {})[`${user}|${extra}`] = `changed-${what}-${Math.random()}`; // every real change gets a new mark
    }
    if (what === "demote") d.roles[`${user}|${extra}`] = "viewer";
    if (what === "chown") d.groups[user].ownerId = "someone_else";
    d.seeded.held = true;
  });
} else if (mode === "disconnect" || mode === "reconnect") {
  (await store()).setRevoked("synthetic-user", arg || "client_test", mode === "disconnect"); say({});
} else if (mode === "demote") {
  (await store()).setRole("synthetic-user", "synthetic-org", "viewer"); say({});
} else if (mode === "churn") {
  const s = await store(); until("start");
  for (let i = 0; i < Number(count); i++) { attempt(() => s.change((d) => { d.seeded[`x${i % 5}`] = true; })); nap(1); }
  say({});
} else if (mode === "revoke-many") {
  const s = await store(), ok = []; until("start");
  for (let i = 0; i < Number(count); i++) { if (attempt(() => s.setRevoked(`u${i}`, "client_test", true))) ok.push(i); nap(1); }
  say({ acknowledged: ok.length, lost: ok.filter((i) => !s.isRevoked(`u${i}`, "client_test")).length });
} else if (mode === "read") {
  const s = await store(); let reads = 0, forgot = 0; until("start");
  while (!existsSync(`${dir}/stop`)) attempt(() => { reads++; if (!s.isRevoked("already", "client_test")) forgot++; });
  say({ reads, forgot });
} else if (mode === "die-mid-replace") {
  // Has written and flushed its temporary file, and is about to rename it over the store.
  const { replaceFile, withLock } = await import("../src/file-lock.mjs");
  withLock(file, () => replaceFile(file, `${readFileSync(file, "utf8")} `, { rename: () => { flag("entered"); until("never"); } }));
} else if (mode === "disable-orgs" || mode === "chat-append") {
  until("start");
  if (mode === "disable-orgs") {
    const { createSwitches } = await import("../src/switches.mjs");
    const switches = createSwitches(`${dir}/switches.json`, { audit: { append: () => true } });
    let done = 0;
    for (let i = Number(arg); i < 60; i += 2) if (switches.disableOrg(`org_${i}`)) done++;
    say({ done });
  } else {
    const { ConversationStore } = await import("../src/conversations.mjs");
    const chats = new ConversationStore(`${dir}/conversations.json`);
    for (let i = 0; i < Number(count); i++) attempt(() => chats.append(arg, { role: "user", text: "synthetic", status: "saved" }));
    say({});
  }
}
