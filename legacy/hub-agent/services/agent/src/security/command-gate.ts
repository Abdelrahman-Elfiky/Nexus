/**
 * Lifetime and replay checks for commands (architecture-v2 §10a). Every time comparison uses the
 * Core's clock. Accepted command ids are persisted, with their outcome, until they can no longer be
 * accepted anyway: an identical repeat gets the recorded answer and never runs again.
 */
import { StateCipher } from "./at-rest.js";

export type CommandClass = "read" | "change" | "sensitive";
export const COMMAND_TTL_SEC: Record<CommandClass, number> = { read: 120, change: 60, sensitive: 60 };
export const CLOCK_SKEW_SEC = 30;
const MAX_REMEMBERED = 20_000;

export interface CommandRecord {
  exp: number;
  /** Hash of everything that identifies the command; a different command under the same id is refused. */
  fp: string;
  /** The recorded response, sealed with the state key. Absent while running or if it could not be kept. */
  r?: string;
  /** The recorded response is "approval_required": the identical command may still use its approval. */
  await?: boolean;
}

export type CommandVerdict =
  | { ok: true; repeat?: CommandRecord }
  | { ok: false; code: "expired" | "invalid" | "replayed" | "busy"; message: string };

export interface CommandMemory {
  data: { commands?: Record<string, CommandRecord> };
  save(): void;
}

const MAX_RECORDED = 128 * 1024;

/** Valid strictly before `exp`: at the expiry second the command is already dead. */
export const isExpired = (exp: number, nowSec: number): boolean => nowSec >= exp;

export class CommandGate {
  /** Replaced by the agent with the persistent state key, so recorded results survive a restart. */
  private cipher = StateCipher.ephemeral();

  constructor(private readonly store: CommandMemory, private readonly nowMs: () => number) {}

  useCipher(cipher: StateCipher): void {
    this.cipher = cipher;
  }

  now(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  /** Checks a command and, if it is new, consumes its id before anything is executed. */
  admit(cmd: { id: string; iat: number; exp: number }, cls: CommandClass, fp: string): CommandVerdict {
    const now = this.now();
    if (cmd.exp - cmd.iat > COMMAND_TTL_SEC[cls] || cmd.exp <= cmd.iat) return { ok: false, code: "invalid", message: "command lifetime is too long" };
    if (cmd.iat > now + CLOCK_SKEW_SEC) return { ok: false, code: "invalid", message: "command is dated in the future; check the device clock" };
    if (isExpired(cmd.exp, now)) return { ok: false, code: "expired", message: "command expired" };
    const seen = (this.store.data.commands ??= {});
    if (Object.hasOwn(seen, cmd.id)) {
      const rec = seen[cmd.id]!;
      if (rec.fp !== fp) return { ok: false, code: "replayed", message: "this command id was already used for a different command" };
      return { ok: true, repeat: rec };
    }
    for (const [id, rec] of Object.entries(seen)) if (now > rec.exp + CLOCK_SKEW_SEC) delete seen[id];
    // Never evict an unexpired id: that would reopen a replay.
    if (Object.keys(seen).length >= MAX_REMEMBERED) return { ok: false, code: "busy", message: "too many commands" };
    seen[cmd.id] = { exp: cmd.exp, fp };
    this.store.save();
    return { ok: true };
  }

  /** Forgets a recorded answer before something is executed, so a crash can never leave a stale one. */
  begin(id: string): void {
    const rec = this.store.data.commands?.[id];
    if (!rec) return;
    delete rec.r;
    delete rec.await;
    this.store.save();
  }

  record(id: string, response: unknown, awaiting: boolean): void {
    const rec = this.store.data.commands?.[id];
    if (!rec) return;
    const sealed = this.cipher.seal(response, `command:${id}`);
    if (sealed.length <= MAX_RECORDED) rec.r = sealed;
    else delete rec.r;
    if (awaiting) rec.await = true;
    else delete rec.await;
    this.store.save();
  }

  recorded<T>(id: string, rec: CommandRecord): T | undefined {
    if (rec.r === undefined) return undefined;
    try {
      return this.cipher.open<T>(rec.r, `command:${id}`);
    } catch {
      return undefined;
    }
  }
}
