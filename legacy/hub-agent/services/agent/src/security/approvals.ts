import { randomBytes } from "node:crypto";
import { canonicalJson, sha256Hex } from "../util/canonical.js";

/**
 * Explicit approval for destructive / sensitive actions (architecture-v2 §10a).
 *
 * An approval belongs to ONE command: it is bound to the command id, the requesting principal, the
 * method, the exact parameters and the command's expiry. It is used once, and never outlives its command.
 * The requester can never decide it:
 *  * "paired": decided on ANOTHER paired admin device, or with the admin passphrase on the agent machine;
 *  * "local":  only with the admin passphrase on the agent machine (`nexus-agent approve <id>`).
 * MCP clients can file a request but are not a kind of decider at all.
 */

export type ApprovalMode = "paired" | "local";
export type ApprovalState = "pending" | "approved" | "denied" | "used" | "expired";
/** Who is deciding: the owner with the passphrase, or a paired admin device (identified, so it can be compared). */
export type Decider = { kind: "admin" } | { kind: "device"; id: string };

export interface BoundCommand {
  commandId: string;
  /** Device id, or "mcp:<token id>". */
  principal: string;
  method: string;
  params: Record<string, unknown>;
  /** Unix seconds. */
  exp: number;
}

export interface Approval {
  id: string;
  device: string;
  method: string;
  summary: string;
  mode: ApprovalMode;
  commandId: string;
  binding: string;
  createdAt: number;
  expiresAt: number;
  state: ApprovalState;
  /** Device id of the approver; undefined = the passphrase on the agent machine. */
  decidedBy?: string;
}

export interface PublicApproval {
  id: string;
  commandId: string;
  device: string;
  method: string;
  summary: string;
  mode: ApprovalMode;
  state: ApprovalState;
  expiresAt: number;
}

export type ConsumeResult = { ok: true } | { ok: false; code: "approval_invalid" | "approval_pending" | "approval_denied" | "approval_expired"; message: string };

const MAX_PENDING_MCP = 3;

export class ApprovalManager {
  private readonly items = new Map<string, Approval>();

  constructor(
    private readonly nowMs: () => number = Date.now,
    private readonly ttlMs = 120_000,
    private readonly maxPending = 100,
  ) {}

  static binding(c: BoundCommand): string {
    const { confirm: _c, ...params } = c.params;
    return sha256Hex(canonicalJson({ commandId: c.commandId, principal: c.principal, method: c.method, params, exp: c.exp }));
  }

  request(c: BoundCommand, summary: string, mode: ApprovalMode): Approval {
    this.sweep();
    if (this.items.size >= this.maxPending) throw new Error("too many pending approvals");
    // An MCP client must not be able to crowd out the approvals of real devices.
    if (mode === "paired" && [...this.items.values()].filter((a) => a.device === c.principal && a.state === "pending").length >= MAX_PENDING_MCP) {
      throw new Error("too many pending approvals");
    }
    const now = this.nowMs();
    const a: Approval = {
      id: `apv_${randomBytes(12).toString("hex")}`,
      device: c.principal, method: c.method, summary, mode, commandId: c.commandId,
      binding: ApprovalManager.binding(c),
      createdAt: now,
      expiresAt: Math.min(now + this.ttlMs, c.exp * 1000),
      state: "pending",
    };
    this.items.set(a.id, a);
    return a;
  }

  /** Whether this command may be presented again: only to use its own, still unused approval. */
  awaiting(id: unknown, c: BoundCommand): boolean {
    const a = typeof id === "string" ? this.items.get(id) : undefined;
    // The FULL binding: anything else under the same command id is a substitution, hence a replay.
    return !!a && a.state !== "used" && a.binding === ApprovalManager.binding(c);
  }

  /** `stillTrusted` re-checks, at the moment of use, that an approving device is still a paired admin. */
  consume(c: BoundCommand, id: unknown, stillTrusted: (approver: string) => boolean = () => true): ConsumeResult {
    const a = typeof id === "string" ? this.items.get(id) : undefined;
    if (!a || a.binding !== ApprovalManager.binding(c) || a.state === "used") {
      return { ok: false, code: "approval_invalid", message: "no matching approval for this exact command" };
    }
    if (this.nowMs() >= a.expiresAt) {
      a.state = "expired";
      return { ok: false, code: "approval_expired", message: "approval expired" };
    }
    if (a.state === "pending") return { ok: false, code: "approval_pending", message: "waiting for approval" };
    if (a.state === "denied") return { ok: false, code: "approval_denied", message: "approval was denied" };
    if (a.state !== "approved") return { ok: false, code: "approval_invalid", message: "approval not usable" };
    if (a.decidedBy !== undefined && (a.decidedBy === c.principal || !stillTrusted(a.decidedBy))) {
      return { ok: false, code: "approval_invalid", message: "the approver is no longer trusted" };
    }
    a.state = "used";
    return { ok: true };
  }

  decide(id: string, approve: boolean, by: Decider = { kind: "admin" }): PublicApproval {
    const a = this.items.get(id);
    if (!a) throw new Error("unknown approval");
    if (by.kind === "device") {
      if (by.id === a.device) throw new Error("a device cannot decide its own request");
      if (a.mode !== "paired") throw new Error("this approval can only be given on the agent machine");
    }
    if (this.nowMs() >= a.expiresAt) a.state = "expired";
    if (a.state !== "pending") throw new Error(`approval is ${a.state}`);
    a.state = approve ? "approved" : "denied";
    if (by.kind === "device") a.decidedBy = by.id;
    return toPublic(a);
  }

  /** Drops every approval requested OR given by a principal (used on revocation). */
  dropDevice(device: string): void {
    for (const [k, a] of this.items) if (a.device === device || a.decidedBy === device) this.items.delete(k);
  }

  list(): PublicApproval[] {
    this.sweep();
    return [...this.items.values()].map(toPublic);
  }

  private sweep(): void {
    const now = this.nowMs();
    for (const [k, a] of this.items) if (now > a.expiresAt + 60_000 || a.state === "used") this.items.delete(k);
  }
}

function toPublic(a: Approval): PublicApproval {
  return { id: a.id, commandId: a.commandId, device: a.device, method: a.method, summary: a.summary, mode: a.mode, state: a.state, expiresAt: a.expiresAt };
}
