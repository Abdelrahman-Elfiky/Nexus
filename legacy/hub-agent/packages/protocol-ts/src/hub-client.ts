/**
 * Hub client (docs/hub-protocol.md). Used by agents (Phase 3) and tests. Works with the global
 * WebSocket (Node ≥ 22, browsers) or any compatible implementation passed via `createSocket`.
 *
 * The client treats the hub as untrusted: it validates every frame, checks the hub name in the
 * challenge, and never hands it anything but envelopes that are already end-to-end encrypted.
 */
import { b64u, fromB64u } from "./bytes.js";
import { ed25519Sign, randomBytes } from "./crypto.js";
import type { Envelope } from "./envelope.js";
import { ProtocolError } from "./errors.js";
import {
  hubAuthBytes, parseServerMessage, type AckStatus, type ClientMessage, type PushProviderName, type ServerMessage,
} from "./hub-messages.js";
import type { Identity } from "./identity.js";

/** Minimal surface shared by the WHATWG WebSocket and the `ws` package. */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type HubClientState = "idle" | "connecting" | "ready" | "closed";

export interface DeliverContext {
  seq?: number;
}

export interface HubClientOptions {
  url: string;
  /** Expected hub name (from configuration / pairing offer). A different name in the challenge aborts. */
  hubName: string;
  identity: Identity;
  reconnect?: boolean;
  /** Gives up on a connection attempt that has not reached `ready` after this long (default 15 s). */
  connectTimeoutMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  requestTimeoutMs?: number;
  createSocket?: (url: string) => SocketLike;
  /**
   * Called for every delivered envelope. For mailbox items (seq present) the client acknowledges
   * automatically after the handler resolves without throwing, so a crash mid-processing causes
   * redelivery rather than loss.
   */
  onDeliver?: (env: Envelope, ctx: DeliverContext) => void | Promise<void>;
  onPresence?: (peer: string, online: boolean) => void;
  onStateChange?: (state: HubClientState) => void;
  onError?: (err: Error) => void;
}

interface Pending {
  resolve: (m: ServerMessage) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WS_OPEN = 1;

export class HubError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "HubError";
  }
}

export class HubClient {
  private socket: SocketLike | undefined;
  private state: HubClientState = "idle";
  private pending = new Map<string, Pending>();
  private refCounter = 0;
  private backoff: number;
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private queuedOnReady = 0;

  constructor(private readonly opts: HubClientOptions) {
    this.backoff = opts.minBackoffMs ?? 250;
  }

  get currentState(): HubClientState {
    return this.state;
  }

  get id(): string {
    return this.opts.identity.id;
  }

  /** Number of mailbox items the hub reported on the last `ready`. */
  get lastQueuedCount(): number {
    return this.queuedOnReady;
  }

