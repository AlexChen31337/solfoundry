# SolFoundry Real-time Event Indexer

Subscribes to SolFoundry on-chain program logs via Solana WebSocket, indexes `BountyCreated`, `BountyCompleted`, and `ContributorRegistered` events into SQLite, and serves them via a REST API.

## Architecture

```
Solana RPC WebSocket
        │
        ▼
  Log Subscription  ──►  parseLog (handlers.ts)
        │
        ▼
  SQLite Database  (db.ts)
        │
        ▼
  Express REST API  (api.ts)
```

## Setup

```bash
cd indexer
npm install
npm run build
```

## Configuration (environment variables)

| Variable | Default | Description |
|---|---|---|
| `SOLFOUNDRY_PROGRAM_ID` | **required** | On-chain program public key |
| `SOLANA_RPC_HTTP` | `https://api.mainnet-beta.solana.com` | HTTP RPC endpoint |
| `SOLANA_RPC_WS` | `wss://api.mainnet-beta.solana.com` | WebSocket RPC endpoint |
| `DB_PATH` | `./solfoundry-events.db` | SQLite database file path |
| `API_PORT` | `3001` | REST API port |
| `BACKFILL_SLOTS` | `0` | How many past slots to back-fill on startup |

## Running

```bash
# Development (with hot reload)
SOLFOUNDRY_PROGRAM_ID=SFndRy... npm run dev

# Production
SOLFOUNDRY_PROGRAM_ID=SFndRy... \
SOLANA_RPC_HTTP=https://your-rpc.io \
SOLANA_RPC_WS=wss://your-rpc.io \
BACKFILL_SLOTS=1000 \
npm start
```

## REST API

### `GET /events`

Returns paginated list of indexed events.

**Query parameters:**
| Param | Description |
|---|---|
| `type` | Filter by event type: `BountyCreated`, `BountyCompleted`, `ContributorRegistered` |
| `limit` | Items per page (default: 50, max: 500) |
| `offset` | Pagination offset (default: 0) |
| `since` | Unix timestamp — only events after this time |

**Response:**
```json
{
  "events": [
    {
      "id": 1,
      "type": "BountyCreated",
      "txSignature": "3xKQb…",
      "slot": 315000000,
      "timestamp": 1711104000,
      "data": {
        "bountyId": "abc123",
        "issueNumber": 603,
        "reward": "400000",
        "tier": "T2"
      }
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

### `GET /events/:type`

Returns events filtered by type.

```
GET /events/BountyCreated
GET /events/BountyCompleted
GET /events/ContributorRegistered
```

### `GET /stats`

Returns aggregate statistics.

```json
{
  "totalEvents": 1523,
  "byType": {
    "BountyCreated": 420,
    "BountyCompleted": 890,
    "ContributorRegistered": 213
  },
  "totalRewardsPaid": "890000000",
  "lastEventAt": 1711190400,
  "indexerUptime": 86400,
  "logsReceived": 15230,
  "errors": 2,
  "reconnects": 0
}
```

### `GET /health`

Returns `200 OK` with indexer status. Used by load balancers and monitoring.

```json
{
  "status": "ok",
  "slot": 315123456,
  "eventsIndexed": 1523,
  "uptime": 86400
}
```

## Database Schema

```sql
CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT    NOT NULL,
  tx_sig     TEXT    NOT NULL UNIQUE,
  slot       INTEGER NOT NULL,
  timestamp  INTEGER NOT NULL,
  data       TEXT    NOT NULL   -- JSON blob
);

CREATE INDEX idx_events_type ON events(type);
CREATE INDEX idx_events_slot ON events(slot);
CREATE INDEX idx_events_timestamp ON events(timestamp);
```

## Supported Events

### `BountyCreated`
Emitted when a new bounty is initialized on-chain.

```typescript
{
  type: 'BountyCreated',
  bountyId: string,
  issueNumber: number,
  reward: bigint,        // in lamports / token smallest unit
  rewardToken: string,   // mint address
  tier: string,
  creatorAddress: string,
  slot: number,
  txSignature: string,
  timestamp: number,
}
```

### `BountyCompleted`
Emitted when a bounty payout is executed.

```typescript
{
  type: 'BountyCompleted',
  bountyId: string,
  contributorAddress: string,
  prUrl: string,
  rewardPaid: bigint,
  slot: number,
  txSignature: string,
  timestamp: number,
}
```

### `ContributorRegistered`
Emitted when a contributor registers their wallet.

```typescript
{
  type: 'ContributorRegistered',
  contributorAddress: string,
  githubHandle: string,
  tier: string,
  slot: number,
  txSignature: string,
  timestamp: number,
}
```

## Development

```bash
# Run tests
npm test

# Run with coverage
npm run test:coverage

# Lint
npm run lint
```

## Docker

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY dist ./dist
ENV NODE_ENV=production
CMD ["node", "dist/index.js"]
```

```bash
docker build -t solfoundry-indexer .
docker run -e SOLFOUNDRY_PROGRAM_ID=SFndRy... -p 3001:3001 solfoundry-indexer
```
