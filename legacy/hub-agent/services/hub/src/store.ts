/**
 * Hub persistence. Holds only routing metadata and opaque ciphertext envelopes
 * (docs/hub-protocol.md §10). Backed by Node's built-in SQLite (no native modules).
 */
import { DatabaseSync } from "node:sqlite";

export interface MailboxItem {
  seq: number;
  sender: string;
  envJson: string;
}

export interface PushRegistration {
  provider: "fcm" | "apns";
  token: string;
}

export interface Store {
  upsertDevice(id: string, spk: Uint8Array, now: number): void;
  deviceExists(id: string): boolean;
  deleteDevice(id: string): void;

  addGrant(owner: string, peer: string, now: number): void;
  removeGrant(owner: string, peer: string): void;
  hasGrant(owner: string, peer: string): boolean;
  isMutual(a: string, b: string): boolean;
  listGrants(owner: string): string[];
  countGrants(owner: string): number;
  /** Devices that `id` has a mutual grant with. */
  mutualPeers(id: string): string[];
  deleteAllGrants(id: string): void;

  /** Returns the new seq, or undefined if (sender, recipient, msgId) already exists. */
  enqueue(recipient: string, sender: string, msgId: string, envJson: string, now: number, expires: number): number | undefined;
  mailboxUsage(recipient: string): { count: number; bytes: number };
  pending(recipient: string, limit: number): MailboxItem[];
  ackMailbox(recipient: string, seqs: number[]): number;
  purgeBetween(a: string, b: string): void;
  deleteMailboxOf(id: string): void;

  openPairing(th: string, agent: string, exp: number): "ok" | "conflict";
  closePairing(th: string, agent: string): void;
  countOpenPairings(agent: string, now: number): number;
  /** Atomically consumes an unexpired pairing token hash; returns the agent id. */
  consumePairing(th: string, now: number): string | undefined;
  deletePairingsOf(agent: string): void;

  setPush(id: string, reg: PushRegistration, now: number): void;
  getPush(id: string): PushRegistration | undefined;
  deletePush(id: string): void;

  // ---- closed enrolment: accounts and their registered devices ----
  addMember(account: string, id: string, role: "core" | "device", now: number): void;
  removeMember(account: string, id: string): void;
  isMember(id: string): boolean;
  accountsOf(id: string): string[];
  /** The account this device is the Core of. */
  coreAccount(id: string): string | undefined;
  membersOf(account: string): string[];
  shareAccount(a: string, b: string): boolean;
  /** Only the hash of a one-time enrolment code is stored. */
  createEnrolment(hash: string, exp: number): void;
  consumeEnrolment(hash: string, now: number): boolean;
  /** Remembers a sealed message id; false if it was already seen (also after it was acknowledged). */
  markSeen(sender: string, recipient: string, msgId: string, expires: number): boolean;

