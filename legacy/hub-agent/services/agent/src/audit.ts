import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { hmacHex } from "./security/at-rest.js";
import { redactValue } from "./security/redact.js";
import { canonicalJson } from "./util/canonical.js";
import { ensurePrivateDir, readJsonFile, writeJsonAtomic } from "./util/fsx.js";

/**
 * Local audit log of remote actions (JSON lines).
 *
 * Each line carries an HMAC (key held in the OS secret store) over itself and the previous line's HMAC,
 * and `<log>.anchor` holds an authenticated copy of the newest {seq, h}. Editing, reordering, deleting
 * or truncating lines is detected by someone who can write the files but cannot read the key.
 * NOT protected: an attacker who can use the key (same OS user), or who restores an older log together
 * with its older anchor. Compare `head` with a value noted elsewhere to catch that (docs/agent.md §2).
 */
export interface AuditEntry {
  device?: string;
  action: string;
  outcome: "ok" | "denied" | "error" | "info";
  detail?: Record<string, unknown>;
}

export interface AuditHead {
  seq: number;
  h: string;
}

export interface AuditVerdict {
  ok: boolean;
  lines: number;
  badLine?: number;
  reason?: "bad_line" | "anchor_missing" | "anchor_invalid" | "truncated" | "missing" | "expected_head_missing";
  head?: AuditHead;
  /** Integrity failures the agent itself detected and recorded at an earlier start. */
  incidents: number;
}

const ZERO = "0".repeat(64);
const anchorPath = (p: string) => `${p}.anchor`;
const anchorMac = (key: Buffer, a: AuditHead) => hmacHex(key, `nexus-audit-anchor|${a.seq}|${a.h}`);

export class AuditLog {
  private prev = ZERO;
  private seq = 0;
  private key: Buffer | undefined;
  private pending: AuditEntry[] = [];
  readonly memory: Record<string, unknown>[] = [];

  constructor(private readonly path: string | null, private readonly nowMs: () => number = Date.now) {
    if (!path) this.key = randomBytes(32);
  }

  get head(): AuditHead {
    return { seq: this.seq, h: this.prev };
  }

  /**
   * Checks the existing log and continues it. A log that fails verification is preserved under a
   * `.broken-<time>` name (evidence is never overwritten) and the failure is recorded in the new log.
   * `expectExisting`: the key already existed, so a missing log is itself suspicious.
   */
  open(key: Buffer, expectExisting = false): { incident?: string } {
    if (!this.path) return {};
    this.key = key;
    let incident: string | undefined;
    const present = existsSync(this.path) || existsSync(anchorPath(this.path));
    if (present) {
      const v = verifyAuditLog(this.path, key);
      if (v.ok) {
        this.prev = v.head?.h ?? ZERO;
        this.seq = v.head?.seq ?? 0;
      } else {
        incident = v.reason ?? "bad_line";
        const suffix = `.broken-${this.nowMs()}`;
        const anchor = readAnchor(this.path);
        this.seq = Math.max(anchor?.seq ?? 0, v.head?.seq ?? 0);
        for (const f of [this.path, anchorPath(this.path)]) if (existsSync(f)) renameSync(f, f + suffix);
      }
    } else if (expectExisting) {
      incident = "missing";
    }
    if (incident) this.write({ action: "audit.integrity_failure", outcome: "error", detail: { reason: incident } });
    for (const e of this.pending.splice(0)) this.write(e);
    return incident ? { incident } : {};
  }

  append(e: AuditEntry): void {
    if (!this.key) {
      this.pending.push(e);
      return;
    }
    this.write(e);
  }

  private write(e: AuditEntry): void {
    const key = this.key!;
    const body = { seq: ++this.seq, ts: new Date(this.nowMs()).toISOString(), prev: this.prev, ...redactValue(e) };
    const h = hmacHex(key, canonicalJson(body));
    const line = { ...body, h };
    this.prev = h;
    this.memory.push(line);
    if (this.memory.length > 1000) this.memory.shift();
    if (this.path) {
      ensurePrivateDir(dirname(this.path));
      appendFileSync(this.path, JSON.stringify(line) + "\n", { mode: 0o600 });
      const head = { seq: this.seq, h };
      writeJsonAtomic(anchorPath(this.path), { ...head, mac: anchorMac(key, head) });
    }
  }
}

function readAnchor(path: string): (AuditHead & { mac: string }) | undefined {
  try {
    return readJsonFile<(AuditHead & { mac: string }) | undefined>(anchorPath(path), undefined);
  } catch {
    return { seq: 0, h: "", mac: "" }; // present but unreadable → fails the MAC check
  }
}

export function verifyAuditLog(path: string, key: Buffer, expect?: AuditHead): AuditVerdict {
  // Anchor first: a running agent may append between the two reads, and extra lines are harmless.
  const anchor = readAnchor(path);
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
  let prev = ZERO;
  let head: AuditHead | undefined;
  let incidents = 0;
  let sawAnchor = false;
  let sawExpected = false;
  const fail = (reason: NonNullable<AuditVerdict["reason"]>, badLine?: number): AuditVerdict =>
    ({ ok: false, lines: lines.length, reason, incidents, ...(badLine ? { badLine } : {}), ...(head ? { head } : {}) });
  for (let i = 0; i < lines.length; i++) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(lines[i]!) as Record<string, unknown>;
    } catch {
      return fail("bad_line", i + 1);
    }
    const { h, ...body } = parsed;
    if (body.prev !== prev || hmacHex(key, canonicalJson(body)) !== h) return fail("bad_line", i + 1);
    prev = h as string;
    head = { seq: body.seq as number, h: prev };
    if (body.action === "audit.integrity_failure") incidents++;
    if (anchor && head.seq === anchor.seq && head.h === anchor.h) sawAnchor = true;
    if (expect && head.seq === expect.seq && head.h === expect.h) sawExpected = true;
  }
  if (!anchor) return lines.length === 0 ? fail("missing") : fail("anchor_missing");
  if (anchor.mac !== anchorMac(key, anchor)) return fail("anchor_invalid");
  // Lines after the anchor are fine (crash between append and anchor update): they carry valid HMACs.
  if (!sawAnchor) return fail("truncated");
  if (expect && !sawExpected) return fail("expected_head_missing");
  return { ok: true, lines: lines.length, incidents, ...(head ? { head } : {}) };
}
