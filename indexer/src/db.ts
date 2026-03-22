/**
 * Database layer — SQLite (dev) or PostgreSQL (prod) via @vercel/postgres / better-sqlite3
 *
 * Switches based on DATABASE_URL env variable:
 *   - starts with "postgres://" or "postgresql://" → PostgreSQL (pg module)
 *   - absent or "sqlite" → SQLite (better-sqlite3) at ./data/indexer.db
 */

import { execSync } from 'child_process';
import { mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── Types ─────────────────────────────────────────────────────────────────────

export interface BountyRecord {
  bountyId: string;
  issueNumber: number;
  reward: string;
  rewardToken: string;
  tier: string;
  creatorAddress: string;
  status: string;
  createdSlot: number;
  createdAt: string;
  completedAt?: string;
  completedSlot?: number;
  contributorAddress?: string;
  prUrl?: string;
  rewardPaid?: string;
  cancelledAt?: string;
  cancelReason?: string;
  cancelledSlot?: number;
}

export interface ContributorRecord {
  address: string;
  githubHandle: string;
  tier: string;
  status: string;
  registeredSlot: number;
  registeredAt: string;
  bountiesCompleted?: number;
  totalEarned?: string;
  reputation?: number;
  bannedAt?: string;
  banReason?: string;
  slashCount?: number;
}

export interface EventRecord {
  txSignature: string;
  eventType: string;
  slot: number;
  timestamp: number;
  payload: string;
}

export interface IndexerState {
  key: string;
  value: string;
}

// ── Database interface ────────────────────────────────────────────────────────

export interface Database {
  // Lifecycle
  initialize(): Promise<void>;
  close(): Promise<void>;

  // State
  getState(key: string): Promise<string | null>;
  setState(key: string, value: string): Promise<void>;

  // Bounties
  upsertBounty(record: BountyRecord): Promise<void>;
  updateBountyStatus(bountyId: string, status: string, extra?: Partial<BountyRecord>): Promise<void>;
  getBounty(bountyId: string): Promise<BountyRecord | null>;
  listBounties(opts?: { status?: string; page?: number; pageSize?: number }): Promise<{ data: BountyRecord[]; total: number }>;

  // Contributors
  upsertContributor(record: ContributorRecord): Promise<void>;
  incrementContributorStats(address: string, delta: { bountiesCompleted?: number; totalEarned?: bigint }): Promise<void>;
  slashContributor(address: string, extra: { slashAmount: bigint; reason: string; slashedSlot: number; slashedAt: string }): Promise<void>;
  getContributor(address: string): Promise<ContributorRecord | null>;
  listContributors(opts?: { page?: number; pageSize?: number }): Promise<{ data: ContributorRecord[]; total: number }>;

  // Events
  insertEvent(record: EventRecord): Promise<void>;
  listEvents(opts?: { eventType?: string; fromSlot?: number; page?: number; pageSize?: number }): Promise<{ data: EventRecord[]; total: number }>;
}

// ── SQLite implementation ─────────────────────────────────────────────────────

export class SQLiteDatabase implements Database {
  // We use dynamic require to keep imports optional
  private db!: {
    exec(sql: string): void;
    prepare(sql: string): {
      get(...args: unknown[]): unknown;
      all(...args: unknown[]): unknown[];
      run(...args: unknown[]): { changes: number };
    };
    close(): void;
  };

  private readonly path: string;

  constructor(path?: string) {
    this.path = path ?? join(__dirname, '../../data/indexer.db');
  }

  async initialize(): Promise<void> {
    mkdirSync(dirname(this.path), { recursive: true });
    // Dynamic import to avoid hard dep in non-SQLite environments
    const Database = (await import('better-sqlite3')).default;
    this.db = new Database(this.path) as typeof this.db;
    this.db.exec(`PRAGMA journal_mode=WAL;`);
    this.runMigrations();
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bounties (
        bounty_id          TEXT PRIMARY KEY,
        issue_number       INTEGER,
        reward             TEXT NOT NULL,
        reward_token       TEXT NOT NULL,
        tier               TEXT NOT NULL,
        creator_address    TEXT NOT NULL,
        status             TEXT NOT NULL DEFAULT 'open',
        created_slot       INTEGER,
        created_at         TEXT,
        completed_at       TEXT,
        completed_slot     INTEGER,
        contributor_address TEXT,
        pr_url             TEXT,
        reward_paid        TEXT,
        cancelled_at       TEXT,
        cancel_reason      TEXT,
        cancelled_slot     INTEGER
      );

      CREATE TABLE IF NOT EXISTS contributors (
        address            TEXT PRIMARY KEY,
        github_handle      TEXT UNIQUE,
        tier               TEXT NOT NULL,
        status             TEXT NOT NULL DEFAULT 'active',
        registered_slot    INTEGER,
        registered_at      TEXT,
        bounties_completed INTEGER NOT NULL DEFAULT 0,
        total_earned       TEXT NOT NULL DEFAULT '0',
        reputation         INTEGER NOT NULL DEFAULT 0,
        banned_at          TEXT,
        ban_reason         TEXT,
        slash_count        INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS events (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        tx_signature   TEXT UNIQUE,
        event_type     TEXT NOT NULL,
        slot           INTEGER NOT NULL,
        timestamp      INTEGER NOT NULL,
        payload        TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS indexer_state (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_type  ON events(event_type);
      CREATE INDEX IF NOT EXISTS idx_events_slot  ON events(slot);
      CREATE INDEX IF NOT EXISTS idx_bounties_status ON bounties(status);
    `);
  }

  async getState(key: string): Promise<string | null> {
    const row = this.db.prepare('SELECT value FROM indexer_state WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  async setState(key: string, value: string): Promise<void> {
    this.db.prepare('INSERT OR REPLACE INTO indexer_state (key, value) VALUES (?, ?)').run(key, value);
  }

  async upsertBounty(r: BountyRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO bounties (bounty_id, issue_number, reward, reward_token, tier, creator_address,
        status, created_slot, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(bounty_id) DO UPDATE SET
        status = excluded.status,
        reward = excluded.reward
    `).run(r.bountyId, r.issueNumber, r.reward, r.rewardToken, r.tier, r.creatorAddress,
           r.status, r.createdSlot, r.createdAt);
  }

  async updateBountyStatus(bountyId: string, status: string, extra: Partial<BountyRecord> = {}): Promise<void> {
    const fields = Object.entries(extra)
      .map(([k]) => `${k.replace(/([A-Z])/g, '_$1').toLowerCase()} = ?`)
      .join(', ');
    const values = Object.values(extra);
    if (fields) {
      this.db.prepare(`UPDATE bounties SET status = ?, ${fields} WHERE bounty_id = ?`)
        .run(status, ...values, bountyId);
    } else {
      this.db.prepare(`UPDATE bounties SET status = ? WHERE bounty_id = ?`).run(status, bountyId);
    }
  }

  async getBounty(bountyId: string): Promise<BountyRecord | null> {
    return (this.db.prepare('SELECT * FROM bounties WHERE bounty_id = ?').get(bountyId) as BountyRecord | undefined) ?? null;
  }

  async listBounties(opts: { status?: string; page?: number; pageSize?: number } = {}): Promise<{ data: BountyRecord[]; total: number }> {
    const { status, page = 1, pageSize = 20 } = opts;
    const where = status ? 'WHERE status = ?' : '';
    const args  = status ? [status] : [];
    const total = (this.db.prepare(`SELECT COUNT(*) as n FROM bounties ${where}`).get(...args) as { n: number }).n;
    const data  = this.db.prepare(`SELECT * FROM bounties ${where} ORDER BY created_slot DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize) as BountyRecord[];
    return { data, total };
  }

  async upsertContributor(r: ContributorRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO contributors (address, github_handle, tier, status, registered_slot, registered_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET tier = excluded.tier, status = excluded.status
    `).run(r.address, r.githubHandle, r.tier, r.status, r.registeredSlot, r.registeredAt);
  }

  async incrementContributorStats(address: string, delta: { bountiesCompleted?: number; totalEarned?: bigint }): Promise<void> {
    if (delta.bountiesCompleted) {
      this.db.prepare('UPDATE contributors SET bounties_completed = bounties_completed + ? WHERE address = ?').run(delta.bountiesCompleted, address);
    }
    if (delta.totalEarned !== undefined) {
      const current = (this.db.prepare('SELECT total_earned FROM contributors WHERE address = ?').get(address) as { total_earned: string } | undefined)?.total_earned ?? '0';
      const updated = BigInt(current) + delta.totalEarned;
      this.db.prepare('UPDATE contributors SET total_earned = ? WHERE address = ?').run(updated.toString(), address);
    }
  }

  async slashContributor(address: string, extra: { slashAmount: bigint; reason: string; slashedSlot: number; slashedAt: string }): Promise<void> {
    this.db.prepare('UPDATE contributors SET slash_count = slash_count + 1, status = ? WHERE address = ?').run('slashed', address);
  }

  async getContributor(address: string): Promise<ContributorRecord | null> {
    return (this.db.prepare('SELECT * FROM contributors WHERE address = ?').get(address) as ContributorRecord | undefined) ?? null;
  }

  async listContributors(opts: { page?: number; pageSize?: number } = {}): Promise<{ data: ContributorRecord[]; total: number }> {
    const { page = 1, pageSize = 20 } = opts;
    const total = (this.db.prepare('SELECT COUNT(*) as n FROM contributors').get() as { n: number }).n;
    const data  = this.db.prepare('SELECT * FROM contributors ORDER BY bounties_completed DESC LIMIT ? OFFSET ?').all(pageSize, (page - 1) * pageSize) as ContributorRecord[];
    return { data, total };
  }

  async insertEvent(r: EventRecord): Promise<void> {
    this.db.prepare('INSERT OR IGNORE INTO events (tx_signature, event_type, slot, timestamp, payload) VALUES (?, ?, ?, ?, ?)')
      .run(r.txSignature, r.eventType, r.slot, r.timestamp, r.payload);
  }

  async listEvents(opts: { eventType?: string; fromSlot?: number; page?: number; pageSize?: number } = {}): Promise<{ data: EventRecord[]; total: number }> {
    const { eventType, fromSlot, page = 1, pageSize = 50 } = opts;
    const conditions: string[] = [];
    const args: unknown[] = [];
    if (eventType) { conditions.push('event_type = ?'); args.push(eventType); }
    if (fromSlot)  { conditions.push('slot >= ?');      args.push(fromSlot); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) as n FROM events ${where}`).get(...args) as { n: number }).n;
    const data  = this.db.prepare(`SELECT * FROM events ${where} ORDER BY slot DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize) as EventRecord[];
    return { data, total };
  }
}