  sweep(now: number): { mailbox: number; pairings: number };
  close(): void;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, spk BLOB NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS grants (
  owner TEXT NOT NULL, peer TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (owner, peer)
) STRICT;
CREATE INDEX IF NOT EXISTS grants_peer ON grants(peer);
CREATE TABLE IF NOT EXISTS mailbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL, sender TEXT NOT NULL, msg_id TEXT NOT NULL,
  env TEXT NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  UNIQUE (sender, recipient, msg_id)
) STRICT;
CREATE INDEX IF NOT EXISTS mailbox_recipient ON mailbox(recipient, seq);
CREATE INDEX IF NOT EXISTS mailbox_expires ON mailbox(expires);
CREATE TABLE IF NOT EXISTS pairings (
  th TEXT PRIMARY KEY, agent TEXT NOT NULL, exp INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS members (
  account TEXT NOT NULL, device TEXT NOT NULL, role TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (account, device)
) STRICT;
CREATE INDEX IF NOT EXISTS members_device ON members(device);
CREATE TABLE IF NOT EXISTS enrolments (
  hash TEXT PRIMARY KEY, exp INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS seen (
  sender TEXT NOT NULL, recipient TEXT NOT NULL, msg_id TEXT NOT NULL, expires INTEGER NOT NULL,
  PRIMARY KEY (sender, recipient, msg_id)
) STRICT;
CREATE TABLE IF NOT EXISTS push (
  device TEXT PRIMARY KEY, provider TEXT NOT NULL, token TEXT NOT NULL, updated INTEGER NOT NULL
) STRICT;
`;

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  private run(sql: string, ...params: (string | number | Uint8Array)[]) {
    return this.db.prepare(sql).run(...params);
  }

  private get<T>(sql: string, ...params: (string | number)[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private all<T>(sql: string, ...params: (string | number)[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  upsertDevice(id: string, spk: Uint8Array, now: number): void {
    this.run(
      `INSERT INTO devices (id, spk, first_seen, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen`,
      id, spk, now, now,
    );
  }

  deviceExists(id: string): boolean {
    return this.get("SELECT 1 AS x FROM devices WHERE id = ?", id) !== undefined;
  }

  deleteDevice(id: string): void {
    this.run("DELETE FROM devices WHERE id = ?", id);
  }

  addGrant(owner: string, peer: string, now: number): void {
    this.run("INSERT OR IGNORE INTO grants (owner, peer, created) VALUES (?, ?, ?)", owner, peer, now);
  }

  removeGrant(owner: string, peer: string): void {
    this.run("DELETE FROM grants WHERE owner = ? AND peer = ?", owner, peer);
  }

  hasGrant(owner: string, peer: string): boolean {
    return this.get("SELECT 1 AS x FROM grants WHERE owner = ? AND peer = ?", owner, peer) !== undefined;
  }

  isMutual(a: string, b: string): boolean {
    return this.hasGrant(a, b) && this.hasGrant(b, a);
  }

  listGrants(owner: string): string[] {
    return this.all<{ peer: string }>("SELECT peer FROM grants WHERE owner = ? ORDER BY peer", owner).map((r) => r.peer);
  }

  countGrants(owner: string): number {
    return this.get<{ n: number }>("SELECT COUNT(*) AS n FROM grants WHERE owner = ?", owner)!.n;
  }

  mutualPeers(id: string): string[] {
    return this.all<{ peer: string }>(
      `SELECT g.peer FROM grants g JOIN grants r ON r.owner = g.peer AND r.peer = g.owner WHERE g.owner = ?
         AND EXISTS (SELECT 1 FROM members a JOIN members b ON a.account = b.account WHERE a.device = g.owner AND b.device = g.peer)`,
      id,
    ).map((r) => r.peer);
  }

  deleteAllGrants(id: string): void {
    this.run("DELETE FROM grants WHERE owner = ? OR peer = ?", id, id);
  }

  enqueue(recipient: string, sender: string, msgId: string, envJson: string, now: number, expires: number): number | undefined {
    const r = this.run(
      `INSERT OR IGNORE INTO mailbox (recipient, sender, msg_id, env, size, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      recipient, sender, msgId, envJson, Buffer.byteLength(envJson), now, expires,
    );
    return r.changes === 0 ? undefined : Number(r.lastInsertRowid);
  }

  mailboxUsage(recipient: string): { count: number; bytes: number } {
    const r = this.get<{ n: number; b: number | null }>("SELECT COUNT(*) AS n, SUM(size) AS b FROM mailbox WHERE recipient = ?", recipient)!;
    return { count: r.n, bytes: r.b ?? 0 };
  }

  pending(recipient: string, limit: number): MailboxItem[] {
    return this.all<{ seq: number; sender: string; env: string }>(
      "SELECT seq, sender, env FROM mailbox WHERE recipient = ? ORDER BY seq LIMIT ?", recipient, limit,
    ).map((r) => ({ seq: r.seq, sender: r.sender, envJson: r.env }));
  }

  ackMailbox(recipient: string, seqs: number[]): number {
    let n = 0;
    const stmt = this.db.prepare("DELETE FROM mailbox WHERE recipient = ? AND seq = ?");
    for (const s of seqs) n += Number(stmt.run(recipient, s).changes);
    return n;
  }

  purgeBetween(a: string, b: string): void {
    this.run("DELETE FROM mailbox WHERE (recipient = ? AND sender = ?) OR (recipient = ? AND sender = ?)", a, b, b, a);
  }

  deleteMailboxOf(id: string): void {
    this.run("DELETE FROM mailbox WHERE recipient = ? OR sender = ?", id, id);
  }

  openPairing(th: string, agent: string, exp: number): "ok" | "conflict" {
    const existing = this.get<{ agent: string }>("SELECT agent FROM pairings WHERE th = ?", th);
    if (existing && existing.agent !== agent) return "conflict";
    this.run("INSERT INTO pairings (th, agent, exp) VALUES (?, ?, ?) ON CONFLICT(th) DO UPDATE SET exp = excluded.exp", th, agent, exp);
    return "ok";
  }

  closePairing(th: string, agent: string): void {
    this.run("DELETE FROM pairings WHERE th = ? AND agent = ?", th, agent);
  }

  countOpenPairings(agent: string, now: number): number {
    return this.get<{ n: number }>("SELECT COUNT(*) AS n FROM pairings WHERE agent = ? AND exp > ?", agent, now)!.n;
  }

  consumePairing(th: string, now: number): string | undefined {
    const row = this.get<{ agent: string; exp: number }>("SELECT agent, exp FROM pairings WHERE th = ?", th);
    if (!row) return undefined;
    const deleted = this.run("DELETE FROM pairings WHERE th = ?", th).changes;
    if (Number(deleted) !== 1 || row.exp <= now) return undefined;
    return row.agent;
  }

  deletePairingsOf(agent: string): void {
    this.run("DELETE FROM pairings WHERE agent = ?", agent);
  }

  setPush(id: string, reg: PushRegistration, now: number): void {
    this.run(
      `INSERT INTO push (device, provider, token, updated) VALUES (?, ?, ?, ?)
       ON CONFLICT(device) DO UPDATE SET provider = excluded.provider, token = excluded.token, updated = excluded.updated`,
      id, reg.provider, reg.token, now,
    );
  }

  getPush(id: string): PushRegistration | undefined {
    return this.get<PushRegistration>("SELECT provider, token FROM push WHERE device = ?", id);
  }

  deletePush(id: string): void {
    this.run("DELETE FROM push WHERE device = ?", id);
  }

  addMember(account: string, id: string, role: "core" | "device", now: number): void {
    this.run("INSERT OR IGNORE INTO members (account, device, role, created) VALUES (?, ?, ?, ?)", account, id, role, now);
  }

  removeMember(account: string, id: string): void {
    this.run("DELETE FROM members WHERE account = ? AND device = ?", account, id);
  }

  isMember(id: string): boolean {
    return this.get("SELECT 1 AS x FROM members WHERE device = ?", id) !== undefined;
  }

  accountsOf(id: string): string[] {
    return this.all<{ account: string }>("SELECT account FROM members WHERE device = ? ORDER BY account", id).map((r) => r.account);
  }

  coreAccount(id: string): string | undefined {
    return this.get<{ account: string }>("SELECT account FROM members WHERE device = ? AND role = 'core'", id)?.account;
  }

  membersOf(account: string): string[] {
    return this.all<{ device: string }>("SELECT device FROM members WHERE account = ? ORDER BY device", account).map((r) => r.device);
  }

  shareAccount(a: string, b: string): boolean {
    return this.get("SELECT 1 AS x FROM members x JOIN members y ON x.account = y.account WHERE x.device = ? AND y.device = ?", a, b) !== undefined;
  }

  createEnrolment(hash: string, exp: number): void {
    this.run("INSERT INTO enrolments (hash, exp) VALUES (?, ?)", hash, exp);
  }

  consumeEnrolment(hash: string, now: number): boolean {
    return Number(this.run("DELETE FROM enrolments WHERE hash = ? AND exp > ?", hash, now).changes) === 1;
  }

  markSeen(sender: string, recipient: string, msgId: string, expires: number): boolean {
    return Number(this.run("INSERT OR IGNORE INTO seen (sender, recipient, msg_id, expires) VALUES (?, ?, ?, ?)", sender, recipient, msgId, expires).changes) === 1;
  }

  sweep(now: number): { mailbox: number; pairings: number } {
    this.run("DELETE FROM enrolments WHERE exp <= ?", now);
    this.run("DELETE FROM seen WHERE expires <= ?", now);
    // Grants left behind by pairing attempts that the Core never accepted.
    this.run("DELETE FROM grants WHERE created <= ? AND owner NOT IN (SELECT device FROM members)", now - 3600);
    const m = this.run("DELETE FROM mailbox WHERE expires <= ?", now).changes;
    const p = this.run("DELETE FROM pairings WHERE exp <= ?", now).changes;
    return { mailbox: Number(m), pairings: Number(p) };
  }

  close(): void {
    this.db.close();
  }
}
