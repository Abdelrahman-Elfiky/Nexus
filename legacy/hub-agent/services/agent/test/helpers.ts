import { existsSync } from "node:fs";
import { openState } from "../src/state.js";
import {
  buildPairRequest, decodeInner, encodeInner, fromUtf8, generateIdentity, HubClient, initiatorFinish, initiatorStart,
  newMessageId, open, parsePairingCode, publicIdentityFromJson, seal, tokenHash, utf8,
  type Envelope, type Identity, type InnerMessage, type InitiatorState, type PublicIdentity, type SecureChannel,
} from "@nexus/protocol";
import { HubServer, memoryLogger as hubLogger, RecordingPush, SqliteStore } from "@nexus/hub";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type AgentOptions } from "../src/agent.js";
import { defaultConfig, type AgentConfig } from "../src/config.js";
import { memoryLogger } from "../src/log.js";
import { MemorySecretStore } from "../src/secrets.js";
import type { Role } from "../src/security/roles.js";

export const HUB_NAME = "agent-test-hub";
export const nowSec = () => Math.floor(Date.now() / 1000);

export async function waitFor<T>(fn: () => T | undefined | false | null, timeoutMs = 4000, what = "condition"): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ hub

/** Running test hubs by URL, so an agent can be registered without the enrolment round trip. */
const hubStores = new Map<string, SqliteStore>();
/** Cheap hashing for tests; production parameters are asserted in p1s.test.ts. */
export const TEST_SCRYPT = { N: 2 ** 10, r: 8, p: 1 };

export interface HubFixture {
  hub: HubServer;
  store: SqliteStore;
  port: number;
  url: string;
  dbPath: string;
  logs: string[];
  stop(): Promise<void>;
}

export async function startHub(opts: { port?: number; dbPath?: string } = {}): Promise<HubFixture> {
  const t0 = Date.now();
  try {
    return await startHubInner(opts);
  } finally {
    const ms = Date.now() - t0;
    if (ms > 2000) process.stderr.write(`[test-setup] startHub took ${ms} ms\n`);
  }
}

async function startHubInner(opts: { port?: number; dbPath?: string } = {}): Promise<HubFixture> {
  const dbPath = opts.dbPath ?? ":memory:";
  const store = new SqliteStore(dbPath);
  const logger = hubLogger();
  const hub = new HubServer({ hubName: HUB_NAME, host: "127.0.0.1", port: opts.port ?? 0 }, { store, push: new RecordingPush(), logger });
  const port = await hub.start();
  let stopped = false;
  hubStores.set(`ws://127.0.0.1:${port}/v1`, store);
  return {
    hub, store, port, url: `ws://127.0.0.1:${port}/v1`, dbPath, logs: (logger as unknown as { lines: string[] }).lines,
    async stop() {
      if (stopped) return;
      stopped = true;
      await hub.stop();
      store.close();
    },
  };
}

// ------------------------------------------------------------------ temp workspace

export interface Workspace {
  dir: string;
  projectA: string;
  projectB: string;
  outside: string;
  cleanup(): void;
}

/** Two projects + a directory outside them that holds a "secret", and links that point outside. */
export function makeWorkspace(): Workspace {
  const t0 = Date.now();
  const w = makeWorkspaceInner();
  const ms = Date.now() - t0;
  if (ms > 2000) process.stderr.write(`[test-setup] makeWorkspace took ${ms} ms (slow file system)\n`);
  return w;
}

function makeWorkspaceInner(): Workspace {
  // A refused junction has been seen to stay refused at one path, so each attempt uses a new folder.
  for (let attempt = 1; ; attempt++) {
    const dir = mkdtempSync(join(tmpdir(), "nexus-agent-"));
    try {
      return fillWorkspace(dir);
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      if ((e as NodeJS.ErrnoException).code !== "EPERM" || attempt >= 6) throw e;
      process.stderr.write(`[test-setup] junction refused (EPERM), attempt ${attempt}; retrying in a new folder\n`);
      pause(1000 * attempt);
    }
  }
}

const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * A directory junction (no administrator rights needed on Windows). Never skipped: the escape tests
 * mean nothing unless the link exists and really leads to the target, so both are checked here.
 */
export function makeJunction(target: string, link: string): void {
  symlinkSync(target, link, "junction");
  if (realpathSync(link) !== realpathSync(target)) throw new Error("the test junction does not lead to its target");
}

