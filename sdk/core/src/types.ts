/**
 * Core types for the SolFoundry SDK.
 */

import { PublicKey } from '@solana/web3.js';

// ─── Enums ────────────────────────────────────────────────────────────────────

export enum BountyStatus {
  Open = 'open',
  InProgress = 'in_progress',
  Review = 'review',
  Completed = 'completed',
  Closed = 'closed',
}

export enum BountyTier {
  Tier1 = 1,
  Tier2 = 2,
  Tier3 = 3,
}

// ─── Bounty ───────────────────────────────────────────────────────────────────

export interface Bounty {
  /** On-chain bounty ID (auto-incremented by the registry) */
  id: number;
  /** Registry PDA public key */
  registry: PublicKey;
  /** Creator (authority) public key */
  creator: PublicKey;
  /** Human-readable bounty title (max 128 chars) */
  title: string;
  /** GitHub issue number */
  issueNumber: number;
  /** Reward amount in $FNDRY base units */
  rewardAmount: bigint;
  /** Bounty tier (1/2/3) */
  tier: BountyTier;
  /** Current status */
  status: BountyStatus;
  /** Assignee wallet (set on completion) */
  assignee: PublicKey | null;
  /** IPFS/Arweave URI for extended metadata */
  metadataUri: string;
  /** Pull request URL (set on completion) */
  prUrl: string | null;
  /** Unix timestamp of creation */
  createdAt: number;
  /** Unix timestamp of last update */
  updatedAt: number;
  /** Unix timestamp of completion (null if not completed) */
  completedAt: number | null;
  /** PDA bump seed */
  bump: number;
}

export interface BountyFilter {
  status?: BountyStatus;
  tier?: BountyTier;
  creator?: PublicKey;
  assignee?: PublicKey;
  minReward?: bigint;
  maxReward?: bigint;
}

export interface CreateBountyParams {
  title: string;
  issueNumber: number;
  rewardAmount: bigint;
  tier: BountyTier;
  metadataUri: string;
}

export interface CompleteBountyParams {
  bountyId: number;
  contributorAddress: PublicKey;
  prUrl: string;
}

// ─── Contributor ──────────────────────────────────────────────────────────────

export interface Contributor {
  /** Contributor wallet address */
  address: PublicKey;
  /** Registry PDA */
  registry: PublicKey;
  /** GitHub username */
  githubHandle: string;
  /** Reputation score (0–1000) */
  reputationScore: number;
  /** Number of bounties completed */
  bountiesCompleted: number;
  /** Total $FNDRY earned (base units) */
  totalEarned: bigint;
  /** Number of times slashed */
  slashCount: number;
  /** Whether the contributor is currently banned */
  isBanned: boolean;
  /** Unix timestamp of registration */
  joinedAt: number;
  /** Unix timestamp of last activity */
  lastActivity: number;
  /** PDA bump seed */
  bump: number;
}

export interface ContributorFilter {
  minReputation?: number;
  maxReputation?: number;
  isBanned?: boolean;
  minBountiesCompleted?: number;
}

// ─── Registry ─────────────────────────────────────────────────────────────────

export interface Registry {
  /** Protocol authority */
  authority: PublicKey;
  /** Treasury wallet */
  treasury: PublicKey;
  /** $FNDRY token mint */
  fndryMint: PublicKey;
  /** Total bounties ever created */
  totalBounties: number;
  /** Total bounties completed */
  totalCompleted: number;
  /** Total $FNDRY paid out */
  totalPaidOut: bigint;
  /** Slash percentage in basis points */
  slashBasisPoints: number;
  /** PDA bump */
  bump: number;
}

export interface TreasuryInfo {
  /** Treasury wallet public key */
  address: PublicKey;
  /** $FNDRY balance in base units */
  balance: bigint;
  /** Total $FNDRY paid out historically */
  totalPaidOut: bigint;
  /** $FNDRY reserved for open bounties */
  reservedForBounties: bigint;
  /** Available (balance - reserved) */
  available: bigint;
}

// ─── Transaction result ───────────────────────────────────────────────────────

export interface TransactionResult {
  /** Solana transaction signature */
  signature: string;
  /** Slot number where the transaction was confirmed */
  slot: number;
  /** Block time (Unix seconds) */
  blockTime: number | null;
  /** Whether the transaction succeeded */
  success: boolean;
  /** Error message if failed */
  error?: string;
}

// ─── Pagination ───────────────────────────────────────────────────────────────

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface PaginationParams {
  page?: number;
  pageSize?: number;
}
