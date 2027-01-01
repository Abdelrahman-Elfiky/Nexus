import {
  b64u, createPairingOffer, decodeInner, encodeInner, fromB64u, fromUtf8, HubClient, newMessageId, open, publicIdentityToJson,
  responderRespond, seal, SealedReplayGuard, verifyPairRequest,
  type Envelope, type HubClientOptions, type HubClientState, type Identity, type InnerMessage, type PublicIdentity, type SecureChannel,
} from "@nexus/protocol";
import { randomBytes } from "node:crypto";
import type { AuditLog } from "./audit.js";
import type { Logger } from "./log.js";
import type { RpcRouter } from "./rpc.js";
import { roleAtLeast, type Role } from "./security/roles.js";
import type { DeviceRecord, StateStore } from "./state.js";

/**
 * The agent's side of the network: hub connection, pairing, live sessions (forward secret),
 * sealed store-and-forward messages, event fan-out and revocation.
 * The hub is untrusted: everything that matters is checked here with the protocol's cryptography.
 */

const SESSION_HS_NONCES = 10_000;

export interface PendingPairing {
  id: string;
  client: string;
  name: string;
  platform: string;
  sas: string;
  role: Role;
  receivedAt: number;
}

const PENDING_PAIRING_TTL_SEC = 600;

interface Offer {
  token: Uint8Array;
  tokenHash: string;
  exp: number;
  role: Role;
}

interface PendingInternal extends PendingPairing {
  pub: PublicIdentity;
}

export interface LinkOptions {
  identity: Identity;
  agentName: string;
  hubUrl: string;
  hubName: string;
  state: StateStore;
  router: RpcRouter;
  audit: AuditLog;
  log: Logger;
  nowMs?: () => number;
  createSocket?: HubClientOptions["createSocket"];
  reconnect?: boolean;
  backoff?: { minMs: number; maxMs: number };
  onStateChange?: (s: HubClientState) => void;
  /** Notified when a verified pairing request waits for the local SAS confirmation. */
  onPairingPending?: (p: PendingPairing) => void;
}

export class AgentLink {
  readonly client: HubClient;
  private readonly sessions = new Map<string, SecureChannel>();
  private readonly hsNonces = new Map<string, number>();
  private readonly offers = new Map<string, Offer>();
  private readonly pending = new Map<string, PendingInternal>();
  private replay!: SealedReplayGuard;
  private readonly now: () => number;
  private hubState: HubClientState = "idle";
  /** Durable events produced while the hub was unreachable; flushed (sealed or live) after reconnect. */
  private readonly outbox: { topic: string; data: unknown; minRole: Role }[] = [];

  constructor(private readonly o: LinkOptions) {
    this.now = o.nowMs ?? Date.now;
    this.client = new HubClient({
      url: o.hubUrl, hubName: o.hubName, identity: o.identity,
      reconnect: o.reconnect ?? true,
      minBackoffMs: o.backoff?.minMs ?? 500, maxBackoffMs: o.backoff?.maxMs ?? 30_000,
      ...(o.createSocket ? { createSocket: o.createSocket } : {}),
      onDeliver: (env) => this.onDeliver(env),
      onPresence: (peer, online) => { if (!online) this.sessions.delete(peer); },
      onStateChange: (s) => {
        this.hubState = s;
        if (s === "ready") void this.reconcileGrants().then(() => this.flushOutbox());
        o.onStateChange?.(s);
      },
      onError: (e) => o.log.warn("hub", e.message),
    });
  }

  get state(): HubClientState {
    return this.hubState;
  }

  get id(): string {
    return this.o.identity.id;
  }

  async start(): Promise<void> {
    // Read here, not in the constructor: the state is verified between the two.
    this.replay = SealedReplayGuard.fromJSON(this.o.state.data.replay);
    await this.client.connect();
  }

  stop(): void {
    this.client.close();
    this.sessions.clear();
  }

  liveSessions(): string[] {
    return [...this.sessions.keys()];
  }

  // ---------------------------------------------------------------- pairing (protocol.md §4)

