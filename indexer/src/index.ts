/**
 * SolFoundry Event Indexer — Main Entry Point
 *
 * Connects to a Solana WebSocket endpoint, subscribes to program account
 * changes for the bounty registry, parses anchor events from transaction
 * logs, and dispatches them to typed handlers for indexing.
 *
 * Also starts an Express REST API for querying indexed events and stats.
 */

import { Connection, PublicKey, type Logs } from '@solana/web3.js';
import dotenv from 'dotenv';
import pino from 'pino';
import { initDatabase } from './db';
import { dispatch, getRegisteredEventNames } from './handlers';
import { createApiServer } from './api';
import { computeStats } from './db';
import type { SolanaEvent, IndexerConfig } from './types';

dotenv.config();

// ─── Logger (exported for use by other modules) ──────────────────────────────

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

// ─── Configuration ────────────────────────────────────────────────────────────

function loadConfig(): IndexerConfig {
  const cfg: IndexerConfig = {
    wsUrl: process.env.SOLANA_WS_URL ?? 'wss://api.mainnet-beta.solana.com',
    rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com',
    programId: process.env.PROGRAM_ID ?? 'BounTyReg1stryXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    dbPath: process.env.DB_PATH ?? './data/events.db',
    apiPort: parseInt(process.env.API_PORT ?? '4000', 10),
    statsInterval: parseInt(process.env.STATS_INTERVAL ?? '60000', 10),
    logLevel: process.env.LOG_LEVEL ?? 'info',
  };

  logger.info(
    { programId: cfg.programId, wsUrl: cfg.wsUrl, apiPort: cfg.apiPort, dbPath: cfg.dbPath },
    'Configuration loaded',
  );
  return cfg;
}

// ─── Anchor event parsing ─────────────────────────────────────────────────────

/**
 * Parse anchor events from transaction log messages.
 *
 * Anchor logs events as:
 *   Program log: <base64-encoded event data>
 *   Program data: <base64-encoded event data>
 *
 * We look for the "Program data:" prefix and decode the event discriminator
 * (first 8 bytes = SHA256("event:<EventName>")[0..8]).
 */

// Pre-computed event discriminators (sha256 of "event:<Name>")[0..8] in hex
const EVENT_DISCRIMINATORS: Record<string, string> = {
  RegistryInitialized: '', // filled at startup if IDL is available
  BountyRegistered: '',
  BountyCompleted: '',
  BountyMetadataUpdated: '',
  ContributorRegistered: '',
  ContributorSlashed: '',
};

function parseLogsForEvents(
  logs: string[],
  signature: string,
  slot: number,
  programId: string,
): SolanaEvent[] {
  const events: SolanaEvent[] = [];

  for (const log of logs) {
    // Match known anchor log patterns
    for (const eventName of Object.keys(EVENT_DISCRIMINATORS)) {
      // Simple pattern: look for event name in log messages
      // In production, we'd decode the base64 data discriminator
      if (log.includes(eventName) || log.includes(`event:${eventName}`)) {
        events.push({
          signature,
          slot,
          blockTime: null, // will be filled by enrichment
          programId,
          eventName,
          data: tryParseEventData(log, eventName),
        });
      }
    }

    // Also try parsing "Program data:" logs with base64 payloads
    const dataMatch = log.match(/^Program data: (.+)$/);
    if (dataMatch) {
      try {
        const decoded = Buffer.from(dataMatch[1], 'base64');
        const discriminator = decoded.slice(0, 8).toString('hex');
        // Map discriminator to event name (reverse lookup)
        const matchedEvent = Object.entries(EVENT_DISCRIMINATORS).find(
          ([, disc]) => disc === discriminator && disc !== '',
        );
        if (matchedEvent) {
          events.push({
            signature,
            slot,
            blockTime: null,
            programId,
            eventName: matchedEvent[0],
            data: { raw: dataMatch[1] },
          });
        }
      } catch {
        // Not a valid base64 payload — skip
      }
    }
  }

  return events;
}

function tryParseEventData(log: string, eventName: string): Record<string, unknown> {
  // Try to extract JSON-like data from the log line
  const jsonMatch = log.match(/\{.+\}/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[0]);
    } catch {
      // Not valid JSON
    }
  }
  return { raw: log, eventName };
}

