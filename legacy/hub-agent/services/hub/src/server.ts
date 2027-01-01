/**
 * Nexus Hub server (docs/hub-protocol.md).
 *
 * Security posture: the hub is an UNTRUSTED relay. It authenticates devices by key, enforces mutual
 * grants and quotas, and stores opaque ciphertext. It never has, needs, or logs plaintext. All
 * security-critical checks also happen end-to-end at the endpoints; the hub's checks are defence in
 * depth and abuse control.
 */
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import {
  b64u, deviceId, ed25519Verify, fromB64u, hubAuthBytes, parseClientMessage, ProtocolError, randomBytes,
  type AckStatus, type ClientMessage, type Envelope, type HubErrorCode, type ServerMessage,
} from "@nexus/protocol";
import { enrolmentHash } from "./enrolment.js";
import { LIMITS, TokenBucket, WindowCounter } from "./limits.js";
import { short, silentLogger, type Logger } from "./log.js";
import { DisabledPush, PushCoalescer, type PushSender } from "./push.js";
import type { Store } from "./store.js";

export interface HubConfig {
  /** Name clients bind their auth signature to. Must match what agents put in pairing offers. */
  hubName: string;
  host: string;
  port: number;
  tls?: { certFile: string; keyFile: string };
  /** Required to listen on a non-loopback address without TLS (LAN-only mode). */
  allowInsecureLan?: boolean;
}

export interface HubDeps {
  store: Store;
  logger?: Logger;
  push?: PushSender;
  /** Injectable clocks for tests. */
  now?: () => number;
  nowMs?: () => number;
}

type Phase = "hello" | "challenged" | "ready" | "closed";

interface Conn {
  ws: WebSocket;
  ip: string;
  phase: Phase;
  id?: string;
  spk?: Uint8Array;
  nonce?: Uint8Array | undefined;
  msgBucket: TokenBucket;
  byteBucket: TokenBucket;
  authTimer?: ReturnType<typeof setTimeout>;
  /** Set while the device is not registered: closes the provisional connection. */
  provisionalTimer?: ReturnType<typeof setTimeout> | undefined;
  violations: number;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export class HubServer {
  private http: HttpServer | undefined;
  private wss: WebSocketServer | undefined;
  private readonly online = new Map<string, Conn>();
  private readonly ipCounter = new WindowCounter(LIMITS.newConnectionsPerIpPerMin, 60_000);
  private readonly authFailures = new WindowCounter(LIMITS.failedAuthPerIpPerMin, 60_000);
  private readonly enrolFailures = new WindowCounter(LIMITS.failedEnrolPerIpPer10Min, 600_000);
  private readonly accountBuckets = new Map<string, TokenBucket>();
  /** Authenticated but unregistered connections, per IP. */
  private readonly unenrolled = new Map<string, number>();
  private readonly coalescer = new PushCoalescer();
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private readonly log: Logger;
  private readonly push: PushSender;
  private readonly now: () => number;
  private readonly nowMs: () => number;

  constructor(private readonly config: HubConfig, private readonly deps: HubDeps) {
    if (!config.hubName || config.hubName.length > 128) throw new Error("hubName must be 1..128 chars");
    if (!config.tls && !LOOPBACK.has(config.host) && !config.allowInsecureLan) {
      throw new Error(
        `Refusing to listen on ${config.host} without TLS. Configure TLS, or set allowInsecureLan for a trusted LAN (content stays end-to-end encrypted, metadata does not).`,
      );
    }
    this.log = deps.logger ?? silentLogger;
    this.push = deps.push ?? new DisabledPush();
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.now = deps.now ?? (() => Math.floor(this.nowMs() / 1000));
  }

  /** Starts listening; resolves with the bound port. */
  async start(): Promise<number> {
    const handler = (req: IncomingMessage, res: ServerResponse) => this.handleHttp(req, res);
    this.http = this.config.tls
      ? createHttpsServer({ cert: readFileSync(this.config.tls.certFile), key: readFileSync(this.config.tls.keyFile), minVersion: "TLSv1.2" }, handler)
      : createHttpServer(handler);
    this.wss = new WebSocketServer({ server: this.http, maxPayload: LIMITS.maxFrameBytes, path: "/v1" });
    this.wss.on("connection", (ws, req) => this.onConnection(ws, req));
    await new Promise<void>((resolve, reject) => {
      this.http!.once("error", reject);
      this.http!.listen(this.config.port, this.config.host, () => resolve());
    });
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    this.sweepTimer.unref();
    const port = (this.http.address() as AddressInfo).port;
    this.log.log("info", "hub.started", { port, tls: !!this.config.tls });
    return port;
  }

  async stop(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const c of this.online.values()) c.ws.close(1001, "hub shutting down");
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    await new Promise<void>((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve()));
    await new Promise<void>((resolve) => (this.http ? this.http.close(() => resolve()) : resolve()));
    this.http?.closeAllConnections?.();
  }

