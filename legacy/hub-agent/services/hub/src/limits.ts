/** Resource limits and a small token-bucket rate limiter. */
export const LIMITS = Object.freeze({
  maxFrameBytes: 2 * 1024 * 1024,
  authTimeoutMs: 10_000,
  mailboxTtlSec: 7 * 24 * 3600,
  mailboxMaxItems: 500,
  mailboxMaxBytes: 16 * 1024 * 1024,
  mailboxBatch: 100,
  maxGrantsPerDevice: 256,
  maxOpenPairings: 5,
  maxPairingTtlSec: 600,
  msgsPerSec: 50,
  msgBurst: 200,
  bytesPerSec: 2 * 1024 * 1024,
  byteBurst: 8 * 1024 * 1024,
  newConnectionsPerIpPerMin: 60,
  failedAuthPerIpPerMin: 10,
  failedEnrolPerIpPer10Min: 5,
  accountMsgsPerSec: 100,
  accountMsgBurst: 400,
  maxDevicesPerAccount: 64,
  maxUnenrolledPerIp: 5,
  maxUnenrolledViolations: 3,
  enrolmentTtlSec: 600,
});

export class TokenBucket {
  private tokens: number;
  private lastMs: number;
  constructor(private readonly ratePerSec: number, private readonly burst: number, nowMs: number) {
    this.tokens = burst;
    this.lastMs = nowMs;
  }

  take(cost: number, nowMs: number): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((nowMs - this.lastMs) / 1000) * this.ratePerSec);
    this.lastMs = nowMs;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

/** Fixed-window counter keyed by IP, for connection-rate limiting. */
export class WindowCounter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** True when the limit for this key is already used up (does not count an attempt). */
  blocked(key: string, nowMs: number): boolean {
    const w = this.windows.get(key);
    return !!w && nowMs - w.start < this.windowMs && w.count >= this.limit;
  }

  hit(key: string, nowMs: number): boolean {
    const w = this.windows.get(key);
    if (!w || nowMs - w.start >= this.windowMs) {
      this.windows.set(key, { start: nowMs, count: 1 });
      if (this.windows.size > 50_000) {
        for (const [k, v] of this.windows) if (nowMs - v.start >= this.windowMs) this.windows.delete(k);
      }
      return true;
    }
    w.count++;
    return w.count <= this.limit;
  }
}
