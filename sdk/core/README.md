# @solfoundry/sdk

TypeScript SDK for the SolFoundry bounty platform. Interact with the on-chain bounty registry, manage contributors, and query treasury state.

## Installation

```bash
npm install @solfoundry/sdk @solana/web3.js
# or
pnpm add @solfoundry/sdk @solana/web3.js
```

## Quick Start

```typescript
import { SolFoundryClient, BountyStatus, BountyTier } from '@solfoundry/sdk';
import { Keypair } from '@solana/web3.js';

// Read-only client (no signing)
const client = new SolFoundryClient({
  rpcUrl: 'https://api.mainnet-beta.solana.com',
});
await client.connect();

// Query registry state
const registry = await client.registry.get();
console.log(`Total bounties: ${registry.totalBounties}`);
console.log(`Completed: ${registry.totalCompleted}`);

// List open bounties
const openBounties = await client.bounties.list(
  { status: BountyStatus.Open },
  1,  // page
  20, // pageSize
);

// Get a specific bounty
const bounty = await client.bounties.get(42);
console.log(`${bounty.title} — ${bounty.rewardAmount} $FNDRY`);
```

## Read + Write Client

```typescript
import { SolFoundryClient, BountyTier } from '@solfoundry/sdk';
import { Keypair } from '@solana/web3.js';

// Load your authority keypair
const keypair = Keypair.fromSecretKey(/* ... */);

const client = new SolFoundryClient({
  rpcUrl: 'https://api.mainnet-beta.solana.com',
  keypair,
});
await client.connect();

// Create a bounty
const result = await client.bounties.create({
  title: 'Implement webhook system',
  issueNumber: 42,
  rewardAmount: 1_000_000n, // 1M $FNDRY
  tier: BountyTier.Tier3,
  metadataUri: 'ipfs://Qm...',
});
console.log(`Created! TX: ${result.signature}`);

// Register as a contributor
const regResult = await client.contributors.register('octocat');
console.log(`Registered! TX: ${regResult.signature}`);

// Check reputation
const reputation = await client.contributors.getReputation(keypair.publicKey);
console.log(`Reputation: ${reputation}/1000`);
```

## API Reference

### `SolFoundryClient`

Main entry point. Manages connection, sub-clients, and PDA derivation.

| Method | Description |
|---|---|
| `connect()` | Initialize Anchor provider, derive registry PDA |
| `disconnect()` | Clean up resources |
| `getConnection()` | Get Solana Connection instance |
| `deriveBountyPda(id)` | Derive PDA for a bounty by ID |
| `deriveContributorPda(addr)` | Derive PDA for a contributor by wallet |

### `client.bounties` (BountyClient)

| Method | Description |
|---|---|
| `get(id)` | Fetch a bounty by on-chain ID |
| `getRange(start, end)` | Batch-fetch bounties by ID range |
| `list(filter?, page, pageSize)` | Paginated bounty list with filters |
| `create(params)` | Register a new bounty (authority) |
| `complete(params)` | Mark bounty completed (authority) |

### `client.contributors` (ContributorClient)

| Method | Description |
|---|---|
| `get(address)` | Fetch contributor record |
| `exists(address)` | Check if registered |
| `getMany(addresses)` | Batch-fetch multiple contributors |
| `getReputation(address)` | Get reputation score |
| `getEarnings(address)` | Get total $FNDRY earned |
| `register(githubHandle)` | Self-register as contributor |
| `slash(address, reason)` | Slash reputation (authority) |

### `client.registry` (RegistryClient)

| Method | Description |
|---|---|
| `get()` | Fetch registry state |
| `getTreasuryInfo()` | Treasury balance + reserves |
| `isInitialized()` | Check if registry exists |
| `getTotalBounties()` | Total bounty count |
| `getTotalCompleted()` | Total completed count |
| `getCompletionRate()` | Completion percentage |
| `initialize(params)` | One-time registry setup (authority) |

### Error Handling

```typescript
import { SolFoundryError, ErrorCode } from '@solfoundry/sdk';

try {
  await client.bounties.create({ ... });
} catch (err) {
  if (SolFoundryError.is(err)) {
    switch (err.code) {
      case ErrorCode.Unauthorized:
        console.error('Not the registry authority');
        break;
      case ErrorCode.InvalidTitle:
        console.error('Title must be 1–128 characters');
        break;
      default:
        console.error(`[${err.code}] ${err.message}`);
    }
    // Transaction details (when available)
    if (err.txSignature) console.log(`TX: ${err.txSignature}`);
    if (err.logs) console.log('Logs:', err.logs);
  }
}
```

## Types

All types are exported from the main entry point:

- `Bounty`, `BountyFilter`, `CreateBountyParams`, `CompleteBountyParams`
- `Contributor`, `ContributorFilter`
- `Registry`, `TreasuryInfo`
- `TransactionResult`, `PaginatedResult`
- `BountyStatus` (enum), `BountyTier` (enum)
- `SolFoundryError`, `ErrorCode` (enum)

## Architecture

```
@solfoundry/sdk
├── client.ts        — Main client: connection, provider, PDA derivation
├── bounty.ts        — Bounty CRUD operations
├── contributor.ts   — Contributor management
├── registry.ts      — Registry state and treasury queries
├── types.ts         — TypeScript interfaces and enums
├── errors.ts        — Structured error codes and SolFoundryError class
└── index.ts         — Public API exports
```

## Development

```bash
pnpm install
pnpm dev          # watch mode
pnpm build        # production build (CJS + ESM + DTS)
pnpm test         # jest
pnpm type-check   # tsc --noEmit
```

## License

MIT
