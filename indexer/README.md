# SolFoundry — Real-time Event Indexer & Analytics API

> Subscribes to SolFoundry's on-chain Solana program events in real time, parses and persists them to SQLite/PostgreSQL, and exposes a REST API for querying indexed data.

## Architecture

```
Solana Program → WebSocket (logsSubscribe) → Indexer
                                                ↓
                                          Event Parser
                                                ↓
                                     Event Handlers (5 event types)
                                                ↓
                                       SQLite / PostgreSQL
                                                ↓
                                         REST API (:3001)
```

## Features

- 🔌 **WebSocket subscription** via `logsSubscribe` RPC (Helius / direct mainnet)
- 🔁 **Auto-reconnect** with configurable backoff on disconnect
- 💾 **Persistent storage** — SQLite for dev, PostgreSQL for production
- 🔄 **Resume from last slot** — survives restarts without replaying events
- 🌐 **REST API** — query bounties, contributors, events, stats
- 📊 **5 event types**: `BountyCreated`, `BountyCompleted`, `BountyCancelled`, `ContributorRegistered`, `ContributorSlashed`

## Getting Started

```bash
cd indexer
npm install
npm run build
npm start
```

### Development (with TypeScript watch)

```bash
npm run dev
```

## Configuration

| Environment Variable       | Default                                     | Description                         |
|----------------------------|---------------------------------------------|-------------------------------------|
| `SOLFOUNDRY_PROGRAM_ID`    | `SoLFndRy1111...`                           | On-chain program address            |
| `SOLANA_RPC_WS_URL`        | `wss://api.mainnet-beta.solana.com`         | Solana WebSocket RPC endpoint       |
| `INDEXER_API_PORT`         | `3001`                                      | REST API port                       |
| `DATABASE_URL`             | —                                           | PostgreSQL URL (if not set → SQLite)|
| `SQLITE_DB_PATH`           | `./data/indexer.db`                         | SQLite database path                |
| `RECONNECT_DELAY_MS`       | `5000`                                      | WebSocket reconnect delay           |

## REST API

Base URL: `http://localhost:3001`

| Method | Endpoint                       | Description                                |
|--------|--------------------------------|--------------------------------------------|
| GET    | `/health`                      | Health check + last processed slot         |
| GET    | `/v1/bounties`                 | List bounties (`?status=open&page=1`)      |
| GET    | `/v1/bounties/:id`             | Get a single bounty by ID                  |
| GET    | `/v1/contributors`             | List contributors (`?page=1&page_size=20`) |
| GET    | `/v1/contributors/:address`    | Get contributor by wallet address          |
| GET    | `/v1/events`                   | List events (`?event_type=BountyCreated&from_slot=12345`) |
| GET    | `/v1/stats`                    | Platform stats summary                     |

### Example

```bash
# Health check
curl http://localhost:3001/health

# List open bounties
curl "http://localhost:3001/v1/bounties?status=open"

# List BountyCreated events since slot 200000000
curl "http://localhost:3001/v1/events?event_type=BountyCreated&from_slot=200000000"

# Platform stats
curl http://localhost:3001/v1/stats
```

## Project Structure

```
indexer/
├── src/
│   ├── index.ts     — Main entry: WS subscription loop + graceful shutdown
│   ├── handlers.ts  — Event handlers for 5 event types, DB persistence
│   ├── db.ts        — Database interface + SQLite implementation
│   └── api.ts       — HTTP REST API server (no framework, native http)
└── README.md
```

## Event Format

Events are emitted by the on-chain program as program logs:

```
Program log: EVENT:BountyCreated:{"bountyId":"...","issueNumber":123,"reward":"100000","rewardToken":"FNDRY","tier":"T2","creatorAddress":"..."}
```

## Helius Integration

For production, use Helius for reliable WebSocket delivery:

```bash
SOLANA_RPC_WS_URL=wss://mainnet.helius-rpc.com/?api-key=YOUR_KEY npm start
```