  /** Connects (and keeps reconnecting if enabled). Resolves when the first `ready` arrives. */
  connect(): Promise<void> {
    this.stopped = false;
    const p = new Promise<void>((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
    if (this.state === "idle" || this.state === "closed") this.open();
    return p;
  }

  /** Resolves on the next `ready` (e.g. after a reconnect). */
  waitReady(): Promise<void> {
    if (this.state === "ready") return Promise.resolve();
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
  }

  close(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.socket?.close(1000, "client closing");
    this.setState("closed");
  }

  // ---------- requests ----------
  async send(env: Envelope): Promise<AckStatus> {
    const r = await this.request({ t: "send", env });
    if (r.t !== "ack") throw new ProtocolError("invalid", "unexpected reply");
    return r.status;
  }

  async pairSend(th: string, env: Envelope): Promise<AckStatus> {
    const r = await this.request({ t: "pair.send", th, env });
    if (r.t !== "ack") throw new ProtocolError("invalid", "unexpected reply");
    return r.status;
  }

  async grantAdd(peer: string): Promise<void> {
    await this.request({ t: "grant.add", peer });
  }

  async grantRemove(peer: string): Promise<void> {
    await this.request({ t: "grant.remove", peer });
  }

  async grantList(): Promise<string[]> {
    const r = await this.request({ t: "grant.list" });
    if (r.t !== "grants") throw new ProtocolError("invalid", "unexpected reply");
    return r.peers;
  }

  async pairOpen(th: string, exp: number): Promise<void> {
    await this.request({ t: "pair.open", th, exp });
  }

  async pairClose(th: string): Promise<void> {
    await this.request({ t: "pair.close", th });
  }

  async pushRegister(provider: PushProviderName, token: string): Promise<void> {
    await this.request({ t: "push.register", provider, token });
  }

  async pushUnregister(): Promise<void> {
    await this.request({ t: "push.unregister" });
  }

  async ping(): Promise<void> {
    await this.request({ t: "ping" });
  }

  /** Redeems a one-time enrolment code from the Hub operator. This device becomes the Core of a new account. */
  async enrol(code: string): Promise<void> {
    await this.request({ t: "enrol", code });
  }

  /** Core only: admits a paired device to this account. */
  async deviceRegister(device: string, spk: string): Promise<void> {
    await this.request({ t: "device.register", device, spk });
  }

  async deviceUnregister(device: string): Promise<void> {
    await this.request({ t: "device.unregister", device });
  }

  async deviceList(): Promise<string[]> {
    const r = await this.request({ t: "device.list" });
    if (r.t !== "devices") throw new ProtocolError("invalid", "unexpected reply");
    return r.devices;
  }

  /** Deletes all hub-side state for this device and disconnects permanently. */
  async retire(): Promise<void> {
    await this.request({ t: "retire" });
    this.close();
  }

  /** Low-level: sends a raw frame (tests use this to exercise hub validation). */
  sendRaw(data: string): void {
    this.socket?.send(data);
  }

  private request(msg: Exclude<ClientMessage, { t: "hello" | "auth" | "mailbox.ack" }>): Promise<ServerMessage> {
    if (this.state !== "ready" || !this.socket) return Promise.reject(new HubError("not_connected", "hub not connected"));
    const ref = `r${++this.refCounter}`;
    const socket = this.socket;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(ref);
        reject(new HubError("timeout", `hub request ${msg.t} timed out`));
      }, this.opts.requestTimeoutMs ?? 10_000);
      this.pending.set(ref, { resolve, reject, timer });
      socket.send(JSON.stringify({ ...msg, ref }));
    });
  }

  // ---------- connection ----------
  private setState(s: HubClientState): void {
    if (this.state === s) return;
    this.state = s;
    this.opts.onStateChange?.(s);
  }

  private open(): void {
    this.setState("connecting");
    let sock: SocketLike;
    try {
      sock = this.opts.createSocket
        ? this.opts.createSocket(this.opts.url)
        : (new WebSocket(this.opts.url) as unknown as SocketLike);
    } catch (e) {
      this.handleClose(e as Error);
      return;
    }
    this.socket = sock;
    const me = this.opts.identity;
    sock.onopen = () => sock.send(JSON.stringify({ t: "hello", v: 1, id: me.id, spk: b64u(me.spk) }));
    // A socket is finished exactly once. Node's built-in WebSocket can report a failed connection attempt
    // with `error` only (no `close`), so an error is treated as terminal too; otherwise a client whose
    // reconnect attempt hit a down hub would stay in "connecting" forever.
    let finished = false;
    const finish = (err: Error): void => {
      if (finished) return;
      finished = true;
      clearTimeout(connectTimer);
      if (this.socket !== sock) return;
      try {
        sock.close();
      } catch {
        // already closed
      }
      this.handleClose(err);
    };
    const connectTimer = setTimeout(() => {
      if (this.state !== "ready") finish(new HubError("timeout", "hub connection attempt timed out"));
    }, this.opts.connectTimeoutMs ?? 15_000);
    (connectTimer as { unref?: () => void }).unref?.();
    sock.onerror = () => finish(new HubError("closed", "hub connection failed"));
    sock.onclose = (ev) => finish(new HubError("closed", `hub connection closed (${ev.code}${ev.reason ? ` ${ev.reason}` : ""})`));
    sock.onmessage = (ev) => {
      if (this.socket !== sock) return;
      void this.handleFrame(sock, ev.data);
    };
  }

  private handleClose(err: Error): void {
    this.socket = undefined;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    if (this.stopped || this.opts.reconnect === false) {
      this.setState("closed");
      for (const w of this.readyWaiters.splice(0)) w.reject(err);
      return;
    }
    this.setState("connecting");
    const max = this.opts.maxBackoffMs ?? 30_000;
    const delay = Math.min(max, this.backoff) * (0.5 + Math.random() / 2);
    this.backoff = Math.min(max, this.backoff * 2);
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private async handleFrame(sock: SocketLike, data: unknown): Promise<void> {
    let m: ServerMessage;
    try {
      m = parseServerMessage(typeof data === "string" ? data : String(data));
    } catch (e) {
      this.opts.onError?.(e as Error);
      return;
    }
    switch (m.t) {
      case "challenge": {
        if (m.hub !== this.opts.hubName) {
          this.opts.onError?.(new HubError("hub_mismatch", "hub name in challenge does not match configuration"));
          this.stopped = true;
          sock.close(4003, "hub mismatch");
          return;
        }
        const me = this.opts.identity;
        const nonce = fromB64u(m.nonce, 32);
        sock.send(JSON.stringify({ t: "auth", sig: b64u(ed25519Sign(me.signSeed, hubAuthBytes(m.hub, nonce, me.id, me.spk))) }));
        return;
      }
      case "ready":
        this.queuedOnReady = m.queued;
        this.backoff = this.opts.minBackoffMs ?? 250;
        this.setState("ready");
        for (const w of this.readyWaiters.splice(0)) w.resolve();
        return;
      case "deliver": {
        try {
          await this.opts.onDeliver?.(m.env, m.seq === undefined ? {} : { seq: m.seq });
          if (m.seq !== undefined && this.socket === sock && sock.readyState === WS_OPEN) {
            sock.send(JSON.stringify({ t: "mailbox.ack", seqs: [m.seq] }));
          }
        } catch (e) {
          this.opts.onError?.(e as Error);
        }
        return;
      }
      case "presence":
        this.opts.onPresence?.(m.peer, m.online);
        return;
      default: {
        const ref = "ref" in m ? m.ref : undefined;
        const p = ref ? this.pending.get(ref) : undefined;
        if (!p || !ref) {
          if (m.t === "error") this.opts.onError?.(new HubError(m.code, m.message));
          return;
        }
        this.pending.delete(ref);
        clearTimeout(p.timer);
        if (m.t === "error") p.reject(new HubError(m.code, m.message));
        else p.resolve(m);
      }
    }
  }
}

/** Random envelope / message id (16 bytes, b64u). */
export function newMessageId(): string {
  return b64u(randomBytes(16));
}
