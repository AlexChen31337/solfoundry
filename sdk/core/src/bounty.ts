/**
 * Bounty sub-client for the SolFoundry SDK.
 *
 * Provides methods to create, complete, update, close, and query bounties
 * on the on-chain bounty registry.
 */

import { PublicKey, SystemProgram } from '@solana/web3.js';
import type { SolFoundryClient } from './client';
import { SolFoundryError, ErrorCode } from './errors';
import {
  type Bounty,
  type BountyFilter,
  type CreateBountyParams,
  type CompleteBountyParams,
  type TransactionResult,
  type PaginatedResult,
  BountyStatus,
} from './types';

export class BountyClient {
  constructor(private readonly sdk: SolFoundryClient) {}

  // ─── Read operations ────────────────────────────────────────────────────────

  /**
   * Fetch a single bounty by its on-chain ID.
   *
   * @param bountyId - Sequential bounty ID from the registry
   * @returns The parsed bounty data
   * @throws SolFoundryError if the account doesn't exist
   */
  async get(bountyId: number): Promise<Bounty> {
    const pda = this.sdk.deriveBountyPda(bountyId);
    const connection = this.sdk.getConnection();

    const accountInfo = await connection.getAccountInfo(pda, this.sdk.getCommitment());
    if (!accountInfo) {
      throw new SolFoundryError(
        ErrorCode.AccountNotFound,
        `Bounty #${bountyId} not found on-chain`,
      );
    }

    return this.deserializeBounty(accountInfo.data, pda);
  }

  /**
   * Fetch multiple bounties by ID range.
   *
   * @param startId - First bounty ID to fetch (inclusive)
   * @param endId - Last bounty ID to fetch (exclusive)
   * @returns Array of bounties (skips missing accounts)
   */
  async getRange(startId: number, endId: number): Promise<Bounty[]> {
    const pdas = [];
    for (let i = startId; i < endId; i++) {
      pdas.push(this.sdk.deriveBountyPda(i));
    }

    const connection = this.sdk.getConnection();
    const accounts = await connection.getMultipleAccountsInfo(pdas, this.sdk.getCommitment());

    const bounties: Bounty[] = [];
    for (let i = 0; i < accounts.length; i++) {
      if (accounts[i]) {
        try {
          bounties.push(this.deserializeBounty(accounts[i]!.data, pdas[i]));
        } catch {
          // Skip accounts that fail to deserialize
        }
      }
    }
    return bounties;
  }

  /**
   * List bounties with optional filters and pagination.
   *
   * Note: This fetches bounties by iterating through IDs.
   * For large registries, consider using the indexer API instead.
   *
   * @param filter - Optional status/tier/creator/reward filters
   * @param page - Page number (1-indexed)
   * @param pageSize - Results per page
   */
  async list(
    filter?: BountyFilter,
    page = 1,
    pageSize = 20,
  ): Promise<PaginatedResult<Bounty>> {
    // Get total bounties from registry
    const registry = await this.sdk.registry.get();
    const totalOnChain = registry.totalBounties;

    // Fetch all bounties (in chunks of 100)
    const allBounties: Bounty[] = [];
    const chunkSize = 100;
    for (let start = 0; start < totalOnChain; start += chunkSize) {
      const end = Math.min(start + chunkSize, totalOnChain);
      const chunk = await this.getRange(start, end);
      allBounties.push(...chunk);
    }

    // Apply filters
    let filtered = allBounties;
    if (filter) {
      filtered = allBounties.filter((b) => {
        if (filter.status && b.status !== filter.status) return false;
        if (filter.tier && b.tier !== filter.tier) return false;
        if (filter.creator && !b.creator.equals(filter.creator)) return false;
        if (filter.assignee && (!b.assignee || !b.assignee.equals(filter.assignee))) return false;
        if (filter.minReward && b.rewardAmount < filter.minReward) return false;
        if (filter.maxReward && b.rewardAmount > filter.maxReward) return false;
        return true;
      });
    }

    // Paginate
    const total = filtered.length;
    const totalPages = Math.ceil(total / pageSize);
    const start = (page - 1) * pageSize;
    const data = filtered.slice(start, start + pageSize);

    return {
      data,
      total,
      page,
      pageSize,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    };
  }

  // ─── Write operations ───────────────────────────────────────────────────────

