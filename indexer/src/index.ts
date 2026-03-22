#!/usr/bin/env node
/**
 * SolFoundry Real-time Event Indexer
 *
 * Subscribes to Solana program logs via WebSocket (Helius or direct RPC),
 * parses SolFoundry-emitted events, and persists them to SQLite/Postgres.
 *
 * Also starts an HTTP REST API on port 3001 for querying indexed data.
 *
 * Usage:
 *   SOLANA_RPC_WS_URL=wss://... DATABASE_URL=... node dist/index.js
 */

import { setTimeout as sleep } from 'timers/promises';
import { SQLiteDatabase } from './db.js';
import { EventHandlers, type SolFoundryEvent } from './handlers.js';
import { IndexerApiServer } from './api.js';

// ── Configuration ─────────────────────────────────────────────────────────────

const PROGRAM_ID      = process.env.SOLFOUNDRY_PROGRAM_ID ?? 'SoLFndRy1111111111111111111111111111111111';
const RPC_WS_URL      = process.env.SOLANA_RPC_WS_URL ?? 'wss://api.mainnet-beta.solana.com';
const API_PORT        = Number(process.env.INDEXER_API_PORT ?? 3001);
const RECONNECT_DELAY = Number(process.env.RECONNECT_DELAY_MS ?? 5_000);
const DB_PATH         = process.env.SQLITE_DB_PATH;   // undefined → default

// ── Log parser ────────────────────────────────────────────────────────────────

/**
 * Parse a Solana program log line that looks like:
 *   Program log: EVENT:BountyCreated:{"bountyId":"...","reward":"..."}
 *
 * Returns the parsed event or null if the log line doesn't match.
 */
function parseLogLine(line: string): SolFoundryEvent | null {
  const PREFIX = 'Program log: EVENT:';
  if (!line.startsWith(PREFIX)) return null;
  const rest  = line.slice(PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon === -1) return null;
  const eventType = rest.slice(0, colon);
  const json      = rest.slice(colon + 1);
  try {
    const payload = JSON.parse(json) as Record<string, unknown>;
    // Coerce BigInt fields back from strings
    if (payload['reward'])      payload['reward']      = BigInt(payload['reward'] as string);
    if (payload['rewardPaid'])  payload['rewardPaid']  = BigInt(payload['rewardPaid'] as string);
    if (payload['slashAmount']) payload['slashAmount'] = BigInt(payload['slashAmount'] as string);
    return { type: eventType, ...payload } as SolFoundryEvent;
  } catch (err) {
    console.warn('[parser] Failed to parse event JSON:', rest, err);
    return null;
  }
}

// ── WebSocket indexer loop ─────────────────────────────────────────────────────

class SolanaIndexer {
  private ws: WebSocket | null = null;
  private running = false;

  constructor(
    private readonly programId: string,
    private readonly wsUrl: string,
    private readonly handlers: EventHandlers,
    private readonly db: SQLiteDatabase,
  ) {}

  async start(): Promise<void> {
    this.running = true;
    while (this.running) {
      try {
        await this.connect();
      } catch (err) {
        console.error('[indexer] Connection error:', (err as Error).message);
        console.log(`[indexer] Reconnecting in ${RECONNECT_DELAY}ms…`);
        await sleep(RECONNECT_DELAY);
      }
    }
  }

  stop(): void {
    this.running = false;
    this.ws?.close();
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      console.log(`[indexer] Connecting to ${this.wsUrl}…`);

      // Node 18+ has native WebSocket (or use 'ws' package)
      const WS = globalThis.WebSocket ?? require('ws');
      const ws = new WS(this.wsUrl) as WebSocket;
      this.ws = ws;

      ws.onopen = () => {
        console.log('[indexer] Connected ✅');
        // Subscribe to all logs from the SolFoundry program
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          id:      1,
          method:  'logsSubscribe',
          params:  [
            { mentions: [this.programId] },
            { commitment: 'confirmed' },
          ],
        }));
      };

      ws.onmessage = (event: MessageEvent) => {
        void this.onMessage(event.data as string);
      };

      ws.onerror = (event: Event) => {
        reject(new Error(`WebSocket error: ${String(event)}`));
      };

      ws.onclose = () => {
        console.log('[indexer] WebSocket closed');
        resolve();
      };
    });
  }

  private async onMessage(raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    // Subscription confirmation
    if ('id' in msg && msg['id'] === 1) {
      console.log(`[indexer] Subscribed to logs for program ${this.programId}`);
      return;
    }

    // Log notification
    const params = msg['params'] as Record<string, unknown> | undefined;
    if (!params) return;

    const result = params['result'] as Record<string, unknown> | undefined;
    if (!result) return;

    const value = result['value'] as Record<string, unknown> | undefined;
    if (!value) return;

    const logs     = (value['logs'] as string[] | undefined) ?? [];
    const slot     = result['context'] !== undefined
      ? ((result['context'] as Record<string, unknown>)['slot'] as number | undefined)
      : undefined;
    const txSig    = value['signature'] as string | undefined;

    if (!txSig) return;

    // Parse each log line for SolFoundry events
    for (const line of logs) {
      const event = parseLogLine(line);
      if (!event) continue;

      // Attach transaction context
      if (slot !== undefined) (event as Record<string, unknown>)['slot'] = slot;
      (event as Record<string, unknown>)['txSignature'] = txSig;

      try {
        await this.handlers.handle(event);
      } catch (err) {
        console.error('[indexer] Handler error for event', event.type, ':', err);
      }
    }

    // Persist the last processed slot
    if (slot !== undefined) {
      await this.db.setState('last_processed_slot', String(slot));
    }
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('SolFoundry Event Indexer starting…');
  console.log(`  Program ID: ${PROGRAM_ID}`);
  console.log(`  RPC WS:     ${RPC_WS_URL}`);
  console.log(`  API Port:   ${API_PORT}`);

  // 1. Initialize database
  const db = new SQLiteDatabase(DB_PATH);
  await db.initialize();
  console.log('[db] Initialized ✅');

  // 2. Resume from last processed slot
  const lastSlot = await db.getState('last_processed_slot');
  if (lastSlot) {
    console.log(`[indexer] Resuming from slot ${lastSlot}`);
  }

  // 3. Start REST API
  const handlers = new EventHandlers(db);
  const api = new IndexerApiServer(db);
  api.listen(API_PORT);

  // 4. Start event indexer loop
  const indexer = new SolanaIndexer(PROGRAM_ID, RPC_WS_URL, handlers, db);

  // Graceful shutdown
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      console.log(`\n[main] ${signal} received, shutting down…`);
      indexer.stop();
      api.close();
      await db.close();
      process.exit(0);
    });
  }

  await indexer.start();
}

main().catch((err: Error) => {
  console.error('[main] Fatal error:', err);
  process.exit(1);
});
