/**
 * Core types for the SolFoundry Event Indexer.
 *
 * These types cover:
 *  - Raw Solana events (as received from the WebSocket subscription)
 *  - Indexed events (after parsing, with normalized fields)
 *  - Aggregated statistics
 *  - API response shapes
 */

// ─── Event type enum ──────────────────────────────────────────────────────────

export enum EventType {
  BountyCreated = 'BountyCreated',
  BountyCompleted = 'BountyCompleted',
  BountyUpdated = 'BountyUpdated',
  BountyClosed = 'BountyClosed',
  ContributorRegistered = 'ContributorRegistered',
  ContributorSlashed = 'ContributorSlashed',
  PayoutSent = 'PayoutSent',
  RegistryInitialized = 'RegistryInitialized',
}

// ─── Raw Solana event ─────────────────────────────────────────────────────────

/** Raw event as decoded from on-chain account data / transaction logs. */
export interface SolanaEvent {
  /** Transaction signature */
  signature: string;
  /** Slot number where the event was emitted */
  slot: number;
  /** Block timestamp (Unix seconds) — may be null for very recent slots */
  blockTime: number | null;
  /** Program ID that emitted the event */
  programId: string;
  /** Discriminator or event name parsed from anchor logs */
  eventName: string;
  /** Raw decoded event data (anchor IDL deserialized) */
  data: Record<string, unknown>;
}

// ─── Indexed (normalized) event ───────────────────────────────────────────────

/** Event after normalization and storage — the canonical shape returned by the API. */
export interface IndexedEvent {
  /** Auto-incremented database ID */
  id: number;
  /** Classified event type */
  type: EventType;
  /** Transaction signature */
  signature: string;
  /** Solana slot */
  slot: number;
  /** Unix timestamp (seconds) */
  timestamp: number;
  /** Program ID */
  programId: string;
  /** Primary actor address (e.g. authority, contributor wallet) */
  actor: string | null;
  /** Bounty ID (if event is bounty-related) */
  bountyId: number | null;
  /** GitHub issue number (if available) */
  issueNumber: number | null;
  /** Reward amount in base units (if applicable) */
  rewardAmount: number | null;
  /** Bounty tier (1/2/3, if applicable) */
  tier: number | null;
  /** Contributor wallet address (if contributor-related) */
  contributorAddress: string | null;
  /** Contributor GitHub handle (if available) */
  contributorGithub: string | null;
  /** Reputation score after the event (if applicable) */
  reputationAfter: number | null;
  /** Human-readable description */
  description: string;
  /** Full raw event data preserved as JSON */
  rawData: Record<string, unknown>;
  /** ISO 8601 timestamp of when the event was indexed */
  indexedAt: string;
}

// ─── Statistics ───────────────────────────────────────────────────────────────

/** Aggregated platform statistics computed from indexed events. */
export interface EventStats {
  /** Total number of indexed events */
  totalEvents: number;
  /** Breakdown of event counts by type */
  eventsByType: Record<EventType, number>;
  /** Total bounties created */
  totalBountiesCreated: number;
  /** Total bounties completed */
  totalBountiesCompleted: number;
  /** Total unique contributors who registered */
  totalContributorsRegistered: number;
  /** Sum of all reward amounts paid out */
  totalRewardsPaid: number;
  /** Timestamp of the most recently indexed event */
  lastEventAt: string | null;
  /** Timestamp of when stats were last computed */
  computedAt: string;
}

// ─── Contributor summary ──────────────────────────────────────────────────────

/** Per-contributor event summary for the /contributors/:address/events endpoint. */
export interface ContributorEventSummary {
  address: string;
  totalEvents: number;
  bountiesCompleted: number;
  totalEarned: number;
  slashCount: number;
  lastActive: string | null;
  events: IndexedEvent[];
}

// ─── API response wrappers ────────────────────────────────────────────────────

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ApiError {
  error: string;
  message: string;
  statusCode: number;
}

// ─── Config ───────────────────────────────────────────────────────────────────

export interface IndexerConfig {
  /** Solana RPC WebSocket URL */
  wsUrl: string;
  /** Solana RPC HTTP URL (for fetching block times) */
  rpcUrl: string;
  /** Bounty registry program ID to subscribe to */
  programId: string;
  /** SQLite database file path */
  dbPath: string;
  /** Express API port */
  apiPort: number;
  /** How often to recompute stats (milliseconds) */
  statsInterval: number;
  /** Log level */
  logLevel: string;
}
