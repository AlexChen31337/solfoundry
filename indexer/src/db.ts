/**
 * SQLite storage layer for the SolFoundry Event Indexer.
 *
 * Uses better-sqlite3 for synchronous, fast, single-file persistence.
 * Provides:
 *  - Schema creation and migrations
 *  - Event insertion (idempotent by signature)
 *  - Querying: all events, by type, by contributor, with pagination
 *  - Stats computation: aggregate counts cached in a stats table
 */

import Database from 'better-sqlite3';
import type { IndexedEvent, EventStats, EventType, ContributorEventSummary, PaginatedResponse } from './types';
import { logger } from './index';

let db: Database.Database;

// ─── Schema ───────────────────────────────────────────────────────────────────

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    type            TEXT    NOT NULL,
    signature       TEXT    NOT NULL UNIQUE,
    slot            INTEGER NOT NULL,
    timestamp       INTEGER NOT NULL,
    program_id      TEXT    NOT NULL,
    actor           TEXT,
    bounty_id       INTEGER,
    issue_number    INTEGER,
    reward_amount   INTEGER,
    tier            INTEGER,
    contributor_address TEXT,
    contributor_github  TEXT,
    reputation_after    INTEGER,
    description     TEXT    NOT NULL,
    raw_data        TEXT    NOT NULL DEFAULT '{}',
    indexed_at      TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_events_type       ON events(type);
  CREATE INDEX IF NOT EXISTS idx_events_timestamp   ON events(timestamp);
  CREATE INDEX IF NOT EXISTS idx_events_contributor ON events(contributor_address);
  CREATE INDEX IF NOT EXISTS idx_events_bounty_id   ON events(bounty_id);
  CREATE INDEX IF NOT EXISTS idx_events_slot        ON events(slot);

  CREATE TABLE IF NOT EXISTS stats (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS migrations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE,
    applied_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`;

// ─── Init / Migrate ───────────────────────────────────────────────────────────

export function initDatabase(dbPath: string): Database.Database {
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  runMigrations();
  return db;
}

function runMigrations(): void {
  const applied = new Set(
    db.prepare('SELECT name FROM migrations').all().map((r: any) => r.name),
  );

  const migrations: Array<{ name: string; sql: string }> = [
    {
      name: '001_add_pr_url',
      sql: `ALTER TABLE events ADD COLUMN pr_url TEXT DEFAULT NULL;`,
    },
    {
      name: '002_add_metadata_uri',
      sql: `ALTER TABLE events ADD COLUMN metadata_uri TEXT DEFAULT NULL;`,
    },
  ];

  const insert = db.prepare('INSERT INTO migrations (name) VALUES (?)');

  for (const m of migrations) {
    if (applied.has(m.name)) continue;
    db.exec(m.sql);
    insert.run(m.name);
  }
}

export function getDb(): Database.Database {
  if (!db) throw new Error('Database not initialized — call initDatabase() first');
  return db;
}

// ─── Insert ───────────────────────────────────────────────────────────────────

const INSERT_SQL = `
  INSERT OR IGNORE INTO events
    (type, signature, slot, timestamp, program_id, actor, bounty_id, issue_number,
     reward_amount, tier, contributor_address, contributor_github, reputation_after,
     description, raw_data)
  VALUES
    (@type, @signature, @slot, @timestamp, @programId, @actor, @bountyId, @issueNumber,
     @rewardAmount, @tier, @contributorAddress, @contributorGithub, @reputationAfter,
     @description, @rawData)
`;

export function insertEvent(event: Omit<IndexedEvent, 'id' | 'indexedAt'>): number {
  const stmt = getDb().prepare(INSERT_SQL);
  const result = stmt.run({
    type: event.type,
    signature: event.signature,
    slot: event.slot,
    timestamp: event.timestamp,
    programId: event.programId,
    actor: event.actor,
    bountyId: event.bountyId,
    issueNumber: event.issueNumber,
    rewardAmount: event.rewardAmount,
    tier: event.tier,
    contributorAddress: event.contributorAddress,
    contributorGithub: event.contributorGithub,
    reputationAfter: event.reputationAfter,
    description: event.description,
    rawData: JSON.stringify(event.rawData),
  });
  return result.changes;
}

export function insertEventBatch(events: Array<Omit<IndexedEvent, 'id' | 'indexedAt'>>): number {
  const stmt = getDb().prepare(INSERT_SQL);
  const tx = getDb().transaction((evts: typeof events) => {
    let inserted = 0;
    for (const e of evts) {
      inserted += stmt.run({
        type: e.type,
        signature: e.signature,
        slot: e.slot,
        timestamp: e.timestamp,
        programId: e.programId,
        actor: e.actor,
        bountyId: e.bountyId,
        issueNumber: e.issueNumber,
        rewardAmount: e.rewardAmount,
        tier: e.tier,
        contributorAddress: e.contributorAddress,
        contributorGithub: e.contributorGithub,
        reputationAfter: e.reputationAfter,
        description: e.description,
        rawData: JSON.stringify(e.rawData),
      }).changes;
    }
    return inserted;
  });
  return tx(events);
}

// ─── Queries ──────────────────────────────────────────────────────────────────

function rowToEvent(row: any): IndexedEvent {
  return {
    id: row.id,
    type: row.type as EventType,
    signature: row.signature,
    slot: row.slot,
    timestamp: row.timestamp,
    programId: row.program_id,
    actor: row.actor,
    bountyId: row.bounty_id,
    issueNumber: row.issue_number,
    rewardAmount: row.reward_amount,
    tier: row.tier,
    contributorAddress: row.contributor_address,
    contributorGithub: row.contributor_github,
    reputationAfter: row.reputation_after,
    description: row.description,
    rawData: JSON.parse(row.raw_data || '{}'),
    indexedAt: row.indexed_at,
  };
}

export function getEvents(page = 1, pageSize = 50): PaginatedResponse<IndexedEvent> {
  const d = getDb();
  const total = (d.prepare('SELECT COUNT(*) as cnt FROM events').get() as any).cnt;
  const offset = (page - 1) * pageSize;
  const rows = d
    .prepare('SELECT * FROM events ORDER BY timestamp DESC LIMIT ? OFFSET ?')
    .all(pageSize, offset);
  return {
    data: rows.map(rowToEvent),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

export function getEventsByType(type: string, page = 1, pageSize = 50): PaginatedResponse<IndexedEvent> {
  const d = getDb();
  const total = (d.prepare('SELECT COUNT(*) as cnt FROM events WHERE type = ?').get(type) as any).cnt;
  const offset = (page - 1) * pageSize;
  const rows = d
    .prepare('SELECT * FROM events WHERE type = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?')
    .all(type, pageSize, offset);
  return {
    data: rows.map(rowToEvent),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

export function getContributorEvents(address: string): ContributorEventSummary {
  const d = getDb();
  const events = d
    .prepare('SELECT * FROM events WHERE contributor_address = ? ORDER BY timestamp DESC')
    .all(address)
    .map(rowToEvent);

  const bountiesCompleted = events.filter((e) => e.type === 'BountyCompleted').length;
  const totalEarned = events.reduce((sum, e) => sum + (e.rewardAmount ?? 0), 0);
  const slashCount = events.filter((e) => e.type === ('ContributorSlashed' as any)).length;
  const lastActive = events.length > 0 ? events[0].indexedAt : null;

  return {
    address,
    totalEvents: events.length,
    bountiesCompleted,
    totalEarned,
    slashCount,
    lastActive,
    events,
  };
}

// ─── Stats ────────────────────────────────────────────────────────────────────

export function computeStats(): EventStats {
  const d = getDb();

  const totalEvents = (d.prepare('SELECT COUNT(*) as cnt FROM events').get() as any).cnt;

  const byType: Record<string, number> = {};
  const typeRows = d.prepare('SELECT type, COUNT(*) as cnt FROM events GROUP BY type').all() as any[];
  for (const row of typeRows) {
    byType[row.type] = row.cnt;
  }

  const totalBountiesCreated = byType['BountyCreated'] ?? 0;
  const totalBountiesCompleted = byType['BountyCompleted'] ?? 0;

  const contributorsRow = d.prepare(
    "SELECT COUNT(DISTINCT contributor_address) as cnt FROM events WHERE contributor_address IS NOT NULL",
  ).get() as any;

  const rewardsRow = d.prepare(
    "SELECT COALESCE(SUM(reward_amount), 0) as total FROM events WHERE type = 'BountyCompleted'",
  ).get() as any;

  const lastRow = d.prepare('SELECT MAX(indexed_at) as last_at FROM events').get() as any;

  const stats: EventStats = {
    totalEvents,
    eventsByType: byType as any,
    totalBountiesCreated,
    totalBountiesCompleted,
    totalContributorsRegistered: contributorsRow.cnt,
    totalRewardsPaid: rewardsRow.total,
    lastEventAt: lastRow.last_at,
    computedAt: new Date().toISOString(),
  };

  // Cache stats in the stats table
  const upsert = d.prepare(
    `INSERT INTO stats (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  upsert.run('latest', JSON.stringify(stats));

  return stats;
}

export function getCachedStats(): EventStats | null {
  const row = getDb().prepare("SELECT value FROM stats WHERE key = 'latest'").get() as any;
  return row ? JSON.parse(row.value) : null;
}
