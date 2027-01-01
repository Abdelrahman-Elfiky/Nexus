#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";
import { HubClient } from "@nexus/protocol";
import { Agent, deleteIdentity, loadOrCreateIdentity } from "./agent.js";
import { AuditLog, verifyAuditLog } from "./audit.js";
import { loadContracts } from "./contracts.js";
import { SourceService } from "./core/sources.js";
import { CoreStore } from "./core/store.js";
import { loadOrCreateKey } from "./security/at-rest.js";
import { installHooks, uninstallHooks } from "./claude/hooks.js";
import { defaultConfig, validateConfig, type AgentConfig, type ProviderType } from "./config.js";
import { defaultHome, homePaths, type HomePaths } from "./home.js";
import { LocalApi } from "./local-api.js";
import { AdminAuth } from "./security/admin.js";
import { openState, StateStore } from "./state.js";
import { readSealedConfig, sealConfig } from "./security/config-seal.js";
import { consoleLogger, type LogLevel } from "./log.js";
import { ProjectGuard } from "./security/paths.js";
import { Grants } from "./security/grants.js";
import { defaultSecretStore } from "./secrets.js";
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from "./util/fsx.js";

const USAGE = `nexus-agent <command> [options]   (global: --home <dir>)

  init --hub-url <wss://…> --hub-name <name> --name <agent name>
  module enable|disable claude-activity|command-execution   frozen optional modules, off by default (passphrase, agent stopped)
  ai-access enable|disable                    let MCP tokens read sources within their grants (off by default)
  config approve                              accept a hand-edited agent.json (passphrase, agent stopped)
  state reset                                 set aside state that failed its integrity check (passphrase)
  grant <tokenId> <sourceId> hidden|schema|aggregates|rows [--ttl <sec>] | grants
  passphrase set | passphrase change          (agent stopped)
  enrol                                       redeem the Hub operator's one-time code (agent stopped)
  mcp-token create <name> --role observer|reader|editor [--values] [--ttl <sec>] | list | revoke <id>
  project add <id> <absolute path> [--label <text>] [--excerpts]     (passphrase, agent stopped)
  source list                                  data sources (changes need the passphrase, agent stopped)
  source add <id> --type file --project <p> --path <rel> [--format json|csv] [--records a.b]
  source add <id> --type http-json --url <url> [--header-name X] [--records a.b] [--allow-private]
  source set-secret <id>        read the header value from stdin
  source test|enable|disable|remove <id>
  source fields <id> [--mask a,b] [--show a,b] [--hide-from-ai a,b]
  source query <id> <query json>   | --file <query.json>
  profile add <id> --provider anthropic|bedrock|vertex|mock --projects a,b [--model <m>] [--label <text>]
  profile set-key <id>          read the API key from stdin (stored in the OS-protected secret store)
  run [--allow-elevated] [--log-level debug|info|warn]
  pair [--role viewer|operator|admin] [--ttl <sec>]
  devices | revoke <deviceId>
  approvals | approve <id> | deny <id>
  hooks install <projectId> | hooks uninstall <projectId>    (passphrase)
  status | stop | retire | identity | audit-verify [--expect <seq>:<hash>]`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
const has = (args: string[], name: string) => args.includes(`--${name}`);

function loadConfig(p: HomePaths): AgentConfig {
  if (!existsSync(p.config)) throw new Error(`no agent config at ${p.config} — run "nexus-agent init" first`);
  return validateConfig(JSON.parse(readFileSync(p.config, "utf8")));
}

function token(path: string): string {
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  const t = randomBytes(32).toString("base64url");
  writeFileAtomic(path, t);
  return t;
}

