import { schemaViolation, type InnerMessage, type Schema } from "@nexus/protocol";
import type { AuditLog } from "./audit.js";
import { isExpired, type CommandClass, type CommandGate } from "./security/command-gate.js";
import { ApprovalManager, type ApprovalMode } from "./security/approvals.js";
import { roleAtLeast, type Role } from "./security/roles.js";
import { safeText } from "./security/redact.js";
import { canonicalJson, sha256Hex } from "./util/canonical.js";
import type { DeviceRecord } from "./state.js";

/**
 * RPC dispatch (agent-security.md §3–4). A valid signature/session only proves WHO sent a request.
 * Every request is then checked on its own: the device must still be paired (not revoked), the
 * method must be declared, the device's role must be sufficient, parameters are validated by the
 * handler, and destructive requests need a fresh, single-use approval bound to the exact request.
 */

export interface CallContext {
  device: DeviceRecord;
  /** "session" (live, forward-secret) or "sealed" (store-and-forward). */
  via: "session" | "sealed";
  /** The command's expiry (unix seconds); work that is queued must not start at or after it. */
  expiresAt: number;
  /** Throws once the command has expired. Call immediately before any delayed side effect. */
  assertLive(): void;
}

export interface MethodDef {
  name: string;
  minRole: Role | ((p: Record<string, unknown>) => Role);
  /** Decides the maximum lifetime of the command: "read" 120 s, otherwise 60 s. */
  class: CommandClass;
  /** Closed schema of the parameters (without `confirm`). Checked before anything else looks at them. */
  params: Schema;
  /** Further validation that depends on the parameters, e.g. a connector action's own schema. */
  check?(p: Record<string, unknown>): string | undefined;
  destructive?: boolean | ((p: Record<string, unknown>) => boolean);
  approval?: ApprovalMode | ((p: Record<string, unknown>) => ApprovalMode | undefined);
  /** Human-readable description shown in the approval prompt. */
  summarize?(p: Record<string, unknown>): string;
  handler(p: Record<string, unknown>, ctx: CallContext): unknown;
}

export class RpcError extends Error {
  constructor(readonly code: string, message: string, readonly data?: Record<string, unknown>) {
    super(message);
  }
}

/** The approver must be able to read everything that will happen, so a longer request is refused. */
const MAX_SUMMARY = 1000;

const KNOWN_CODES = new Set(["not_found", "invalid", "forbidden", "busy", "unavailable", "too_large", "credential_missing", "sdk_missing"]);

export class RpcRouter {
  private readonly methods = new Map<string, MethodDef>();
  private readonly running = new Set<string>();

  constructor(
    private readonly approvals: ApprovalManager,
    private readonly audit: AuditLog,
    private readonly policy: { destructiveApproval: ApprovalMode; localApprovalMethods: string[] },
    /** Re-reads the device record at call time so revocations/role changes apply immediately. */
    private readonly currentDevice: (id: string) => DeviceRecord | undefined,
    private readonly gate: CommandGate,
    /** Whether an approving device is still a paired admin at the moment its approval is used. */
    private readonly trustedApprover: (id: string) => boolean = () => true,
  ) {}

  register(def: MethodDef): void {
    if (this.methods.has(def.name)) throw new Error(`duplicate method ${def.name}`);
    this.methods.set(def.name, def);
  }

  names(): string[] {
    return [...this.methods.keys()].sort();
  }

