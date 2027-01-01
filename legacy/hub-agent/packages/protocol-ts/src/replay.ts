/**
 * Replay protection for sealed (store-and-forward) messages — spec §6.1.
 *
 * Live sessions are protected by strictly increasing counters (SecureChannel). Sealed messages have
 * no session, so the recipient remembers (sender, messageId) for the acceptance window and rejects
 * anything older than the window. When memory is bounded, evicted entries raise a per-guard "floor"
 * timestamp: anything at or below the floor is rejected, so eviction can never re-open a replay.
 */
export const SEALED_MAX_AGE_SEC = 7 * 24 * 3600;
export const SEALED_MAX_FUTURE_SEC = 300;

export type ReplayVerdict = "ok" | "replay" | "too_old" | "future";

export interface ReplayGuardState {
  floor: number;
  entries: [string, number][];
}

export class SealedReplayGuard {
  private seen = new Map<string, number>();
  private floor = 0;

  constructor(
    private readonly maxEntries = 100_000,
    private readonly maxAgeSec = SEALED_MAX_AGE_SEC,
  ) {}

  /** Checks and, if acceptable, records the message. Call only AFTER successful decryption. */
  check(senderId: string, messageId: string, ts: number, now: number): ReplayVerdict {
    if (ts > now + SEALED_MAX_FUTURE_SEC) return "future";
    if (ts < now - this.maxAgeSec || ts <= this.floor) return "too_old";
    const key = `${senderId}|${messageId}`;
    if (this.seen.has(key)) return "replay";
    this.seen.set(key, ts);
    this.prune(now);
    return "ok";
  }

  get size(): number {
    return this.seen.size;
  }

  private prune(now: number): void {
    if (this.seen.size <= this.maxEntries) return;
    const cutoff = now - this.maxAgeSec;
    for (const [k, t] of this.seen) if (t < cutoff) this.seen.delete(k);
    while (this.seen.size > this.maxEntries) {
      // Evict the oldest-timestamp entry and raise the floor to it.
      let oldestKey: string | undefined;
      let oldestTs = Infinity;
      for (const [k, t] of this.seen) if (t < oldestTs) { oldestTs = t; oldestKey = k; }
      if (oldestKey === undefined) break;
      this.seen.delete(oldestKey);
      this.floor = Math.max(this.floor, oldestTs);
    }
  }

  toJSON(): ReplayGuardState {
    return { floor: this.floor, entries: [...this.seen] };
  }

  static fromJSON(s: ReplayGuardState, maxEntries?: number): SealedReplayGuard {
    const g = new SealedReplayGuard(maxEntries);
    g.floor = s.floor;
    for (const [k, t] of s.entries) g.seen.set(k, t);
    return g;
  }
}
