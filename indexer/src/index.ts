/**
 * SolFoundry Real-time Event Indexer
 *
 * Subscribes to on-chain program logs via Solana WebSocket,
 * parses BountyCreated / BountyCompleted / ContributorRegistered events,
 * stores them in SQLite, and exposes a REST API.
 *
 * Usage:
 *   SOLANA_RPC_WS=wss://api.mainnet-beta.solana.com \
 *   SOLFOUNDRY_PROGRAM_ID=SFndRyXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX \
 *   node dist/index.js
 */

import { Connection, PublicKey, type Logs } from '@solana/web3.js';
import { Database, initDb } from './db.js';
import { parseLog } from './handlers.js';
import { createApiServer } from './api.js';

// ── Config ────────────────────────────────────────────────────────────────────

const SOLANA_RPC_HTTP = process.env.SOLANA_RPC_HTTP ?? 'https://api.mainnet-beta.solana.com';
const SOLANA_RPC_WS = process.env.SOLANA_RPC_WS ?? 'wss://api.mainnet-beta.solana.com';
const PROGRAM_ID_STR = process.env.SOLFOUNDRY_PROGRAM_ID;
const DB_PATH = process.env.DB_PATH ?? './solfoundry-events.db';
const API_PORT = Number(process.env.API_PORT ?? 3001);

// How many past slots to back-fill on startup (set to 0 to skip)
const BACKFILL_SLOTS = Number(process.env.BACKFILL_SLOTS ?? 0);

// ── Logging helpers ───────────────────────────────────────────────────────────

function log(level: 'INFO' | 'WARN' | 'ERROR', msg: string, data?: unknown): void {
  const ts = new Date().toISOString();
  const line = data ? `${msg} ${JSON.stringify(data)}` : msg;
  console.log(`[${ts}] [${level}] ${line}`);
}

// ── Metrics (simple in-memory counters) ──────────────────────────────────────

export const metrics = {
  logsReceived: 0,
  eventsIndexed: 0,
  errors: 0,
  reconnects: 0,
  lastEventAt: null as number | null,
};

// ── Back-fill ─────────────────────────────────────────────────────────────────

/**
 * Replay past transactions for the program up to `slotLimit` slots back.
 * Uses getSignaturesForAddress in descending order then fetches each tx.
 */
async function backfill(
  conn: Connection,
  programId: PublicKey,
  db: Database,
  slotLimit: number,
): Promise<void> {
  if (slotLimit <= 0) return;
  log('INFO', `Starting back-fill for last ${slotLimit} slots…`);

  const currentSlot = await conn.getSlot();
  const minSlot = currentSlot - slotLimit;
  let before: string | undefined;
  let fetched = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const sigs = await conn.getSignaturesForAddress(programId, {
      limit: 1000,
      before,
    });

    if (sigs.length === 0) break;

    const inRange = sigs.filter((s) => (s.slot ?? 0) >= minSlot);
    if (inRange.length === 0) break;

    for (const sig of inRange) {
      try {
        const tx = await conn.getTransaction(sig.signature, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        });
        if (!tx?.meta?.logMessages) continue;

        const fakeLog: Logs = {
          err: tx.meta.err,
          logs: tx.meta.logMessages,
          signature: sig.signature,
        };

        await processLog(db, fakeLog, sig.slot ?? 0);
        fetched++;
      } catch (err) {
        log('WARN', `Back-fill tx fetch failed for ${sig.signature}`, err);
      }
    }

    before = sigs[sigs.length - 1].signature;
    if (sigs.length < 1000 || inRange.length < sigs.length) break;
  }

  log('INFO', `Back-fill complete — processed ${fetched} historical transactions`);
}

// ── Log processing ────────────────────────────────────────────────────────────

/**
 * Parse a log bundle received from the WebSocket subscription
 * and persist any recognized events to the database.
 */
async function processLog(db: Database, logEntry: Logs, slot: number): Promise<void> {
  metrics.logsReceived++;

  if (logEntry.err !== null) {
    // Skip failed transactions — they don't emit meaningful state changes
    return;
  }

  for (const line of logEntry.logs) {
    const event = parseLog(line, logEntry.signature, slot);
    if (!event) continue;

    try {
      db.insertEvent(event);
      metrics.eventsIndexed++;
      metrics.lastEventAt = Date.now();
      log('INFO', `Indexed ${event.type}`, {
        sig: logEntry.signature.slice(0, 16) + '…',
        slot,
      });
    } catch (err) {
      metrics.errors++;
      log('ERROR', `Failed to insert event ${event.type}`, err);
    }
  }
}