  async createOffer(role: Role, ttlSec = 300): Promise<{ code: string; expiresAt: number }> {
    const now = Math.floor(this.now() / 1000);
    const { code, token, tokenHash, offer } = createPairingOffer({ agent: this.o.identity, hub: this.o.hubUrl, name: this.o.agentName, now, ttlSec });
    await this.client.pairOpen(tokenHash, offer.exp);
    this.offers.set(tokenHash, { token, tokenHash, exp: offer.exp, role });
    this.o.audit.append({ action: "pair.offer", outcome: "info", detail: { role, exp: offer.exp } });
    return { code, expiresAt: offer.exp };
  }

  pendingPairings(): PendingPairing[] {
    return [...this.pending.values()].map(({ pub: _p, ...rest }) => rest);
  }

  /**
   * Local decision after comparing the 6-digit SAS shown here and on the device. Only on accept is the
   * device stored, granted at the hub and told its role.
   */
  async confirmPairing(id: string, accept: boolean): Promise<DeviceRecord | undefined> {
    const p = this.pending.get(id);
    this.pending.delete(id);
    if (!p || Math.floor(this.now() / 1000) - p.receivedAt > PENDING_PAIRING_TTL_SEC) throw new Error("no such pending pairing");
    if (!accept) {
      this.o.audit.append({ device: p.client, action: "pair.reject", outcome: "info" });
      return undefined;
    }
    const rec: DeviceRecord = {
      id: p.client, spk: b64u(p.pub.spk), kpk: b64u(p.pub.kpk), name: p.name, platform: p.platform,
      role: p.role, pairedAt: Math.floor(this.now() / 1000),
    };
    // Registered at the hub first: a device the hub does not know cannot be reached.
    await this.client.deviceRegister(rec.id, rec.spk);
    this.o.state.upsertDevice(rec);
    await this.client.grantAdd(rec.id);
    await this.sendSealed(rec, { k: "evt", topic: "pair.accepted", d: { agent: publicIdentityToJson({ id: this.o.identity.id, spk: this.o.identity.spk, kpk: this.o.identity.kpk }), name: this.o.agentName, role: rec.role } });
    this.o.audit.append({ device: rec.id, action: "pair.accept", outcome: "ok", detail: { role: rec.role, platform: rec.platform } });
    return rec;
  }

  private tryPairing(env: Extract<Envelope, { mode: "sealed" }>): void {
    const nowSec = Math.floor(this.now() / 1000);
    let opened;
    try {
      opened = open({ recipient: this.o.identity, senderId: env.from, messageId: env.id, ts: env.ts, body: env.body });
    } catch {
      return;
    }
    let req: unknown;
    try {
      req = JSON.parse(fromUtf8(opened.plaintext));
    } catch {
      return;
    }
    for (const offer of this.offers.values()) {
      if (offer.exp < nowSec) {
        this.offers.delete(offer.tokenHash);
        continue;
      }
      let v;
      try {
        v = verifyPairRequest(this.o.identity, offer.token, req, opened.senderKpk);
      } catch {
        continue;
      }
      if (v.client.id !== env.from) return;
      // Single use: the token is spent whether or not the operator accepts.
      this.offers.delete(offer.tokenHash);
      void this.client.pairClose(offer.tokenHash).catch(() => undefined);
      if (this.replay.check(env.from, env.id, env.ts, nowSec) !== "ok") return;
      this.persistReplay();
      if (this.o.state.isRevoked(v.client.id)) {
        this.o.audit.append({ device: v.client.id, action: "pair.request", outcome: "denied", detail: { reason: "revoked_key" } });
        return;
      }
      const p: PendingInternal = {
        id: `pp_${randomBytes(6).toString("base64url")}`, client: v.client.id, name: v.name, platform: v.platform, sas: v.sas,
        role: offer.role, receivedAt: nowSec, pub: v.client,
      };
      this.pending.set(p.id, p);
      this.o.audit.append({ device: p.client, action: "pair.request", outcome: "info", detail: { platform: p.platform } });
      this.o.onPairingPending?.(this.pendingPairings().find((x) => x.id === p.id)!);
      return;
    }
    this.o.audit.append({ device: env.from, action: "sealed.unknown_sender", outcome: "denied" });
  }

  // ---------------------------------------------------------------- inbound

