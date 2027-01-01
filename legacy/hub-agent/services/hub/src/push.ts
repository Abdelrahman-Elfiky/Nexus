/**
 * Push wake-ups (docs/hub-protocol.md §7).
 *
 * The payload is fixed and content-free: it never contains a sender, message id, title or any user
 * data. The app wakes up, connects, fetches its mailbox, decrypts locally and decides what to show.
 *
 * Real providers (FCM HTTP v1, APNs token auth) need accounts the owner has not created yet
 * (decision D3). They are deliberately NOT implemented: configuring them fails loudly rather than
 * silently pretending to deliver.
 */
import type { PushRegistration } from "./store.js";

/** The only payload the hub ever sends through a push provider. */
export const WAKE_PAYLOAD = Object.freeze({ n: 1 });

export interface PushSender {
  readonly name: string;
  /** Returns "unregistered" when the provider says the token is no longer valid. */
  wake(reg: PushRegistration): Promise<"sent" | "unregistered" | "failed">;
}

/** Default: push disabled. Mailbox delivery still works whenever the app connects. */
export class DisabledPush implements PushSender {
  readonly name = "disabled";
  async wake(): Promise<"failed"> {
    return "failed";
  }
}

/** Test double that records wake-ups so tests can assert on what would leave the hub. */
export class RecordingPush implements PushSender {
  readonly name = "recording";
  readonly sent: { reg: PushRegistration; payload: unknown }[] = [];
  async wake(reg: PushRegistration): Promise<"sent"> {
    this.sent.push({ reg, payload: WAKE_PAYLOAD });
    return "sent";
  }
}

/** Coalesces wake-ups: at most one per device per interval (limits both cost and timing leakage). */
export class PushCoalescer {
  private last = new Map<string, number>();
  constructor(private readonly intervalMs = 30_000) {}

  shouldSend(deviceId: string, nowMs: number): boolean {
    const prev = this.last.get(deviceId);
    if (prev !== undefined && nowMs - prev < this.intervalMs) return false;
    this.last.set(deviceId, nowMs);
    if (this.last.size > 100_000) {
      for (const [k, t] of this.last) if (nowMs - t >= this.intervalMs) this.last.delete(k);
    }
    return true;
  }
}