// ── WebSocket subscription ────────────────────────────────────────────────────

/**
 * Subscribe to on-chain logs for the SolFoundry program.
 * Returns an unsubscribe function.
 */
function subscribe(
  conn: Connection,
  programId: PublicKey,
  db: Database,
): () => void {
  log('INFO', `Subscribing to logs for program ${programId.toBase58()}`);

  const subscriptionId = conn.onLogs(
    programId,
    async (logs, ctx) => {
      await processLog(db, logs, ctx.slot);
    },
    'confirmed',
  );

  log('INFO', `WebSocket subscription ID: ${subscriptionId}`);

  return () => {
    conn.removeOnLogsListener(subscriptionId).catch((e) => {
      log('WARN', 'Failed to remove log listener', e);
    });
  };
}

// ── Health check (periodic) ───────────────────────────────────────────────────

function startHealthChecker(conn: Connection, intervalMs = 30_000): NodeJS.Timeout {
  return setInterval(async () => {
    try {
      const slot = await conn.getSlot();
      log('INFO', 'Health check OK', {
        slot,
        eventsIndexed: metrics.eventsIndexed,
        logsReceived: metrics.logsReceived,
        errors: metrics.errors,
      });
    } catch (err) {
      log('WARN', 'Health check failed — RPC may be unreachable', err);
    }
  }, intervalMs);
}

// ── Graceful shutdown ─────────────────────────────────────────────────────────

function setupGracefulShutdown(
  unsubscribe: () => void,
  db: Database,
  healthTimer: NodeJS.Timeout,
  apiServer: { close: (cb: () => void) => void },
): void {
  const shutdown = (signal: string) => {
    log('INFO', `Received ${signal} — shutting down gracefully…`);
    clearInterval(healthTimer);
    unsubscribe();
    db.close();
    apiServer.close(() => {
      log('INFO', 'HTTP server closed. Bye!');
      process.exit(0);
    });
    // Force exit after 5 seconds
    setTimeout(() => {
      log('WARN', 'Forced shutdown after timeout');
      process.exit(1);
    }, 5000);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!PROGRAM_ID_STR) {
    console.error('SOLFOUNDRY_PROGRAM_ID environment variable is required');
    process.exit(1);
  }

  let programId: PublicKey;
  try {
    programId = new PublicKey(PROGRAM_ID_STR);
  } catch {
    console.error(`Invalid SOLFOUNDRY_PROGRAM_ID: ${PROGRAM_ID_STR}`);
    process.exit(1);
  }

  log('INFO', 'SolFoundry Event Indexer starting…', {
    programId: PROGRAM_ID_STR,
    rpcHttp: SOLANA_RPC_HTTP,
    rpcWs: SOLANA_RPC_WS,
    dbPath: DB_PATH,
    apiPort: API_PORT,
  });

  // Initialise database
  const db = initDb(DB_PATH);
  log('INFO', `Database initialised at ${DB_PATH}`);

  // Create Solana connection (HTTP for queries, WS for subscription)
  const conn = new Connection(SOLANA_RPC_HTTP, {
    wsEndpoint: SOLANA_RPC_WS,
    commitment: 'confirmed',
  });

  // Back-fill historical events
  await backfill(conn, programId, db, BACKFILL_SLOTS);

  // Start WebSocket subscription
  const unsubscribe = subscribe(conn, programId, db);

  // Start REST API
  const { server } = createApiServer(db, metrics);
  await new Promise<void>((resolve) =>
    server.listen(API_PORT, () => {
      log('INFO', `REST API listening on http://0.0.0.0:${API_PORT}`);
      resolve();
    }),
  );

  // Periodic health check
  const healthTimer = startHealthChecker(conn);

  // Graceful shutdown handlers
  setupGracefulShutdown(unsubscribe, db, healthTimer, server);

  log('INFO', 'Indexer is running — waiting for on-chain events…');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