function fillWorkspace(dir: string): Workspace {
  const projectA = join(dir, "projA");
  const projectB = join(dir, "projB");
  const outside = join(dir, "outside");
  for (const d of [projectA, projectB, outside, join(projectA, "src"), join(projectA, ".git")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(projectA, "README.md"), "# Project A\napi_key = sk-ant-api03-THISISASECRETKEYVALUE1234567890\nhello\n");
  writeFileSync(join(projectA, "src", "app.ts"), "export const x = 1;\n");
  writeFileSync(join(projectA, ".env"), "ANTHROPIC_API_KEY=sk-ant-api03-SHOULDNEVERLEAVE000000000\n");
  writeFileSync(join(projectA, ".git", "config"), "[remote]\n url = https://user:ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@github.com/x\n");
  writeFileSync(join(projectA, "report.json"), JSON.stringify({ build: { status: "green", tests: { passed: 41, failed: 1 } }, token: "abc-secret-token-value" }));
  writeFileSync(join(projectA, "bin.dat"), Buffer.from([1, 2, 0, 3]));
  writeFileSync(join(projectB, "notes.txt"), "project b\n");
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET outside the project\n");
  makeJunction(outside, join(projectA, "escape"));
  return { dir, projectA, projectB, outside, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// ------------------------------------------------------------------ agent

export const MOCK_API_KEY = "sk-ant-api03-MOCKKEY-not-real-0123456789abcdefABCDEF";

export function baseConfig(hubUrl: string, ws: Workspace, name = "test-agent"): AgentConfig {
  const c = defaultConfig(name, hubUrl, HUB_NAME);
  c.projects = [
    { id: "proj-a", label: "Project A", path: ws.projectA, excerpts: true },
    { id: "proj-b", label: "Project B", path: ws.projectB },
  ];
  c.profiles = [
    { id: "mock", label: "Mock", provider: "mock", projects: ["proj-a", "proj-b"], mock: { steps: 2, stepMs: 20 } },
  ];
  c.commands = [
    { id: "hello", label: "Say hello", project: "proj-a", argv: [process.execPath, "-e", "console.log('hello ' + (process.env.NEXUS_TEST_SECRET || 'no-secret') + ' sk-ant-api03-LEAKEDINOUTPUT0000000000')"] },
    { id: "clean", label: "Delete build dir", project: "proj-a", destructive: true, minRole: "operator", argv: [process.execPath, "-e", "require('fs').rmSync('build',{recursive:true,force:true}); console.log('cleaned')"] },
    { id: "echo", label: "Check ref names", project: "proj-a", argv: ["git", "check-ref-format", "--allow-onelevel"], maxArgs: 2, argPattern: "[a-z0-9]{1,16}" },
  ];
  c.limits = { maxConcurrentTasks: 4, maxQueuedTasks: 50 };
  // The frozen modules are off in real installations; their own tests switch them on.
  c.modules = { claudeActivity: true, commandExecution: true };
  c.connectors = [{ id: "claude", type: "claude-overview" }, { id: "agent", type: "agent-status" }];
  c.policy = { destructiveApproval: "paired", localApprovalMethods: ["agent.shutdown"], defaultRole: "operator" };
  return c;
}

export interface TestAgent {
  agent: Agent;
  secrets: MemorySecretStore;
  logs: string[];
  stop(): Promise<void>;
}

export async function startAgent(config: AgentConfig, extra: Partial<AgentOptions> & { enrolled?: boolean } = {}): Promise<TestAgent> {
  const secrets = (extra.secrets as MemorySecretStore | undefined) ?? new MemorySecretStore();
  const log = memoryLogger();
  const identity = extra.identity ?? generateIdentity();
  const store = hubStores.get(config.hub.url);
  if (extra.enrolled !== false && store && !store.coreAccount(identity.id)) store.addMember(`acct-${identity.id}`, identity.id, "core", nowSec());
  const agent = new Agent({
    scryptParams: TEST_SCRYPT,
    config, identity, secrets, statePath: null, auditPath: null, log,
    reconnect: true, backoff: { minMs: 50, maxMs: 300 }, elevatedCheck: () => false,
    ...extra,
  });
  // What `init` does for a real installation: create the state once.
  if (extra.statePath && !existsSync(extra.statePath) && !existsSync(`${extra.statePath}.anchor`)) (await openState(extra.statePath, secrets, true)).save();
  await agent.start();
  await waitFor(() => agent.link.state === "ready", 4000, "agent ready");
  return { agent, secrets, logs: log.lines, stop: () => agent.shutdown("test end") };
}

// ------------------------------------------------------------------ scripted app (stands in for the Flutter app)

export interface Response {
  r?: unknown;
  e?: { code: string; message: string; data?: Record<string, unknown> };
}

export class TestApp {
  readonly identity: Identity;
  readonly client: HubClient;
  readonly events: { topic: string; d: unknown; via: string }[] = [];
  /** Every decrypted plaintext this app received — used to assert nothing secret ever arrived. */
  readonly plaintexts: string[] = [];
  readonly rawEnvelopes: Envelope[] = [];
  agent?: PublicIdentity;
  /** Every agent this device has paired with, by id (a phone talks to many agents). */
  readonly agents = new Map<string, PublicIdentity>();
  /** One live session per agent, as the real app keeps. `channel` is the current agent's. */
  private readonly channels = new Map<string, SecureChannel>();
  get channel(): SecureChannel | undefined {
    return this.agent ? this.channels.get(this.agent.id) : undefined;
  }
  set channel(ch: SecureChannel | undefined) {
    if (this.agent && ch) this.channels.set(this.agent.id, ch);
    else if (this.agent) this.channels.delete(this.agent.id);
  }
  private hsState?: InitiatorState;
  private hsDone?: (ch: SecureChannel) => void;
  private readonly waiting = new Map<string, (r: Response) => void>();

  constructor(hubUrl: string, readonly name = "Test phone", identity?: Identity) {
    this.identity = identity ?? generateIdentity();
    this.client = new HubClient({
      url: hubUrl, hubName: HUB_NAME, identity: this.identity, reconnect: true, minBackoffMs: 50, maxBackoffMs: 300, requestTimeoutMs: 4000,
      onDeliver: (env) => this.onDeliver(env),
      onPresence: (peer, online) => { if (!online) this.channels.delete(peer); },
    });
  }

  async connect(): Promise<this> {
    await this.client.connect();
    return this;
  }

  close(): void {
    this.client.close();
  }

  private onDeliver(env: Envelope): void {
    this.rawEnvelopes.push(env);
    let inner: InnerMessage | undefined;
    if (env.mode === "hs") {
      if (this.hsState && this.hsDone) {
        const ch = initiatorFinish(this.hsState, env.body, nowSec());
        this.channels.set(env.from, ch);
        this.hsDone(ch);
        delete this.hsState;
      }
      return;
    }
    if (env.mode === "sealed") {
      const o = open({ recipient: this.identity, senderId: env.from, messageId: env.id, ts: env.ts, body: env.body, ...(this.agents.get(env.from) ?? (this.agent?.id === env.from ? this.agent : undefined) ? { expectedSenderKpk: (this.agents.get(env.from) ?? this.agent!).kpk } : {}) });
      this.plaintexts.push(fromUtf8(o.plaintext));
      inner = decodeInner(o.plaintext);
    } else if (env.mode === "session" && this.channels.has(env.from)) {
      const pt = this.channels.get(env.from)!.decrypt({ c: env.body.c, ct: env.body.ct });
      this.plaintexts.push(fromUtf8(pt));
      inner = decodeInner(pt);
    }
    if (!inner) return;
    if (inner.k === "evt") {
      this.events.push({ topic: inner.topic, d: inner.d, via: env.mode });
      if (inner.topic === "pair.accepted") {
        this.agent = publicIdentityFromJson((inner.d as { agent: unknown }).agent);
        this.agents.set(this.agent.id, this.agent);
      }
    } else if (inner.k === "res") {
      const w = this.waiting.get(inner.id);
      if (w) {
        this.waiting.delete(inner.id);
        w(inner as Response);
      }
    }
  }

  /** Sends the pairing request for `code` (the app side of protocol.md §4). Returns the SAS the app would show. */
  async sendPairRequest(code: string, platform = "android"): Promise<{ sas: string; agentId: string }> {
    const parsed = parsePairingCode(code, nowSec());
    // The offer carries the agent's public keys (obtained out of band): from now on sealed messages from it
    // are verified against THESE keys, also when this device is already paired with another agent.
    this.agent = parsed.agent;
    this.agents.set(parsed.agent.id, parsed.agent);
    const req = buildPairRequest(this.identity, parsed, this.name, platform);
    const id = newMessageId();
    const ts = nowSec();
    const body = seal({ sender: this.identity, recipientId: parsed.agent.id, recipientKpk: parsed.agent.kpk, messageId: id, ts, plaintext: utf8(JSON.stringify(req)) });
    await this.client.pairSend(tokenHash(parsed.token), { v: 1, id, from: this.identity.id, to: parsed.agent.id, ts, mode: "sealed", body });
    const { shortAuthString } = await import("@nexus/protocol");
    return { sas: shortAuthString(parsed.agent.spk, this.identity.spk, parsed.token), agentId: parsed.agent.id };
  }

  async handshake(): Promise<SecureChannel> {
    if (!this.agent) throw new Error("not paired");
    const s = initiatorStart({ me: this.identity, peer: this.agent, now: nowSec() });
    this.hsState = s.state;
    const p = new Promise<SecureChannel>((resolve) => (this.hsDone = resolve));
    await this.client.send({ v: 1, id: newMessageId(), from: this.identity.id, to: this.agent.id, ts: nowSec(), mode: "hs", body: s.wire });
    return Promise.race([p, sleep(3000).then(() => { throw new Error("handshake timed out"); })]);
  }

  /** Builds the envelope for a request (exposed so tests can replay / tamper with it). */
  buildRequest(method: string, params: Record<string, unknown>, via: "session" | "sealed", life: { iat?: number; ttl?: number; id?: string } = {}): { env: Envelope; reqId: string } {
    if (!this.agent) throw new Error("not paired");
    const reqId = life.id ?? newMessageId();
    const iat = life.iat ?? nowSec();
    const pt = encodeInner({ k: "req", id: reqId, m: method, p: params, iat, exp: iat + (life.ttl ?? 60) });
    const id = newMessageId();
    const ts = nowSec();
    if (via === "session") {
      if (!this.channel) throw new Error("no session");
      const f = this.channel.encrypt(pt);
      return { reqId, env: { v: 1, id, from: this.identity.id, to: this.agent.id, ts, mode: "session", body: { sid: this.channel.sidB64, c: f.c, ct: f.ct } } };
    }
    const body = seal({ sender: this.identity, recipientId: this.agent.id, recipientKpk: this.agent.kpk, messageId: id, ts, plaintext: pt });
    return { reqId, env: { v: 1, id, from: this.identity.id, to: this.agent.id, ts, mode: "sealed", body } };
  }

  waitResponse(reqId: string, timeoutMs = 4000): Promise<Response> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiting.delete(reqId); reject(new Error(`no response to ${reqId}`)); }, timeoutMs);
      this.waiting.set(reqId, (r) => { clearTimeout(t); resolve(r); });
    });
  }

  async call(method: string, params: Record<string, unknown> = {}, via: "session" | "sealed" = "session", timeoutMs = 4000): Promise<Response> {
    if (via === "session" && !this.channel) await this.handshake();
    const { env, reqId } = this.buildRequest(method, params, via);
    const p = this.waitResponse(reqId, timeoutMs);
    p.catch(() => undefined); // handled below; avoids an unhandled rejection if send() throws first
    try {
      await this.client.send(env);
    } catch (e) {
      this.waiting.delete(reqId);
      throw e;
    }
    return p;
  }

  /** Sends one command with chosen id and timestamps (for confirming, replaying and expiry tests). */
  async send(method: string, params: Record<string, unknown>, life: { id?: string; iat?: number; ttl?: number } = {}): Promise<Response> {
    if (!this.channel) await this.handshake();
    const { env, reqId } = this.buildRequest(method, params, "session", life);
    const p = this.waitResponse(reqId);
    await this.client.send(env);
    return p;
  }

  /** A destructive method: ask, have someone ELSE approve (`approve`), then send the SAME command again. */
  async callConfirmed(method: string, params: Record<string, unknown>, approve: (id: string) => unknown): Promise<Response> {
    const life = { id: newMessageId(), iat: nowSec() };
    const first = await this.send(method, params, life);
    if (first.e?.code !== "approval_required") return first;
    const id = (first.e.data?.approval as { id: string }).id;
    await approve(id);
    return this.send(method, { ...params, confirm: id }, life);
  }

  eventsOf(topic: string): unknown[] {
    return this.events.filter((e) => e.topic === topic).map((e) => e.d);
  }
}

/** Full pairing: offer on the agent → request from the app → SAS compared → accepted locally. */
export async function pair(agent: Agent, app: TestApp, role: Role = "operator"): Promise<void> {
  const offer = await agent.link.createOffer(role, 120);
  const { sas } = await app.sendPairRequest(offer.code);
  const pending = await waitFor(() => agent.link.pendingPairings().find((p) => p.name === app.name), 4000, "pending pairing");
  if (pending.sas !== sas) throw new Error(`SAS mismatch ${pending.sas} vs ${sas}`);
  await agent.link.confirmPairing(pending.id, true);
  await waitFor(() => app.agent?.id === agent.id, 4000, "pair.accepted");
}

