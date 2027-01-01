import { expect } from "vitest";
import {
  b64u, generateIdentity, HubClient, initiatorFinish, initiatorStart, newMessageId, open, publicOf, responderRespond,
  seal, utf8, type DataFrame, type Envelope, type Identity, type PublicIdentity, type SecureChannel,
} from "@nexus/protocol";
import { WebSocket } from "ws";
import { memoryLogger } from "../src/log.js";
import { RecordingPush } from "../src/push.js";
import { HubServer, type HubConfig } from "../src/server.js";
import { SqliteStore } from "../src/store.js";

export const HUB_NAME = "test-hub";

export interface Fixture {
  hub: HubServer;
  store: SqliteStore;
  port: number;
  url: string;
  push: RecordingPush;
  logs: string[];
  clock: { offsetSec: number };
  clients: HubClient[];
  /** Stops hub + store and closes all clients created through the fixture. Idempotent. */
  stop(): Promise<void>;
  /** Simulates a hub crash/outage: stops hub + store but leaves clients running (they may reconnect). */
  kill(): Promise<void>;
}

export async function startHub(opts: { dbPath?: string; port?: number; config?: Partial<HubConfig> } = {}): Promise<Fixture> {
  const store = new SqliteStore(opts.dbPath ?? ":memory:");
  const push = new RecordingPush();
  const logger = memoryLogger();
  const clock = { offsetSec: 0 };
  const hub = new HubServer(
    { hubName: HUB_NAME, host: "127.0.0.1", port: opts.port ?? 0, ...opts.config },
    { store, push, logger, nowMs: () => Date.now() + clock.offsetSec * 1000 },
  );
  const port = await hub.start();
  let stopped = false;
  const fx: Fixture = {
    hub, store, port, url: `ws://127.0.0.1:${port}/v1`, push, logs: logger.lines, clock, clients: [],
    async stop() {
      for (const c of fx.clients) c.close();
      await fx.kill();
    },
    async kill() {
      if (stopped) return;
      stopped = true;
      await hub.stop();
      store.close();
    },
  };
  return fx;
}

export interface Received {
  env: Envelope;
  seq?: number;
}

export interface TestDevice {
  identity: Identity;
  client: HubClient;
  inbox: Received[];
  presence: [string, boolean][];
  errors: Error[];
  /** Set to make the next N deliveries throw (simulates a crash before processing → no ack). */
  failNext: { n: number };
}

export const TEST_ACCOUNT = "test-account";

export async function connectDevice(fx: Fixture, identity: Identity = generateIdentity(), extra: { reconnect?: boolean; url?: string; enrolled?: boolean; account?: string } = {}): Promise<TestDevice> {
  // Routing tests are not about enrolment: register the device up front unless asked not to.
  if (extra.enrolled !== false) fx.store.addMember(extra.account ?? TEST_ACCOUNT, identity.id, "core", nowSec());
  const inbox: Received[] = [];
  const presence: [string, boolean][] = [];
  const errors: Error[] = [];
  const failNext = { n: 0 };
  const client = new HubClient({
    url: extra.url ?? fx.url,
    hubName: HUB_NAME,
    identity,
    reconnect: extra.reconnect ?? false,
    minBackoffMs: 50,
    maxBackoffMs: 200,
    requestTimeoutMs: 3000,
    onDeliver: (env, ctx) => {
      if (failNext.n > 0) {
        failNext.n--;
        throw new Error("simulated crash before processing");
      }
      inbox.push(ctx.seq === undefined ? { env } : { env, seq: ctx.seq });
    },
    onPresence: (peer, online) => presence.push([peer, online]),
    onError: (e) => errors.push(e),
  });
  fx.clients.push(client);
  await client.connect();
  return { identity, client, inbox, presence, errors, failNext };
}

/** Both sides grant each other (what pairing does at the hub level). */
export async function link(a: TestDevice, b: TestDevice): Promise<void> {
  await a.client.grantAdd(b.identity.id);
  await b.client.grantAdd(a.identity.id);
}

export async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 3000, what = "condition"): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const nowSec = () => Math.floor(Date.now() / 1000);

export function envelope(from: Identity, to: string, mode: Envelope["mode"], body: unknown, id = newMessageId()): Envelope {
  return { v: 1, id, from: from.id, to, ts: nowSec(), mode, body } as Envelope;
}

export function sealedEnvelope(from: Identity, to: PublicIdentity, text: string, id = newMessageId()): Envelope {
  const ts = nowSec();
  const body = seal({ sender: from, recipientId: to.id, recipientKpk: to.kpk, messageId: id, ts, plaintext: utf8(text) });
  return { v: 1, id, from: from.id, to: to.id, ts, mode: "sealed", body };
}

export function openSealed(me: Identity, from: PublicIdentity, env: Envelope): string {
  if (env.mode !== "sealed") throw new Error("not sealed");
  const r = open({ recipient: me, senderId: env.from, messageId: env.id, ts: env.ts, body: env.body, expectedSenderKpk: from.kpk });
  return new TextDecoder().decode(r.plaintext);
}

/** Runs the real E2E handshake (protocol.md §5) between two linked devices through the hub. */
export async function establishSession(app: TestDevice, agent: TestDevice): Promise<{ app: SecureChannel; agent: SecureChannel }> {
  const s = initiatorStart({ me: app.identity, peer: publicOf(agent.identity), now: nowSec() });
  const before = agent.inbox.length;
  expect(await app.client.send(envelope(app.identity, agent.identity.id, "hs", s.wire))).toBe("delivered");
  const hs1 = await waitFor(() => agent.inbox.slice(before).find((r) => r.env.mode === "hs"), 3000, "hs1");
  const r = responderRespond({
    me: agent.identity, wire: hs1.env.body, now: nowSec(),
    lookupPeer: (id) => (id === app.identity.id ? publicOf(app.identity) : undefined),
  });
  const beforeApp = app.inbox.length;
  expect(await agent.client.send(envelope(agent.identity, app.identity.id, "hs", r.wire))).toBe("delivered");
  const hs2 = await waitFor(() => app.inbox.slice(beforeApp).find((x) => x.env.mode === "hs"), 3000, "hs2");
  return { app: initiatorFinish(s.state, hs2.env.body, nowSec()), agent: r.channel };
}

export function sessionEnvelope(from: Identity, to: string, ch: SecureChannel, text: string): Envelope {
  const f: DataFrame = ch.encrypt(utf8(text));
  return envelope(from, to, "session", { sid: ch.sidB64, c: f.c, ct: f.ct });
}

export function openSession(ch: SecureChannel, env: Envelope): string {
  if (env.mode !== "session") throw new Error("not a session envelope");
  return new TextDecoder().decode(ch.decrypt({ c: env.body.c, ct: env.body.ct }));
}

/** Raw `ws` socket for tests that must speak the hub protocol incorrectly on purpose. */
export function rawSocket(fx: Fixture): Promise<{ ws: WebSocket; frames: unknown[]; closed: Promise<{ code: number; reason: string }> }> {
  const ws = new WebSocket(fx.url);
  const frames: unknown[] = [];
  ws.on("message", (d) => frames.push(JSON.parse(d.toString())));
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve({ ws, frames, closed }));
    ws.once("error", reject);
  });
}

export const b64 = b64u;