async function api(p: HomePaths, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  if (!existsSync(p.runtime)) throw new Error("agent is not running (start it with: nexus-agent run)");
  const { port } = readJsonFile<{ port: number }>(p.runtime, { port: 0 });
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { authorization: `Bearer ${readFileSync(p.controlToken, "utf8").trim()}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as unknown;
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `HTTP ${res.status}`);
  return json;
}

/** A change through the running agent: asks for the passphrase each time. */
async function change(p: HomePaths, path: string, body: Record<string, unknown> = {}): Promise<unknown> {
  if (!existsSync(p.runtime)) throw new Error("agent is not running (start it with: nexus-agent run)");
  const passphrase = await readPassphrase();
  endInput();
  return api(p, "POST", path, { ...body, passphrase });
}

async function readSecretFromStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    process.stderr.write("Paste the API key and press Enter (input is hidden): ");
    process.stdin.setRawMode(true);
    let s = "";
    for await (const chunk of process.stdin) {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") { process.stdin.setRawMode(false); process.stderr.write("\n"); return s.trim(); }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f" || ch === "\b") s = s.slice(0, -1);
        else s += ch;
      }
    }
    return s.trim();
  }
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

// One line reader for all non-interactive input, so a passphrase and a later answer can share stdin.
let lines: AsyncIterator<string> | undefined;
let reader: Interface | undefined;
async function nextLine(): Promise<string> {
  if (!lines) {
    reader = createInterface({ input: process.stdin });
    lines = reader[Symbol.asyncIterator]();
  }
  const r = await lines.next();
  return r.done ? "" : r.value;
}
const endInput = (): void => {
  reader?.close();
  process.stdin.pause();
};

/** Never taken from arguments or the environment, both of which other processes can read. */
async function readPassphrase(label = "Admin passphrase"): Promise<string> {
  if (!process.stdin.isTTY) return nextLine();
  process.stderr.write(`${label} (input is hidden): `);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let s = "";
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          process.stdin.off("data", onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stderr.write("\n");
          return resolve(s);
        }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f" || ch === "\b") s = s.slice(0, -1);
        else s += ch;
      }
    };
    process.stdin.on("data", onData);
  });
}

function isRunning(p: HomePaths): boolean {
  const { pid } = readJsonFile<{ pid?: number }>(p.runtime, {});
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false; // stale file
  }
}

function assertStopped(p: HomePaths): void {
  if (isRunning(p)) throw new Error("stop the agent first (nexus-agent stop)");
}

/** For local operations that do not go through the running agent. */
async function localAdmin(p: HomePaths): Promise<AdminAuth> {
  const secrets = defaultSecretStore(p.home);
  return new AdminAuth(secrets, await openState(p.state, secrets)).load();
}

function requireModule(cfg: AgentConfig): void {
  if (!cfg.modules.claudeActivity) throw new Error("this belongs to the frozen claude-activity module, which is off (nexus-agent module enable claude-activity)");
}

/** Every change to what the agent may do goes through here. */
async function requirePassphrase(p: HomePaths): Promise<void> {
  // A running agent owns the state file (and the attempt throttle in it), so it does the checking.
  if (isRunning(p)) {
    await api(p, "POST", "/auth/check", { passphrase: await readPassphrase() });
    return;
  }
  const auth = await localAdmin(p);
  if (!auth.isSet()) throw new Error("set an admin passphrase first: nexus-agent passphrase set");
  if (!(await auth.verify(await readPassphrase()))) throw new Error("wrong passphrase");
}

async function configKey(p: HomePaths): Promise<Buffer> {
  return (await loadOrCreateKey(defaultSecretStore(p.home), "config-mac-key")).key;
}

/** Reads agent.json only if it is the file the administrator last approved. */
async function trustedConfig(p: HomePaths): Promise<AgentConfig> {
  if (!existsSync(p.config)) return loadConfig(p);
  return validateConfig(JSON.parse(readSealedConfig(p.config, await configKey(p))));
}

async function saveConfig(p: HomePaths, cfg: AgentConfig): Promise<void> {
  writeJsonAtomic(p.config, validateConfig(cfg));
  sealConfig(p.config, await configKey(p));
}

/** The Core's sources, opened by the CLI while the agent is stopped. */
async function withSources<T>(p: HomePaths, cfg: AgentConfig, run: (sources: SourceService) => Promise<T>): Promise<T> {
  const secrets = defaultSecretStore(p.home);
  const store = new CoreStore(p.core, (await loadOrCreateKey(secrets, "store-mac-key")).key);
  const audit = new AuditLog(p.audit);
  const grants = new Grants(await openState(p.state, secrets), { principal: () => false, source: () => false });
  const auditKey = await loadOrCreateKey(secrets, "audit-key");
  audit.open(auditKey.key, !auditKey.created);
  try {
    return await run(new SourceService({
      store, secrets, guard: new ProjectGuard(cfg.projects), contracts: loadContracts(),
      audit: (action, detail) => void audit.append({ action, outcome: action === "source.error" ? "error" : "ok", detail }),
      reserved: (id) => cfg.connectors.some((c) => c.id === id),
      resetAccess: (source, what) => grants.dropSource(source, what === "values"),
    }));
  } finally {
    store.close();
  }
}

const csvList = (args: string[], name: string): string[] | undefined => flag(args, name)?.split(",").filter(Boolean);

async function sourceCommand(p: HomePaths, args: string[], out: (v: unknown) => void): Promise<void> {
  const [, sub, id] = args;
  const actions = ["list", "add", "set-secret", "test", "enable", "disable", "remove", "fields", "query"];
  if (!sub || !actions.includes(sub) || (sub !== "list" && (!id || id.startsWith("--")))) throw new Error("usage: source list|add|set-secret|test|enable|disable|remove|fields|query <id>");
  const cfg = await trustedConfig(p);
  if (sub === "list") return out(await withSources(p, cfg, async (s) => s.list()));
  assertStopped(p);
  await requirePassphrase(p);
  if (sub !== "set-secret") endInput();
  await withSources(p, cfg, async (sources) => {
    switch (sub) {
      case "add": {
        const type = flag(args, "type");
        const records = flag(args, "records");
        const path = flag(args, "path");
        const config: Record<string, unknown> = type === "file"
          ? { project: flag(args, "project"), path, format: flag(args, "format") ?? (path?.toLowerCase().endsWith(".csv") ? "csv" : "json") }
          : { url: flag(args, "url"), ...(flag(args, "header-name") ? { headerName: flag(args, "header-name") } : {}), ...(has(args, "allow-private") ? { allowPrivate: true } : {}) };
        if (records) config.records = records;
        const title = flag(args, "title");
        return out(sources.add({ id: id!, type: type ?? "", config, ...(title ? { title } : {}) }));
      }
      case "set-secret": {
        // Piped input: the passphrase was the first line, the value is the next one.
        const value = process.stdin.isTTY ? await readSecretFromStdin() : (await nextLine()).trim();
        endInput();
        await sources.setSecret(id!, "header", value);
        return out(`secret stored for source ${id} (it never leaves this computer)`);
      }
      case "test": return out(await sources.test(id!));
      case "enable": return out(sources.enable(id!));
      case "disable": return out(sources.disable(id!));
      case "remove": {
        await sources.remove(id!);
        return out(`source ${id} removed, with its secrets and grants`);
      }
      case "fields": {
        const masked = csvList(args, "mask"), shown = csvList(args, "show"), hidden = csvList(args, "hide-from-ai");
        return out(sources.setPolicy(id!, { ...(masked ? { masked } : {}), ...(shown ? { shown } : {}), ...(hidden ? { hidden } : {}) }));
      }
      default: {
        const file = flag(args, "file");
        const json = file ? readFileSync(file, "utf8") : args[3];
        if (!json) throw new Error("usage: source query <id> <query json> | --file <query.json>");
        return out(await sources.query(id!, JSON.parse(json.replace(/^\uFEFF/, ""))));
      }
    }
  });
}

async function main(argv: string[]): Promise<void> {
  const home = flag(argv, "home") ?? defaultHome();
  const args = argv.filter((_a, i) => argv[i - 1] !== "--home" && argv[i] !== "--home");
  const p = homePaths(home);
  const [cmd, sub, ...rest] = args;
  const out = (v: unknown): void => { process.stdout.write((typeof v === "string" ? v : JSON.stringify(v, null, 2)) + "\n"); };

  switch (cmd) {
    case "passphrase": {
      assertStopped(p);
      const auth = await localAdmin(p);
      if (sub === "set" && auth.isSet()) throw new Error("a passphrase is already set; use: passphrase change");
      if (sub === "change") {
        if (!(await auth.verify(await readPassphrase("Current passphrase")))) throw new Error("wrong passphrase");
      } else if (sub !== "set") throw new Error("usage: passphrase set|change");
      const next = await readPassphrase("New passphrase");
      if (process.stdin.isTTY && (await readPassphrase("Repeat it")) !== next) throw new Error("the passphrases differ");
      await auth.set(next);
      endInput();
      return out("admin passphrase saved (only a salted hash is stored)");
    }
    case "source": return sourceCommand(p, args, out);
    case "enrol": {
      assertStopped(p);
      const cfg = await trustedConfig(p);
      await requirePassphrase(p);
      if (process.stdin.isTTY) process.stderr.write("Enrolment code from the Hub operator: ");
      const code = (await nextLine()).trim();
      endInput();
      const client = new HubClient({ url: cfg.hub.url, hubName: cfg.hub.name, identity: await loadOrCreateIdentity(defaultSecretStore(home)), reconnect: false });
      try {
        await client.connect();
        await client.enrol(code);
      } finally {
        client.close();
      }
      return out("enrolled at the hub");
    }
    case "mcp-token": {
      if (sub === "list") return out(await api(p, "GET", "/mcp/tokens"));
      if (sub === "revoke" && rest[0]) return out(await change(p, "/mcp/tokens/revoke", { id: rest[0] }));
      if (sub !== "create" || !rest[0]) throw new Error("usage: mcp-token create <name> --role <role> | list | revoke <id>");
      const ttl = flag(args, "ttl");
      return out(await change(p, "/mcp/tokens", { name: rest[0], role: flag(args, "role"), ...(has(args, "values") ? { values: true } : {}), ...(ttl ? { ttlSec: Number(ttl) } : {}) }));
    }
    case "init": {
      if (existsSync(p.config)) throw new Error(`config already exists at ${p.config}`);
      const url = flag(args, "hub-url"), name = flag(args, "hub-name"), agentName = flag(args, "name");
      if (!url || !name || !agentName) throw new Error("init needs --hub-url, --hub-name and --name");
      // A home that was used before is not a new installation, whatever files are missing.
      const secrets = defaultSecretStore(p.home);
      const used = (await secrets.has("state-mac-key")) || (await secrets.has("identity")) || (await secrets.has("admin-verifier"));
      if (!used) await openState(p.state, secrets, true).then((st) => st.save());
      // Once a passphrase exists, deleting agent.json must not allow a fresh one with another hub.
      if (await secrets.has("admin-verifier")) {
        assertStopped(p);
        await requirePassphrase(p);
        endInput();
      }
      await saveConfig(p, defaultConfig(agentName, url, name));
      const id = await loadOrCreateIdentity(defaultSecretStore(home));
      return out(`Agent initialised in ${home}\nAgent id: ${id.id}`);
    }
    case "project": {
      if (sub !== "add" || rest.length < 2) throw new Error("usage: project add <id> <absolute path> [--label x] [--excerpts]");
      assertStopped(p);
      const cfg = await trustedConfig(p);
      await requirePassphrase(p);
      endInput();
      const spec = { id: rest[0]!, label: flag(args, "label") ?? rest[0]!, path: resolve(rest[1]!), ...(has(args, "excerpts") ? { excerpts: true } : {}) };
      new ProjectGuard([spec]); // validates id + existence
      cfg.projects = [...cfg.projects.filter((x) => x.id !== spec.id), spec];
      await saveConfig(p, cfg);
      return out(`project ${spec.id} → ${spec.path}`);
    }
    case "profile": {
      if (sub !== "add" && sub !== "set-key") throw new Error("usage: profile add|set-key");
      assertStopped(p);
      const cfg = await trustedConfig(p);
      requireModule(cfg);
      await requirePassphrase(p);
      if (sub === "add") endInput();
      if (sub === "add") {
        const id = rest[0];
        const provider = flag(args, "provider") as ProviderType | undefined;
        if (!id || !provider) throw new Error("usage: profile add <id> --provider … --projects a,b");
        const model = flag(args, "model");
        cfg.profiles = [...cfg.profiles.filter((x) => x.id !== id), {
          id, label: flag(args, "label") ?? id, provider, projects: (flag(args, "projects") ?? "").split(",").filter(Boolean),
          ...(provider === "anthropic" ? { credentialRef: `profile.${id}.apikey` } : {}), ...(model ? { model } : {}),
        }];
        await saveConfig(p, cfg);
        return out(`profile ${id} saved${provider === "anthropic" ? ` — now run: nexus-agent profile set-key ${id}` : ""}`);
      }
      if (sub === "set-key") {
        const prof = cfg.profiles.find((x) => x.id === rest[0]);
        if (!prof?.credentialRef) throw new Error("unknown profile or profile without credential");
        // Piped input: the passphrase was the first line, the key is the next one.
        const key = process.stdin.isTTY ? await readSecretFromStdin() : (await nextLine()).trim();
        endInput();
        if (key.length < 8) throw new Error("that does not look like a key");
        await defaultSecretStore(home).set(prof.credentialRef, key);
        return out(`key stored for profile ${prof.id} (it never leaves this machine)`);
      }
      throw new Error("usage: profile add|set-key");
    }
    case "run": {
      const cfg = await trustedConfig(p);
      if (has(args, "allow-elevated")) {
        await requirePassphrase(p);
        endInput();
      }
      const secrets = defaultSecretStore(home);
      const identity = await loadOrCreateIdentity(secrets);
      const log = consoleLogger((flag(args, "log-level") as LogLevel | undefined) ?? "info");
      let localApi: LocalApi | undefined;
      const agent = new Agent({
        config: cfg, identity, secrets, statePath: p.state, corePath: p.core, auditPath: p.audit, log,
        allowElevated: has(args, "allow-elevated"),
        awaitHub: false,
        onPairingPending: (pp) => log.info("pair", `request from "${pp.name}" (${pp.platform}) — SAS ${pp.sas}; confirm with: nexus-agent pair (or approve in the waiting pair command)`),
        onShutdown: (reason) => {
          log.info("agent", `stopped (${reason})`);
          void localApi?.stop().finally(() => { rmSync(p.runtime, { force: true }); process.exit(0); });
        },
      });
      await agent.start();
      localApi = new LocalApi({ agent, port: cfg.local.port, controlToken: token(p.controlToken), hookToken: token(p.hookToken) });
      const port = await localApi.start();
      writeJsonAtomic(p.runtime, { port, pid: process.pid });
      log.info("agent", `running as ${identity.id.slice(0, 8)}… local API on 127.0.0.1:${port}`);
      const stop = () => void agent.shutdown("signal");
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      return;
    }
    case "pair": {
      const role = flag(args, "role");
      const ttl = flag(args, "ttl");
      const passphrase = await readPassphrase();
      const offer = (await api(p, "POST", "/pair", { passphrase, ...(role ? { role } : {}), ...(ttl ? { ttlSec: Number(ttl) } : {}) })) as { code: string; expiresAt: number };
      out(`Pairing code (valid until ${new Date(offer.expiresAt * 1000).toLocaleTimeString()}):\n\n${offer.code}\n\nEnter or scan it in the Nexus app. Waiting for the device…`);
      const deadline = offer.expiresAt * 1000;
      while (Date.now() < deadline) {
        const pending = (await api(p, "GET", "/pair/pending")) as { id: string; name: string; platform: string; sas: string; role: string }[];
        const pp = pending[0];
        if (pp) {
          process.stderr.write(`\nDevice "${pp.name}" (${pp.platform}) wants to pair as ${pp.role}.\nDoes the app show the code ${pp.sas}? [y/N] `);
          if (process.stdin.isTTY) process.stdin.resume();
          const ans = await nextLine();
          endInput();
          const r = await api(p, "POST", "/pair/confirm", { passphrase, id: pp.id, accept: /^y(es)?$/i.test(ans.trim()) });
          return out(r);
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      endInput();
      throw new Error("pairing code expired");
    }
    case "module": {
      const key = rest[0] === "claude-activity" ? "claudeActivity" : rest[0] === "command-execution" ? "commandExecution" : undefined;
      if ((sub !== "enable" && sub !== "disable") || !key) throw new Error("usage: module enable|disable claude-activity|command-execution");
      assertStopped(p);
      const cfg = await trustedConfig(p);
      await requirePassphrase(p);
      endInput();
      cfg.modules[key] = sub === "enable";
      await saveConfig(p, cfg);
      return out(`module ${rest[0]} ${sub}d`);
    }
    case "ai-access": {
      if (sub !== "enable" && sub !== "disable") throw new Error("usage: ai-access enable|disable");
      assertStopped(p);
      const cfg = await trustedConfig(p);
      await requirePassphrase(p);
      endInput();
      cfg.aiRead = sub === "enable";
      await saveConfig(p, cfg);
      return out(`AI read access ${sub}d`);
    }
    case "config": {
      if (sub !== "approve") throw new Error("usage: config approve");
      assertStopped(p);
      const cfg = loadConfig(p);
      await requirePassphrase(p);
      endInput();
      sealConfig(p.config, await configKey(p));
      return out({ approved: true, projects: cfg.projects.map((x) => x.path), commands: cfg.commands.map((x) => x.argv.join(" ")), modules: cfg.modules, aiRead: cfg.aiRead, connectors: cfg.connectors.map((x) => x.type), hub: cfg.hub.url });
    }
    case "state": {
      if (sub !== "reset") throw new Error("usage: state reset");
      assertStopped(p);
      const secrets = defaultSecretStore(home);
      // The damaged state cannot hold the throttle, so it has its own small file.
      const throttlePath = `${p.state}.reset-throttle`;
      const throttle = { data: readJsonFile<{ adminThrottle?: { fails: number; until: number } }>(throttlePath, {}), save: () => writeJsonAtomic(throttlePath, throttle.data) };
      const auth = await new AdminAuth(secrets, throttle).load();
      if (!(await auth.verify(await readPassphrase()))) throw new Error("wrong passphrase");
      endInput();
      const stamp = Date.now();
      for (const f of [p.state, `${p.state}.anchor`]) if (existsSync(f)) renameSync(f, `${f}.rejected-${stamp}`);
      new StateStore(p.state).open((await loadOrCreateKey(secrets, "state-mac-key")).key, true).save();
      return out("state reset. Old files were kept with a .rejected suffix. Pair your devices again and recreate MCP tokens. Revoked devices stay revoked.");
    }
    case "grants": return out(await api(p, "GET", "/grants"));
    case "grant": {
      const [source, level] = rest;
      if (!sub || !source || !level) throw new Error("usage: grant <tokenId> <sourceId> <level> [--ttl <sec>]");
      const ttl = flag(args, "ttl");
      return out(await change(p, "/grants", { principal: sub, source, level, ...(ttl ? { expiresInSec: Number(ttl) } : {}) }));
    }
    case "devices": return out(await api(p, "GET", "/devices"));
    case "revoke": if (!sub) throw new Error("usage: revoke <deviceId>"); return out(await change(p, "/devices/revoke", { id: sub }));
    case "approvals": return out(await api(p, "GET", "/approvals"));
    case "approve": case "deny":
      if (!sub) throw new Error(`usage: ${cmd} <approvalId>`);
      return out(await change(p, "/approvals/decide", { id: sub, approve: cmd === "approve" }));
    case "hooks": {
      if (sub !== "install" && sub !== "uninstall") throw new Error("usage: hooks install|uninstall <projectId>");
      const cfg = await trustedConfig(p);
      if (sub === "install") requireModule(cfg); // removing hooks is always allowed
      const proj = new ProjectGuard(cfg.projects).get(rest[0]);
      await requirePassphrase(p);
      endInput();
      if (sub === "install") {
        const relay = fileURLToPath(new URL("./hook-relay.js", import.meta.url));
        const r = installHooks(proj.root, `"${process.execPath}" "${relay}" --home "${home}"`);
        return out(`Claude Code hooks added to ${r.path} (${r.added} events). Remove with: nexus-agent hooks uninstall ${proj.id}`);
      }
      if (sub === "uninstall") {
        const r = uninstallHooks(proj.root);
        return out(`removed ${r.removed} Nexus hook entries from ${r.path}`);
      }
      throw new Error("usage: hooks install|uninstall <projectId>");
    }
    case "status": return out(await api(p, "GET", "/status"));
    case "stop": return out(await change(p, "/shutdown"));
    case "retire": {
      const r = await change(p, "/retire");
      await new Promise((res) => setTimeout(res, 1500));
      await deleteIdentity(defaultSecretStore(home));
      return out({ ...(r as object), identityDeleted: true });
    }
    case "identity": return out((await loadOrCreateIdentity(defaultSecretStore(home))).id);
    case "audit-verify": {
      // --expect <seq>:<hash> checks that an earlier noted head is still in the log (detects rollback).
      const m = flag(args, "expect")?.match(/^(\d+):([0-9a-f]{64})$/);
      const secrets = defaultSecretStore(home);
      if (!(await secrets.has("audit-key"))) throw new Error("no audit key yet: the agent has not been started in this home");
      const { key } = await loadOrCreateKey(secrets, "audit-key");
      const v = verifyAuditLog(p.audit, key, m ? { seq: Number(m[1]), h: m[2]! } : undefined);
      if (!v.ok || v.incidents > 0) process.exitCode = 1;
      return out(v);
    }
    default:
      return out(USAGE);
  }
}

main(process.argv.slice(2)).catch((e: Error) => {
  process.stderr.write(`error: ${e.message}\n`);
  process.exit(1);
});