  async dispatch(deviceId: string, req: Extract<InnerMessage, { k: "req" }>, via: "session" | "sealed"): Promise<InnerMessage> {
    const reply = (r: unknown): InnerMessage => ({ k: "res", id: req.id, r: r ?? null });
    const fail = (code: string, message: string, data?: Record<string, unknown>): InnerMessage =>
      ({ k: "res", id: req.id, e: { code, message, ...(data ? { data } : {}) } } as InnerMessage);
    const device = this.currentDevice(deviceId);
    if (!device) {
      this.audit.append({ device: deviceId, action: req.m, outcome: "denied", detail: { reason: "unknown_or_revoked_device" } });
      return fail("forbidden", "device is not paired with this agent");
    }
    const def = this.methods.get(req.m);
    if (!def) {
      this.audit.append({ device: deviceId, action: req.m, outcome: "denied", detail: { reason: "unknown_method" } });
      return fail("method_not_found", "unknown method");
    }
    const deny = (reason: string, code: string, message: string): InnerMessage => {
      this.audit.append({ device: deviceId, action: req.m, outcome: "denied", detail: { reason } });
      return fail(code, message);
    };
    // Stored-and-forwarded messages are never commands, however fresh they look.
    if (via !== "session") return deny("offline_queue", "forbidden", "commands require a live session");
    const { confirm: _c, ...identity } = req.p;
    const fp = sha256Hex(canonicalJson({ principal: deviceId, method: req.m, params: identity, iat: req.iat, exp: req.exp }));
    const admitted = this.gate.admit(req, def.class, fp);
    if (!admitted.ok) return deny(admitted.code, admitted.code, admitted.message);
    const p = req.p;
    // Approval ids travel as `confirm`; everything else must match the method's closed schema.
    const { confirm: _confirm, ...input } = p;
    const invalid = schemaViolation(input, def.params) ?? def.check?.(input);
    if (invalid) return deny("invalid_params", "invalid", `invalid parameter at ${safeText(invalid, 100)}`);
    const minRole = typeof def.minRole === "function" ? def.minRole(p) : def.minRole;
    if (!roleAtLeast(device.role, minRole)) {
      this.audit.append({ device: deviceId, action: req.m, outcome: "denied", detail: { reason: "role", have: device.role, need: minRole } });
      return fail("forbidden", `requires role ${minRole}`);
    }
    const bound = { commandId: req.id, principal: deviceId, method: req.m, params: p, exp: req.exp };
    const repeat = admitted.repeat;
    if (repeat) {
      if (this.running.has(req.id)) return fail("in_progress", "this command is still running");
      // The one repeat that goes further: the identical command presenting its own approval.
      if (!(repeat.await && this.approvals.awaiting(p.confirm, bound))) {
        this.audit.append({ device: deviceId, action: req.m, outcome: "info", detail: { repeated: true, command: req.id } });
        return this.gate.recorded<InnerMessage>(req.id, repeat) ?? fail("outcome_unknown", "this command was already received and is not run again; its result is not available");
      }
    }
    this.running.add(req.id);
    let response: InnerMessage;
    let awaiting = false;
    try {
      const destructive = typeof def.destructive === "function" ? def.destructive(p) : !!def.destructive;
      if (destructive) {
        const declared = typeof def.approval === "function" ? def.approval(p) : def.approval;
        const mode: ApprovalMode = this.policy.localApprovalMethods.includes(req.m) ? "local" : declared ?? this.policy.destructiveApproval;
        if (p.confirm === undefined) {
          const summary = safeText(`${def.summarize?.(p) ?? req.m} — ${canonicalJson(input)}`, MAX_SUMMARY + 1);
          if (summary.length > MAX_SUMMARY) throw new RpcError("too_large", "request is too large to be shown to an approver");
          const a = this.approvals.request(bound, summary, mode);
          this.audit.append({ device: deviceId, action: req.m, outcome: "info", detail: { approval: a.id, mode, command: req.id } });
          awaiting = true;
          response = fail("approval_required", mode === "local" ? "approve this on the agent machine, then send the same command again with confirm" : "approve this on another admin device or the agent machine, then send the same command again with confirm", {
            approval: { id: a.id, mode, summary, expiresAt: Math.floor(a.expiresAt / 1000) },
          });
          this.gate.record(req.id, response, awaiting);
          this.running.delete(req.id);
          return response;
        }
        const c = this.approvals.consume(bound, p.confirm, this.trustedApprover);
        // Still waiting: nothing is recorded, the same command may ask again.
        if (!c.ok && c.code === "approval_pending") {
          this.running.delete(req.id);
          return fail(c.code, c.message);
        }
        if (!c.ok) throw new RpcError(c.code, c.message);
        this.gate.begin(req.id);
      }
      // Checked again immediately before execution.
      if (isExpired(req.exp, this.gate.now())) throw new RpcError("expired", "command expired");
      const assertLive = () => {
        if (isExpired(req.exp, this.gate.now())) throw new RpcError("expired", "command expired");
      };
      const result = await def.handler(input, { device, via, expiresAt: req.exp, assertLive });
      this.audit.append({ device: deviceId, action: req.m, outcome: "ok", ...(destructive ? { detail: { destructive: true } } : {}) });
      response = reply(result);
    } catch (e) {
      const err = e as { code?: unknown; message?: string; data?: Record<string, unknown> };
      const code = typeof err.code === "string" && (KNOWN_CODES.has(err.code) || e instanceof RpcError) ? err.code : "internal";
      const message = code === "internal" ? "internal error" : safeText(err.message ?? code, 200);
      this.audit.append({ device: deviceId, action: req.m, outcome: "error", detail: { code, message: safeText(err.message ?? "", 200) } });
      response = fail(code, message, e instanceof RpcError ? err.data : undefined);
    }
    this.gate.record(req.id, response, false);
    this.running.delete(req.id);
    return response;
  }
}