  private publicOfDevice(d: DeviceRecord): PublicIdentity {
    return { id: d.id, spk: fromB64u(d.spk, 32), kpk: fromB64u(d.kpk, 32) };
  }

  private device(id: string): DeviceRecord | undefined {
    if (this.o.state.isRevoked(id)) return undefined;
    return this.o.state.device(id);
  }

  private async onDeliver(env: Envelope): Promise<void> {
    if (env.to !== this.o.identity.id) return;
    try {
      if (env.mode === "sealed") await this.onSealed(env);
      else if (env.mode === "hs") await this.onHandshake(env);
      else await this.onSession(env);
    } catch (e) {
      // Malformed / forged / replayed input is dropped. It is never acted upon, and nothing is echoed.
      this.o.log.debug("link", `dropped ${env.mode} from ${env.from.slice(0, 8)}: ${(e as Error).message}`);
    }
  }

  private async onSealed(env: Extract<Envelope, { mode: "sealed" }>): Promise<void> {
    const d = this.device(env.from);
    if (!d) return this.tryPairing(env);
    const opened = open({ recipient: this.o.identity, senderId: env.from, messageId: env.id, ts: env.ts, body: env.body, expectedSenderKpk: fromB64u(d.kpk, 32) });
    const verdict = this.replay.check(env.from, env.id, env.ts, Math.floor(this.now() / 1000));
    this.persistReplay();
    if (verdict !== "ok") {
      this.o.audit.append({ device: env.from, action: "sealed.replay", outcome: "denied", detail: { verdict } });
      return;
    }
    const inner = decodeInner(opened.plaintext);
    // Nothing that waited in the hub's mailbox is ever executed (architecture-v2 §10a).
    if (inner.k === "req") {
      this.o.audit.append({ device: env.from, action: "command.rejected", outcome: "denied", detail: { reason: "offline_queue" } });
    }
  }

  private async onHandshake(env: Extract<Envelope, { mode: "hs" }>): Promise<void> {
    const now = Math.floor(this.now() / 1000);
    const { wire, channel } = responderRespond({
      me: this.o.identity, wire: env.body, now,
      lookupPeer: (id) => { const d = this.device(id); return d ? this.publicOfDevice(d) : undefined; },
      checkNonce: (initiator, nonce) => {
        const k = `${initiator}|${nonce}`;
        if (this.hsNonces.has(k)) return false;
        this.hsNonces.set(k, now);
        if (this.hsNonces.size > SESSION_HS_NONCES) {
          for (const [key, t] of this.hsNonces) if (t < now - 600) this.hsNonces.delete(key);
        }
        return true;
      },
    });
    if (channel.peer.id !== env.from) return;
    this.sessions.set(env.from, channel);
    await this.client.send({ v: 1, id: newMessageId(), from: this.o.identity.id, to: env.from, ts: now, mode: "hs", body: wire });
    const d = this.device(env.from);
    this.touch(d);
    // The app dates its commands by the Core's clock, not its own.
    if (d) await this.sendTo(d, { k: "evt", topic: "core.time", d: { now: Math.floor(this.now() / 1000) } }, false);
  }

  private async onSession(env: Extract<Envelope, { mode: "session" }>): Promise<void> {
    const ch = this.sessions.get(env.from);
    const d = this.device(env.from);
    if (!ch || !d) return;
    if (env.body.sid !== ch.sidB64) return;
    const inner = decodeInner(ch.decrypt({ c: env.body.c, ct: env.body.ct }));
    if (inner.k !== "req") return;
    const res = await this.o.router.dispatch(d.id, inner, "session");
    const still = this.device(d.id);
    if (still) await this.sendTo(still, res, false); // replies are never queued
  }

  private touch(d: DeviceRecord | undefined): void {
    if (!d) return;
    const now = Math.floor(this.now() / 1000);
    if (!d.lastSeen || now - d.lastSeen > 60) {
      d.lastSeen = now;
      this.o.state.save();
    }
  }

  private persistReplay(): void {
    this.o.state.data.replay = this.replay.toJSON();
    this.o.state.save();
  }

  // ---------------------------------------------------------------- outbound

