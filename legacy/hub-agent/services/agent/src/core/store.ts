/**
 * The Core's store for sources, dashboards and workspaces (node:sqlite, no new dependency).
 *
 * Every row carries an HMAC under a key in the OS secret store, so an edited or forged row (for
 * example a source re-pointed at another host) is refused. This does NOT detect a whole older copy of
 * the database or a deleted row, and does not stop software running as the same user (docs/security-p2.md).
 */
import { timingSafeEqual } from "node:crypto";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hmacHex } from "../security/at-rest.js";
import { StateIntegrityError } from "../state.js";
import { canonicalJson } from "../util/canonical.js";
import { ensurePrivateDir } from "../util/fsx.js";

export type Kind = "source" | "dashboard" | "workspace";

export class CoreStore {
  private readonly db: DatabaseSync;

  /** `path` null keeps everything in memory (tests). */
  constructor(path: string | null, private readonly key: Buffer) {
    if (path) ensurePrivateDir(dirname(path));
    this.db = new DatabaseSync(path ?? ":memory:");
    this.db.exec("PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS docs (kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, mac TEXT NOT NULL, PRIMARY KEY (kind, id))");
  }

  private mac(kind: Kind, id: string, body: string): string {
    return hmacHex(this.key, canonicalJson({ kind, id, body }));
  }

  private verified<T>(kind: Kind, row: { id: string; body: string; mac: string }): T {
    const want = Buffer.from(this.mac(kind, row.id, row.body));
    const got = Buffer.from(row.mac);
    if (want.length !== got.length || !timingSafeEqual(want, got)) {
      throw new StateIntegrityError(`a stored ${kind} was changed outside Nexus`);
    }
    return JSON.parse(row.body) as T;
  }

  get<T>(kind: Kind, id: string): T | undefined {
    const row = this.db.prepare("SELECT id, body, mac FROM docs WHERE kind = ? AND id = ?").get(kind, id) as { id: string; body: string; mac: string } | undefined;
    return row ? this.verified<T>(kind, row) : undefined;
  }

  list<T>(kind: Kind): T[] {
    const rows = this.db.prepare("SELECT id, body, mac FROM docs WHERE kind = ? ORDER BY id").all(kind) as { id: string; body: string; mac: string }[];
    return rows.map((r) => this.verified<T>(kind, r));
  }

  put(kind: Kind, id: string, value: unknown): void {
    const body = JSON.stringify(value);
    this.db.prepare("INSERT INTO docs (kind, id, body, mac) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET body = excluded.body, mac = excluded.mac")
      .run(kind, id, body, this.mac(kind, id, body));
  }

  delete(kind: Kind, id: string): boolean {
    return Number(this.db.prepare("DELETE FROM docs WHERE kind = ? AND id = ?").run(kind, id).changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