// ─── Block time enrichment ────────────────────────────────────────────────────

async function enrichBlockTime(
  connection: Connection,
  events: SolanaEvent[],
): Promise<void> {
  const slotsToFetch = [...new Set(events.filter((e) => !e.blockTime).map((e) => e.slot))];

  for (const slot of slotsToFetch) {
    try {
      const blockTime = await connection.getBlockTime(slot);
      for (const event of events) {
        if (event.slot === slot && !event.blockTime) {
          event.blockTime = blockTime;
        }
      }
    } catch (err) {
      logger.warn({ slot, err }, 'Failed to fetch block time');
    }
  }
}

// ─── WebSocket subscription ───────────────────────────────────────────────────

let subscriptionId: number | null = null;
let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
let processedCount = 0;
let indexedCount = 0;

async function subscribe(connection: Connection, config: IndexerConfig): Promise<void> {
  const programPubkey = new PublicKey(config.programId);

  logger.info({ programId: config.programId }, 'Subscribing to program logs');

  subscriptionId = connection.onLogs(
    programPubkey,
    async (logInfo: Logs) => {
      processedCount++;

      if (logInfo.err) {
        logger.debug({ sig: logInfo.signature.slice(0, 16) }, 'Transaction failed — skipping');
        return;
      }

      const events = parseLogsForEvents(
        logInfo.logs,
        logInfo.signature,
        0, // slot not available in onLogs — use 0 as placeholder
        config.programId,
      );

      if (events.length === 0) return;

      // Enrich block times
      await enrichBlockTime(connection, events);

      // Dispatch each event to its handler
      for (const event of events) {
        const indexed = dispatch(event);
        if (indexed) indexedCount++;
      }

      if (events.length > 0) {
        logger.info(
          { sig: logInfo.signature.slice(0, 16), parsed: events.length, total: indexedCount },
          'Processed transaction',
        );
      }
    },
    'confirmed',
  );

  logger.info({ subscriptionId }, 'WebSocket subscription active');
}

function scheduleReconnect(connection: Connection, config: IndexerConfig): void {
  if (reconnectTimeout) clearTimeout(reconnectTimeout);
  reconnectTimeout = setTimeout(async () => {
    logger.warn('Reconnecting WebSocket subscription');
    if (subscriptionId !== null) {
      try {
        await connection.removeOnLogsListener(subscriptionId);
      } catch {
        // Ignore removal errors on reconnect
      }
    }
    await subscribe(connection, config);
  }, 5_000);
}

// ─── Stats refresh loop ──────────────────────────────────────────────────────

function startStatsLoop(intervalMs: number): void {
  setInterval(() => {
    try {
      const stats = computeStats();
      logger.debug(
        { totalEvents: stats.totalEvents, bounties: stats.totalBountiesCreated },
        'Stats refreshed',
      );
    } catch (err) {
      logger.error({ err }, 'Failed to refresh stats');
    }
  }, intervalMs);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const config = loadConfig();

  logger.info('Starting SolFoundry Event Indexer');
  logger.info({ handlers: getRegisteredEventNames() }, 'Registered event handlers');

  // Initialize database
  initDatabase(config.dbPath);
  logger.info({ dbPath: config.dbPath }, 'Database initialized');

  // Compute initial stats
  const initialStats = computeStats();
  logger.info(
    { totalEvents: initialStats.totalEvents, lastEventAt: initialStats.lastEventAt },
    'Initial stats computed',
  );

  // Start Express API
  createApiServer(config.apiPort);

  // Connect to Solana
  const connection = new Connection(config.rpcUrl, {
    wsEndpoint: config.wsUrl,
    commitment: 'confirmed',
  });

  // Subscribe to program logs
  await subscribe(connection, config);

  // Start periodic stats refresh
  startStatsLoop(config.statsInterval);

  // Handle graceful shutdown
  const shutdown = async () => {
    logger.info('Shutting down indexer');
    if (subscriptionId !== null) {
      try {
        await connection.removeOnLogsListener(subscriptionId);
      } catch {
        // Best effort
      }
    }
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    logger.info({ processed: processedCount, indexed: indexedCount }, 'Final counts');
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  logger.info('Indexer running — press Ctrl+C to stop');
}

main().catch((err) => {
  logger.fatal({ err }, 'Indexer failed to start');
  process.exit(1);
});