  /** Live session if one exists, otherwise sealed (store-and-forward via the hub mailbox). */
  async sendTo(d: DeviceRecord, msg: InnerMessage, durable = true): Promise<boolean> {
    const ch = this.sessions.get(d.id);
    if (ch && !ch.needsRekey(Math.floor(this.now() / 1000))) {
      const f = ch.encrypt(encodeInner(msg));
      const st = await this.client.send({ v: 1, id: newMessageId(), from: this.o.identity.id, to: d.id, ts: Math.floor(this.now() / 1000), mode: "session", body: { sid: ch.sidB64, c: f.c, ct: f.ct } });
      if (st === "delivered") return true;
      this.sessions.delete(d.id); // peer went away; the session is useless now
    }
    if (!durable) return false;
    await this.sendSealed(d, msg);
    return true;
  }

  private async sendSealed(d: DeviceRecord, msg: InnerMessage): Promise<void> {
    const id = newMessageId();
    const ts = Math.floor(this.now() / 1000);
    const body = seal({ sender: this.o.identity, recipientId: d.id, recipientKpk: fromB64u(d.kpk, 32), messageId: id, ts, plaintext: encodeInner(msg) });
    await this.client.send({ v: 1, id, from: this.o.identity.id, to: d.id, ts, mode: "sealed", body });
  }

  /** Fan-out of an event to every paired device whose role allows the topic. */
  async broadcast(topic: string, data: unknown, minRole: Role, durable: boolean): Promise<void> {
    if (this.hubState !== "ready") {
      if (durable) {
        this.outbox.push({ topic, data, minRole });
        if (this.outbox.length > 500) this.outbox.shift();
      }
      return;
    }
    const msg: InnerMessage = { k: "evt", topic, d: data };
    for (const d of this.o.state.data.devices) {
      if (this.o.state.isRevoked(d.id) || !roleAtLeast(d.role, minRole)) continue;
      try {
        await this.sendTo(d, msg, durable);
      } catch (e) {
        this.o.log.debug("link", `event ${topic} to ${d.id.slice(0, 8)} failed: ${(e as Error).message}`);
      }
    }
  }

  private async flushOutbox(): Promise<void> {
    while (this.outbox.length > 0 && this.hubState === "ready") {
      const e = this.outbox.shift()!;
      await this.broadcast(e.topic, e.data, e.minRole, true);
    }
  }

  // ---------------------------------------------------------------- revocation

  /**
   * Immediate, agent-authoritative revocation: the device record is deleted, its key is remembered as
   * revoked (so it cannot re-pair or handshake), its live session is dropped, and the hub grant is
   * removed (which also purges queued messages between the two at the hub). If the hub is unreachable,
   * the grant is removed on the next connection (reconcileGrants).
   */
  async revoke(id: string): Promise<DeviceRecord | undefined> {
    const rec = this.o.state.revokeDevice(id, Math.floor(this.now() / 1000));
    this.sessions.delete(id);
    try {
      if (this.hubState === "ready") {
        await this.client.grantRemove(id);
        await this.client.deviceUnregister(id);
      }
    } catch (e) {
      this.o.log.warn("link", `grant removal deferred: ${(e as Error).message}`);
    }
    this.o.audit.append({ device: id, action: "device.revoked", outcome: "ok" });
    return rec;
  }

  /** Hub grants must match local truth: paired devices granted, everything else removed. */
  async reconcileGrants(): Promise<void> {
    try {
      const devices = this.o.state.data.devices.filter((d) => !this.o.state.isRevoked(d.id));
      const paired = new Set(devices.map((d) => d.id));
      const registered = new Set(await this.client.deviceList());
      for (const r of registered) if (!paired.has(r)) await this.client.deviceUnregister(r);
      for (const d of devices) if (!registered.has(d.id)) await this.client.deviceRegister(d.id, d.spk);
      const granted = new Set(await this.client.grantList());
      for (const g of granted) if (!paired.has(g)) await this.client.grantRemove(g);
      for (const p of paired) if (!granted.has(p)) await this.client.grantAdd(p);
    } catch (e) {
      this.o.log.warn("link", `grant reconciliation failed: ${(e as Error).message}`);
    }
  }

  /** Permanently retires this agent identity at the hub (all grants, mailbox, offers deleted). */
  async retire(): Promise<void> {
    await this.client.retire();
    this.stop();
  }
}