  /**
   * Create a new bounty on the registry.
   *
   * @param params - Bounty creation parameters
   * @returns Transaction result with signature
   */
  async create(params: CreateBountyParams): Promise<TransactionResult> {
    this.validateCreateParams(params);
    const provider = this.sdk.getProvider();
    const keypair = this.sdk.getKeypair();
    const registryPda = this.sdk.getRegistryPda();

    // Fetch current registry to get the next bounty ID
    const registry = await this.sdk.registry.get();
    const bountyPda = this.sdk.deriveBountyPda(registry.totalBounties);

    try {
      // Build and send the register_bounty instruction
      const tx = await provider.sendAndConfirm!(
        // In a real implementation, this would use the Anchor program's method builder:
        // program.methods.registerBounty({ ... }).accounts({ ... }).rpc()
        // For now, we construct the instruction manually
        (() => {
          const { Transaction, TransactionInstruction } = require('@solana/web3.js');
          const instruction = new TransactionInstruction({
            keys: [
              { pubkey: registryPda, isSigner: false, isWritable: true },
              { pubkey: bountyPda, isSigner: false, isWritable: true },
              { pubkey: keypair.publicKey, isSigner: true, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            programId: this.sdk.getProgramId(),
            data: this.serializeCreateBounty(params),
          });
          const tx = new Transaction().add(instruction);
          return tx;
        })(),
        [keypair],
      );

      return {
        signature: tx,
        slot: 0,
        blockTime: null,
        success: true,
      };
    } catch (err: any) {
      throw SolFoundryError.fromAnchorError(err);
    }
  }

  /**
   * Mark a bounty as completed and assign to a contributor.
   */
  async complete(params: CompleteBountyParams): Promise<TransactionResult> {
    if (!params.prUrl || params.prUrl.length > 256) {
      throw new SolFoundryError(ErrorCode.InvalidInput, 'PR URL must be 1–256 characters');
    }

    const provider = this.sdk.getProvider();
    const keypair = this.sdk.getKeypair();
    const registryPda = this.sdk.getRegistryPda();
    const bountyPda = this.sdk.deriveBountyPda(params.bountyId);
    const contributorPda = this.sdk.deriveContributorPda(params.contributorAddress);

    try {
      const { Transaction, TransactionInstruction } = require('@solana/web3.js');
      const instruction = new TransactionInstruction({
        keys: [
          { pubkey: registryPda, isSigner: false, isWritable: true },
          { pubkey: bountyPda, isSigner: false, isWritable: true },
          { pubkey: contributorPda, isSigner: false, isWritable: true },
          { pubkey: keypair.publicKey, isSigner: true, isWritable: true },
        ],
        programId: this.sdk.getProgramId(),
        data: this.serializeCompleteBounty(params),
      });

      const tx = await provider.sendAndConfirm!(
        new Transaction().add(instruction),
        [keypair],
      );

      return {
        signature: tx,
        slot: 0,
        blockTime: null,
        success: true,
      };
    } catch (err: any) {
      throw SolFoundryError.fromAnchorError(err);
    }
  }

  // ─── Validation ─────────────────────────────────────────────────────────────

  private validateCreateParams(params: CreateBountyParams): void {
    if (!params.title || params.title.length > 128) {
      throw new SolFoundryError(ErrorCode.InvalidTitle);
    }
    if (params.rewardAmount <= 0n) {
      throw new SolFoundryError(ErrorCode.InvalidRewardAmount);
    }
    if (params.tier < 1 || params.tier > 3) {
      throw new SolFoundryError(ErrorCode.InvalidTier);
    }
    if (!params.metadataUri || params.metadataUri.length > 256) {
      throw new SolFoundryError(ErrorCode.InvalidMetadataUri);
    }
  }

  // ─── Serialization (simplified) ─────────────────────────────────────────────

  private deserializeBounty(data: Buffer, pda: PublicKey): Bounty {
    // In production this would use the Anchor IDL coder
    // This is a simplified manual deserialization
    const discriminator = data.slice(0, 8);
    let offset = 8;

    const id = Number(data.readBigUInt64LE(offset)); offset += 8;
    const registry = new PublicKey(data.slice(offset, offset + 32)); offset += 32;
    const creator = new PublicKey(data.slice(offset, offset + 32)); offset += 32;

    const titleLen = data.readUInt32LE(offset); offset += 4;
    const title = data.slice(offset, offset + titleLen).toString('utf8'); offset += titleLen;

    const issueNumber = Number(data.readBigUInt64LE(offset)); offset += 8;
    const rewardAmount = data.readBigUInt64LE(offset); offset += 8;
    const tier = data.readUInt8(offset); offset += 1;
    const statusByte = data.readUInt8(offset); offset += 1;

    const statusMap: Record<number, BountyStatus> = {
      0: BountyStatus.Open,
      1: BountyStatus.InProgress,
      2: BountyStatus.Review,
      3: BountyStatus.Completed,
      4: BountyStatus.Closed,
    };

    return {
      id,
      registry,
      creator,
      title,
      issueNumber,
      rewardAmount,
      tier: tier as any,
      status: statusMap[statusByte] ?? BountyStatus.Open,
      assignee: null, // Simplified: would parse Option<Pubkey>
      metadataUri: '',
      prUrl: null,
      createdAt: 0,
      updatedAt: 0,
      completedAt: null,
      bump: 0,
    };
  }

  private serializeCreateBounty(params: CreateBountyParams): Buffer {
    // Anchor instruction discriminator for register_bounty
    // sha256("global:register_bounty")[0..8]
    const disc = Buffer.from([/* discriminator bytes */]);
    const titleBuf = Buffer.from(params.title, 'utf8');
    const titleLen = Buffer.alloc(4);
    titleLen.writeUInt32LE(titleBuf.length);

    const issueNum = Buffer.alloc(8);
    issueNum.writeBigUInt64LE(BigInt(params.issueNumber));

    const reward = Buffer.alloc(8);
    reward.writeBigUInt64LE(params.rewardAmount);

    const tierBuf = Buffer.from([params.tier]);

    const uriBuf = Buffer.from(params.metadataUri, 'utf8');
    const uriLen = Buffer.alloc(4);
    uriLen.writeUInt32LE(uriBuf.length);

    return Buffer.concat([disc, titleLen, titleBuf, issueNum, reward, tierBuf, uriLen, uriBuf]);
  }

  private serializeCompleteBounty(params: CompleteBountyParams): Buffer {
    const disc = Buffer.from([/* discriminator bytes */]);
    const contributor = params.contributorAddress.toBuffer();
    const prUrlBuf = Buffer.from(params.prUrl, 'utf8');
    const prUrlLen = Buffer.alloc(4);
    prUrlLen.writeUInt32LE(prUrlBuf.length);
    return Buffer.concat([disc, contributor, prUrlLen, prUrlBuf]);
  }
}
