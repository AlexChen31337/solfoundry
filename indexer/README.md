# SolFoundry Event Indexer

Real-time Solana event indexer and analytics API for the SolFoundry bounty registry program. Subscribes to on-chain program logs via WebSocket, parses Anchor events, stores them in SQLite, and exposes a REST API for querying events and aggregated statistics.

## Architecture

```
Solana RPC (WebSocket)
        │
        ▼
   ┌──────────┐     ┌────────────┐     ┌────────────┐
   │  index.ts │────▶│ handlers.ts│────▶│   db.ts    │
   │  (main)   │     │ (dispatch) │     │  (SQLite)  │
   └──────────┘     └────────────┘     └────────────┘
        │                                     │
        ▼                                     ▼
   ┌──────────┐                         ┌────────────┐
   │  api.ts  │◀────────────────────────│   stats    │
   │ (Express)│                         │  (cached)  │
   └──────────┘                         └────────────┘
```

## Features

- **WebSocket subscription** — listens to bounty registry program logs in real time
- **Event parsing** — decodes Anchor event discriminators and log patterns
- **Handler dispatch** — typed handlers for BountyCreated, BountyCompleted, BountyUpdated, ContributorRegistered, ContributorSlashed, RegistryInitialized
- **SQLite storage** — WAL-mode database with indexed columns and migrations
- **REST API** — paginated event queries, type filtering, contributor history, cached stats
- **Graceful shutdown** — cleans up WebSocket listener on SIGINT/SIGTERM
- **Block time enrichment** — fetches block times for accurate timestamps

## Quick Start

```bash
# Install
pnpm install

# Configure
cp .env.example .env
# Edit .env with your Solana RPC endpoints and program ID

# Development (hot reload)
pnpm dev

# Production
pnpm build
pnpm start
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `SOLANA_WS_URL` | `wss://api.mainnet-beta.solana.com` | Solana WebSocket RPC |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Solana HTTP RPC |
| `PROGRAM_ID` | (registry address) | Bounty registry program ID |
| `DB_PATH` | `./data/events.db` | SQLite database file |
| `API_PORT` | `4000` | Express API port |
| `STATS_INTERVAL` | `60000` | Stats recomputation interval (ms) |
| `LOG_LEVEL` | `info` | Pino log level |

## API Endpoints

### `GET /events`

Paginated list of all indexed events, newest first.

Query params: `page` (default 1), `pageSize` (default 50, max 200)

```json
{
  "data": [{ "id": 1, "type": "BountyCreated", "signature": "...", ... }],
  "total": 142,
  "page": 1,
  "pageSize": 50,
  "totalPages": 3
}
```

### `GET /events/:type`

Filter events by type. Valid types: `BountyCreated`, `BountyCompleted`, `BountyUpdated`, `BountyClosed`, `ContributorRegistered`, `ContributorSlashed`, `PayoutSent`, `RegistryInitialized`

### `GET /stats`

Aggregated platform statistics (cached for 60s):

```json
{
  "totalEvents": 142,
  "eventsByType": { "BountyCreated": 45, "BountyCompleted": 23, ... },
  "totalBountiesCreated": 45,
  "totalBountiesCompleted": 23,
  "totalContributorsRegistered": 18,
  "totalRewardsPaid": 15000000,
  "lastEventAt": "2024-03-22T12:00:00Z",
  "computedAt": "2024-03-22T12:01:00Z"
}
```

### `GET /contributors/:address/events`

All events for a specific Solana wallet address with summary stats:

```json
{
  "address": "ABC...xyz",
  "totalEvents": 5,
  "bountiesCompleted": 3,
  "totalEarned": 3000000,
  "slashCount": 0,
  "lastActive": "2024-03-22T12:00:00Z",
  "events": [...]
}
```

### `GET /health`

Health check endpoint.

## Database Schema

### `events` table

| Column | Type | Description |
|---|---|---|
| `id` | INTEGER PK | Auto-incremented |
| `type` | TEXT | Event type enum |
| `signature` | TEXT UNIQUE | Transaction signature |
| `slot` | INTEGER | Solana slot |
| `timestamp` | INTEGER | Unix timestamp |
| `program_id` | TEXT | Program that emitted the event |
| `actor` | TEXT | Primary actor address |
| `bounty_id` | INTEGER | Bounty ID (nullable) |
| `contributor_address` | TEXT | Contributor wallet (nullable) |
| `description` | TEXT | Human-readable description |
| `raw_data` | TEXT | Full JSON event data |

Indexes on: `type`, `timestamp`, `contributor_address`, `bounty_id`, `slot`

### `stats` table

Key-value cache for computed statistics.

## Project Structure

```
indexer/
├── src/
│   ├── index.ts      # Main loop, WebSocket subscription, config
│   ├── handlers.ts   # Event handlers (dispatch by event name)
│   ├── db.ts         # SQLite schema, queries, stats computation
│   ├── api.ts        # Express REST API with Zod validation
│   └── types.ts      # TypeScript interfaces and enums
├── package.json
└── README.md
```

## Adding New Event Handlers

1. Add the event type to `EventType` enum in `types.ts`
2. Register a handler in `handlers.ts` using `register(eventName, handler)`
3. The handler receives a `SolanaEvent` and returns a normalized `IndexedEvent`
4. The main loop automatically dispatches to your handler

## Deployment

```bash
# Docker
docker build -t solfoundry-indexer .
docker run -d \
  -e SOLANA_WS_URL=wss://your-rpc.example.com \
  -e PROGRAM_ID=BounTyReg1stryXXXXXXXXXXXXXXXXXXXXXXXXXXXXX \
  -v ./data:/app/data \
  -p 4000:4000 \
  solfoundry-indexer
```