  /** Expires mailbox items and pairing tokens. Runs every minute; exposed for tests. */
  sweep(): void {
    const r = this.deps.store.sweep(this.now());
    if (r.mailbox || r.pairings) this.log.log("info", "hub.sweep", r);
  }

  isOnline(id: string): boolean {
    return this.online.has(id);
  }

  // ---------------- HTTP ----------------
  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, v: 1 }));
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }

  // ---------------- WebSocket lifecycle ----------------
  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const ip = req.socket.remoteAddress ?? "?";
    const nowMs = this.nowMs();
    if (this.authFailures.blocked(ip, nowMs) || !this.ipCounter.hit(ip, nowMs)) {
      this.log.log("warn", "conn.rate_limited", {});
      ws.close(4429, "too many connections");
      return;
    }
    const conn: Conn = {
      ws, ip, phase: "hello", violations: 0,
      msgBucket: new TokenBucket(LIMITS.msgsPerSec, LIMITS.msgBurst, nowMs),
      byteBucket: new TokenBucket(LIMITS.bytesPerSec, LIMITS.byteBurst, nowMs),
    };
    conn.authTimer = setTimeout(() => {
      if (conn.phase !== "ready") ws.close(4408, "auth timeout");
    }, LIMITS.authTimeoutMs);
    ws.on("message", (data, isBinary) => {
      if (isBinary) return this.fatal(conn, 4400, "binary frames not supported");
      const raw = data.toString();
      if (!conn.msgBucket.take(1, this.nowMs()) || !conn.byteBucket.take(raw.length, this.nowMs())) {
        if (conn.phase !== "ready") return this.fatal(conn, 4429, "rate limited");
        return this.reply(conn, { t: "error", code: "rate_limited", message: "slow down" });
      }
      try {
        this.onFrame(conn, raw);
      } catch (e) {
        this.log.log("error", "hub.internal", { err: (e as Error).message });
        this.reply(conn, { t: "error", code: "internal", message: "internal error" });
      }
    });
    ws.on("close", () => this.onClose(conn));
    ws.on("error", () => ws.terminate());
  }

  private onClose(conn: Conn): void {
    if (conn.authTimer) clearTimeout(conn.authTimer);
    this.endProvisional(conn);
    conn.phase = "closed";
    // Also when the hub itself dropped the connection, which already marked it closed.
    if (conn.id && this.online.get(conn.id) === conn) {
      this.online.delete(conn.id);
      this.log.log("info", "device.offline", { dev: short(conn.id) });
      this.broadcastPresence(conn.id, false);
    }
  }

  private fatal(conn: Conn, code: number, reason: string): void {
    this.log.log("warn", "conn.rejected", { code, reason, dev: short(conn.id) });
    conn.phase = "closed";
    conn.ws.close(code, reason);
  }

  private reply(conn: Conn, msg: ServerMessage): void {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(msg));
  }

  private error(conn: Conn, ref: string | undefined, code: HubErrorCode, message: string): void {
    this.reply(conn, ref === undefined ? { t: "error", code, message } : { t: "error", ref, code, message });
  }

  // ---------------- frames ----------------
  private onFrame(conn: Conn, raw: string): void {
    if (conn.phase === "closed") return;
    let msg: ClientMessage;
    try {
      msg = parseClientMessage(raw);
    } catch (e) {
      const code = e instanceof ProtocolError && e.code === "too_large" ? "too_large" : "bad_request";
      if (conn.phase !== "ready") return this.fatal(conn, 4400, "malformed frame");
      return this.error(conn, undefined, code, (e as Error).message);
    }

    if (conn.phase === "hello") {
      if (msg.t !== "hello") return this.fatal(conn, 4401, "hello required");
      let spk: Uint8Array;
      try {
        spk = fromB64u(msg.spk, 32);
      } catch {
        return this.fatal(conn, 4400, "bad key");
      }
      if (deviceId(spk) !== msg.id) return this.fatal(conn, 4401, "id does not match key");
      conn.id = msg.id;
      conn.spk = spk;
      conn.nonce = randomBytes(32);
      conn.phase = "challenged";
      return this.reply(conn, { t: "challenge", hub: this.config.hubName, nonce: b64u(conn.nonce) });
    }

    if (conn.phase === "challenged") {
      if (msg.t !== "auth") return this.fatal(conn, 4401, "auth required");
      let sig: Uint8Array;
      try {
        sig = fromB64u(msg.sig, 64);
      } catch {
        return this.fatal(conn, 4401, "bad signature");
      }
      const ok = ed25519Verify(conn.spk!, hubAuthBytes(this.config.hubName, conn.nonce!, conn.id!, conn.spk!), sig);
      conn.nonce = undefined; // single use, success or not
      if (!ok) {
        this.authFailures.hit(conn.ip, this.nowMs());
        return this.fatal(conn, 4401, "bad signature");
      }
      return this.onAuthenticated(conn);
    }

    // phase === "ready"
    const id = conn.id!;
    const ref = "ref" in msg ? msg.ref : undefined;
    // Closed enrolment: membership is looked up on every message, so revocation is immediate.
    if (!this.deps.store.isMember(id)) {
      if (msg.t === "mailbox.ack") return;
      if (msg.t !== "enrol" && msg.t !== "pair.send" && msg.t !== "ping") {
        this.error(conn, ref, "forbidden", "device is not enrolled");
        if (++conn.violations >= LIMITS.maxUnenrolledViolations) this.fatal(conn, 4403, "not enrolled");
        return;
      }
    } else if (!this.accountAllows(id)) {
      return this.error(conn, ref, "rate_limited", "account rate limit");
    }
    switch (msg.t) {
      case "enrol":
        return this.onEnrol(conn, id, ref, msg.code);
      case "device.register":
        return this.onDeviceRegister(conn, id, ref, msg.device, msg.spk);
      case "device.unregister":
        return this.onDeviceUnregister(conn, id, ref, msg.device);
      case "device.list": {
        const account = this.deps.store.coreAccount(id);
        if (!account) return this.error(conn, ref, "forbidden", "only a Core manages devices");
        return this.reply(conn, withRef({ t: "devices", devices: this.deps.store.membersOf(account).filter((d) => d !== id) }, ref));
      }
      case "hello":
      case "auth":
        return this.error(conn, ref, "bad_request", "already authenticated");
      case "send":
        return this.onSend(conn, id, ref, msg.env);
      case "grant.add":
        return this.onGrantAdd(conn, id, ref, msg.peer);
      case "grant.remove":
        return this.onGrantRemove(conn, id, ref, msg.peer);
      case "grant.list":
        return this.reply(conn, withRef({ t: "grants", peers: this.deps.store.listGrants(id) }, ref));
      case "pair.open":
        return this.onPairOpen(conn, id, ref, msg.th, msg.exp);
      case "pair.close":
        this.deps.store.closePairing(msg.th, id);
        return this.reply(conn, withRef({ t: "ok" }, ref));
      case "pair.send":
        return this.onPairSend(conn, id, ref, msg.th, msg.env);
      case "mailbox.ack":
        this.deps.store.ackMailbox(id, msg.seqs);
        return;
      case "push.register":
        this.deps.store.setPush(id, { provider: msg.provider, token: msg.token }, this.now());
        return this.reply(conn, withRef({ t: "ok" }, ref));
      case "push.unregister":
        this.deps.store.deletePush(id);
        return this.reply(conn, withRef({ t: "ok" }, ref));
      case "retire":
        return this.onRetire(conn, id, ref);
      case "ping":
        return this.reply(conn, withRef({ t: "pong" }, ref));
    }
  }

  private onAuthenticated(conn: Conn): void {
    const id = conn.id!;
    if (conn.authTimer) clearTimeout(conn.authTimer);
    const previous = this.online.get(id);
    if (previous && previous !== conn) {
      previous.phase = "closed";
      previous.ws.close(4001, "replaced by newer connection");
    }
    conn.phase = "ready";
    if (!this.deps.store.isMember(id)) return this.onUnenrolled(conn);
    this.online.set(id, conn);
    this.deps.store.upsertDevice(id, conn.spk!, this.now());
    const usage = this.deps.store.mailboxUsage(id);
    this.reply(conn, { t: "ready", queued: usage.count });
    this.log.log("info", "device.online", { dev: short(id), queued: usage.count });
    this.flushMailbox(conn);
    if (!previous) this.broadcastPresence(id, true);
  }

  /** An unknown key: may redeem an enrolment code or present a pairing ticket, nothing else. */
  private onUnenrolled(conn: Conn): void {
    const n = this.unenrolled.get(conn.ip) ?? 0;
    if (n >= LIMITS.maxUnenrolledPerIp) return this.fatal(conn, 4429, "too many unenrolled connections");
    this.unenrolled.set(conn.ip, n + 1);
    conn.provisionalTimer = setTimeout(() => this.fatal(conn, 4403, "not enrolled"), LIMITS.maxPairingTtlSec * 1000);
    conn.provisionalTimer.unref?.();
    this.online.set(conn.id!, conn);
    this.log.log("info", "device.unenrolled", { dev: short(conn.id) });
    this.reply(conn, { t: "ready", queued: 0 });
  }

  private endProvisional(conn: Conn): void {
    if (!conn.provisionalTimer) return;
    clearTimeout(conn.provisionalTimer);
    conn.provisionalTimer = undefined;
    const n = (this.unenrolled.get(conn.ip) ?? 1) - 1;
    if (n <= 0) this.unenrolled.delete(conn.ip);
    else this.unenrolled.set(conn.ip, n);
  }

  private accountAllows(id: string): boolean {
    const nowMs = this.nowMs();
    return this.deps.store.accountsOf(id).every((a) => {
      let b = this.accountBuckets.get(a);
      if (!b) this.accountBuckets.set(a, (b = new TokenBucket(LIMITS.accountMsgsPerSec, LIMITS.accountMsgBurst, nowMs)));
      return b.take(1, nowMs);
    });
  }

  // ---------------- enrolment and device registry ----------------
  private onEnrol(conn: Conn, id: string, ref: string | undefined, code: string): void {
    const store = this.deps.store;
    if (this.enrolFailures.blocked(conn.ip, this.nowMs())) return this.fatal(conn, 4429, "too many enrolment attempts");
    if (store.coreAccount(id)) return this.error(conn, ref, "bad_request", "already enrolled");
    if (!store.consumeEnrolment(enrolmentHash(code), this.now())) {
      this.enrolFailures.hit(conn.ip, this.nowMs());
      this.log.log("warn", "enrol.rejected", { dev: short(id) });
      return this.error(conn, ref, "forbidden", "invalid, used or expired enrolment code");
    }
    this.endProvisional(conn);
    store.addMember(b64u(randomBytes(16)), id, "core", this.now());
    store.upsertDevice(id, conn.spk!, this.now());
    this.log.log("info", "enrol.accepted", { dev: short(id) });
    this.reply(conn, withRef({ t: "ok" }, ref));
  }

  private onDeviceRegister(conn: Conn, id: string, ref: string | undefined, device: string, spkText: string): void {
    const store = this.deps.store;
    const account = store.coreAccount(id);
    if (!account) return this.error(conn, ref, "forbidden", "only a Core registers devices");
    let spk: Uint8Array;
    try {
      spk = fromB64u(spkText, 32);
    } catch {
      return this.error(conn, ref, "bad_request", "bad key");
    }
    if (deviceId(spk) !== device) return this.error(conn, ref, "bad_request", "id does not match key");
    const members = store.membersOf(account);
    if (!members.includes(device) && members.length >= LIMITS.maxDevicesPerAccount) return this.error(conn, ref, "quota_exceeded", "too many devices");
    store.addMember(account, device, "device", this.now());
    store.upsertDevice(device, spk, this.now());
    const peer = this.online.get(device);
    if (peer) this.endProvisional(peer);
    this.reply(conn, withRef({ t: "ok" }, ref));
  }

  private onDeviceUnregister(conn: Conn, id: string, ref: string | undefined, device: string): void {
    const account = this.deps.store.coreAccount(id);
    if (!account) return this.error(conn, ref, "forbidden", "only a Core removes devices");
    if (device === id || !this.deps.store.membersOf(account).includes(device)) return this.error(conn, ref, "not_found", "not a device of this account");
    this.removeFromAccount(account, id, device);
    this.reply(conn, withRef({ t: "ok" }, ref));
  }

  private removeFromAccount(account: string, core: string, device: string): void {
    const store = this.deps.store;
    store.removeMember(account, device);
    if (!store.shareAccount(core, device)) {
      store.removeGrant(core, device);
      store.removeGrant(device, core);
      store.purgeBetween(core, device);
    }
    this.log.log("info", "device.unregistered", { dev: short(device) });
    if (store.isMember(device)) return;
    store.deleteAllGrants(device);
    store.deleteMailboxOf(device);
    store.deletePush(device);
    store.deleteDevice(device);
    const c = this.online.get(device);
    if (c) {
      this.online.delete(device);
      c.phase = "closed";
      c.ws.close(4004, "revoked");
    }
  }

  private flushMailbox(conn: Conn): void {
    for (const item of this.deps.store.pending(conn.id!, LIMITS.mailboxBatch)) {
      conn.ws.send(`{"t":"deliver","seq":${item.seq},"env":${item.envJson}}`);
    }
  }

  private broadcastPresence(id: string, online: boolean): void {
    for (const peer of this.deps.store.mutualPeers(id)) {
      const c = this.online.get(peer);
      if (c) this.reply(c, { t: "presence", peer: id, online });
    }
  }

  // ---------------- routing ----------------
  private onSend(conn: Conn, id: string, ref: string | undefined, env: Envelope): void {
    if (env.from !== id) return this.error(conn, ref, "forbidden", "envelope sender must be the authenticated device");
    if (!this.deps.store.shareAccount(id, env.to) || !this.deps.store.isMutual(id, env.to)) {
      return this.error(conn, ref, "forbidden", "no mutual grant with recipient");
    }
    this.route(conn, ref, env);
  }

  private route(conn: Conn, ref: string | undefined, env: Envelope): void {
    const target = this.online.get(env.to);
    if (env.mode !== "sealed") {
      if (!target) return this.ack(conn, ref, env.id, "offline");
      target.ws.send(`{"t":"deliver","env":${JSON.stringify(env)}}`);
      return this.ack(conn, ref, env.id, "delivered");
    }
    const now = this.now();
    if (env.ts < now - LIMITS.mailboxTtlSec || env.ts > now + 300) return this.error(conn, ref, "bad_request", "stale or future message");
    const envJson = JSON.stringify(env);
    const usage = this.deps.store.mailboxUsage(env.to);
    if (usage.count >= LIMITS.mailboxMaxItems || usage.bytes + envJson.length > LIMITS.mailboxMaxBytes) {
      return this.error(conn, ref, "quota_exceeded", "recipient mailbox full");
    }
    if (!this.deps.store.markSeen(env.from, env.to, env.id, now + LIMITS.mailboxTtlSec + 300)) return this.ack(conn, ref, env.id, "duplicate");
    const seq = this.deps.store.enqueue(env.to, env.from, env.id, envJson, now, now + LIMITS.mailboxTtlSec);
    if (seq === undefined) return this.ack(conn, ref, env.id, "duplicate");
    if (target) {
      target.ws.send(`{"t":"deliver","seq":${seq},"env":${envJson}}`);
      return this.ack(conn, ref, env.id, "delivered");
    }
    this.maybeWake(env.to);
    return this.ack(conn, ref, env.id, "queued");
  }

  private ack(conn: Conn, ref: string | undefined, id: string, status: AckStatus): void {
    this.reply(conn, withRef({ t: "ack", id, status }, ref));
  }

  private maybeWake(deviceId: string): void {
    const reg = this.deps.store.getPush(deviceId);
    if (!reg || !this.coalescer.shouldSend(deviceId, this.nowMs())) return;
    void this.push.wake(reg).then((r) => {
      if (r === "unregistered") this.deps.store.deletePush(deviceId);
      this.log.log("debug", "push.wake", { dev: short(deviceId), result: r });
    }).catch(() => this.log.log("warn", "push.error", { dev: short(deviceId) }));
  }

  // ---------------- grants (routing authorisation + hub-side revocation) ----------------
  private onGrantAdd(conn: Conn, id: string, ref: string | undefined, peer: string): void {
    if (peer === id) return this.error(conn, ref, "bad_request", "cannot grant self");
    const store = this.deps.store;
    if (!store.hasGrant(id, peer) && store.countGrants(id) >= LIMITS.maxGrantsPerDevice) {
      return this.error(conn, ref, "quota_exceeded", "too many grants");
    }
    store.addGrant(id, peer, this.now());
    this.reply(conn, withRef({ t: "ok" }, ref));
    const peerConn = this.online.get(peer);
    if (store.isMutual(id, peer) && peerConn) {
      this.reply(conn, { t: "presence", peer, online: true });
      this.reply(peerConn, { t: "presence", peer: id, online: true });
    }
  }

  private onGrantRemove(conn: Conn, id: string, ref: string | undefined, peer: string): void {
    const store = this.deps.store;
    const wasMutual = store.isMutual(id, peer);
    store.removeGrant(id, peer);
    store.purgeBetween(id, peer);
    this.log.log("info", "grant.removed", { dev: short(id), peer: short(peer) });
    this.reply(conn, withRef({ t: "ok" }, ref));
    if (wasMutual) {
      const peerConn = this.online.get(peer);
      if (peerConn) this.reply(peerConn, { t: "presence", peer: id, online: false });
    }
  }

  // ---------------- pairing relay ----------------
  private onPairOpen(conn: Conn, id: string, ref: string | undefined, th: string, exp: number): void {
    const now = this.now();
    if (!this.deps.store.coreAccount(id)) return this.error(conn, ref, "forbidden", "only a Core can open pairing");
    if (exp <= now || exp > now + LIMITS.maxPairingTtlSec) return this.error(conn, ref, "bad_request", "exp out of range");
    if (this.deps.store.countOpenPairings(id, now) >= LIMITS.maxOpenPairings) return this.error(conn, ref, "quota_exceeded", "too many open pairing offers");
    if (this.deps.store.openPairing(th, id, exp) === "conflict") return this.error(conn, ref, "forbidden", "token hash in use");
    this.reply(conn, withRef({ t: "ok" }, ref));
  }

  private onPairSend(conn: Conn, id: string, ref: string | undefined, th: string, env: Envelope): void {
    if (env.from !== id) return this.error(conn, ref, "forbidden", "envelope sender must be the authenticated device");
    const agent = this.deps.store.consumePairing(th, this.now());
    if (!agent) return this.error(conn, ref, "not_found", "unknown or expired pairing offer");
    if (env.to !== agent || !this.deps.store.coreAccount(agent)) return this.error(conn, ref, "forbidden", "pairing offer belongs to a different device");
    // Presenting the ticket states that this device wants the Core to reach it. Nothing is routed to it
    // until the Core registers it.
    this.deps.store.addGrant(id, agent, this.now());
    this.route(conn, ref, env);
  }

  // ---------------- retire (hub-side revocation of a whole device) ----------------
  private onRetire(conn: Conn, id: string, ref: string | undefined): void {
    const store = this.deps.store;
    const peers = store.mutualPeers(id);
    // Told first: removing the account below may disconnect them.
    for (const p of peers) {
      const c = this.online.get(p);
      if (c) this.reply(c, { t: "presence", peer: id, online: false });
    }
    const own = store.coreAccount(id);
    if (own) for (const d of store.membersOf(own)) if (d !== id) this.removeFromAccount(own, id, d);
    for (const a of store.accountsOf(id)) store.removeMember(a, id);
    store.deleteAllGrants(id);
    store.deleteMailboxOf(id);
    store.deletePush(id);
    store.deletePairingsOf(id);
    store.deleteDevice(id);
    this.log.log("info", "device.retired", { dev: short(id) });
    this.reply(conn, withRef({ t: "ok" }, ref));
    this.online.delete(id);
    conn.phase = "closed";
    conn.ws.close(4002, "retired");
  }
}

function withRef<T extends ServerMessage>(m: T, ref: string | undefined): T {
  return ref === undefined ? m : { ...m, ref };
}
