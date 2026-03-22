/**
 * @solfoundry/sdk — TypeScript SDK for the SolFoundry Bounty Platform
 *
 * Provides a high-level client for interacting with:
 *  - On-chain bounty registry (Anchor program)
 *  - Bounty CRUD operations
 *  - Contributor management
 *  - Treasury queries
 *  - Event subscription
 */

export { SolFoundryClient, type SolFoundryClientConfig } from './client';
export { BountyClient } from './bounty';
export { ContributorClient } from './contributor';
export { RegistryClient } from './registry';
export {
  type Bounty,
  type BountyFilter,
  type Contributor,
  type ContributorFilter,
  type Registry,
  type TreasuryInfo,
  type TransactionResult,
  type PaginatedResult,
  BountyStatus,
  BountyTier,
} from './types';
export { SolFoundryError, ErrorCode } from './errors';
