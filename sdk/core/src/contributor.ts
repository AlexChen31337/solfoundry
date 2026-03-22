/**
 * Contributor sub-client for the SolFoundry SDK.
 *
 * Query and manage contributor records on the bounty registry.
 */

import { PublicKey, SystemProgram } from '@solana/web3.js';
import type { SolFoundryClient } from './client';
import { SolFoundryError, ErrorCode } from './errors';
import {
  type Contributor,
  type ContributorFilter,
  type TransactionResult,
} from './types';

export class ContributorClient {
  constructor(private readonly sdk: SolFoundryClient) {}

  // ─── Read operations ────────────────────────────────────────────────────────

  /**
   * Fetch a contributor record by their wallet address.
   *
   * @param address - Solana wallet public key
   * @returns Parsed contributor data
   * @throws SolFoundryError.AccountNotFound if not registered
   */
  async get(address: PublicKey): Promise<Contributor> {
    const pda = this.sdk.deriveContributorPda(address);
    const connection = this.sdk.getConnection();

    const accountInfo = await connection.getAccountInfo(pda, this.sdk.getCommitment());
    if (!accountInfo) {
      throw new SolFoundryError(
        ErrorCode.AccountNotFound,
        `Contributor record not found for ${address.toBase58()}`,
      );
    }

    return this.deserializeContributor(accountInfo.data);
  }

  /**
   * Check if a wallet address is registered as a contributor.
   *
   * @param address - Solana wallet public key
   * @returns true if the contributor record exists on-chain
   */
  async exists(address: PublicKey): Promise<boolean> {
    const pda = this.sdk.deriveContributorPda(address);
    const connection = this.sdk.getConnection();
    const accountInfo = await connection.getAccountInfo(pda, this.sdk.getCommitment());
    return accountInfo !== null;
  }

  /**
   * Fetch multiple contributor records in a single RPC call.
   *
   * @param addresses - Array of wallet public keys
   * @returns Array of contributors (null for non-existent records)
   */
  async getMany(addresses: PublicKey[]): Promise<(Contributor | null)[]> {
    const pdas = addresses.map((addr) => this.sdk.deriveContributorPda(addr));
    const connection = this.sdk.getConnection();
    const accounts = await connection.getMultipleAccountsInfo(pdas, this.sdk.getCommitment());

    return accounts.map((account) => {
      if (!account) return null;
      try {
        return this.deserializeContributor(account.data);
      } catch {
        return null;
      }
    });
  }

  /**
   * Get the reputation score for a contributor.
   *
   * @param address - Solana wallet public key
   * @returns Reputation score (0–1000)
   */
  async getReputation(address: PublicKey): Promise<number> {
    const contributor = await this.get(address);
    return contributor.reputationScore;
  }

  /**
   * Get a contributor's total earnings in $FNDRY.
   *
   * @param address - Solana wallet public key
   * @returns Total earned in base units
   */
  async getEarnings(address: PublicKey): Promise<bigint> {
    const contributor = await this.get(address);
    return contributor.totalEarned;
  }

  // ─── Write operations ───────────────────────────────────────────────────────

  /**
   * Register the connected wallet as a new contributor.
   *
   * @param githubHandle - GitHub username to associate
   * @returns Transaction result
   */
  async register(githubHandle: string): Promise<TransactionResult> {
    if (!githubHandle || githubHandle.length > 64) {
      throw new SolFoundryError(ErrorCode.InvalidGithubHandle);
    }

    const keypair = this.sdk.getKeypair();
    const provider = this.sdk.getProvider();
    const registryPda = this.sdk.getRegistryPda();
    const contributorPda = this.sdk.deriveContributorPda(keypair.publicKey);

    try {
      const { Transaction, TransactionInstruction } = require('@solana/web3.js');
      const instruction = new TransactionInstruction({
        keys: [
          { pubkey: registryPda, isSigner: false, isWritable: false },
          { pubkey: contributorPda, isSigner: false, isWritable: true },
          { pubkey: keypair.publicKey, isSigner: true, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        programId: this.sdk.getProgramId(),
        data: this.serializeRegister(githubHandle),
      });

      const sig = await provider.sendAndConfirm!(
        new Transaction().add(instruction),
        [keypair],
      );

      return { signature: sig, slot: 0, blockTime: null, success: true };
    } catch (err: any) {
      throw SolFoundryError.fromAnchorError(err);
    }
  }

  /**
   * Slash a contributor's reputation (authority only).
   *
   * @param address - Contributor wallet to slash
   * @param reason - Human-readable reason (1–256 chars)
   * @returns Transaction result
   */
  async slash(address: PublicKey, reason: string): Promise<TransactionResult> {
    if (!reason || reason.length > 256) {
      throw new SolFoundryError(ErrorCode.InvalidReason);
    }

    const keypair = this.sdk.getKeypair();
    const provider = this.sdk.getProvider();
    const registryPda = this.sdk.getRegistryPda();
    const contributorPda = this.sdk.deriveContributorPda(address);

    try {
      const { Transaction, TransactionInstruction } = require('@solana/web3.js');
      const instruction = new TransactionInstruction({
        keys: [
          { pubkey: registryPda, isSigner: false, isWritable: false },
          { pubkey: contributorPda, isSigner: false, isWritable: true },
          { pubkey: keypair.publicKey, isSigner: true, isWritable: false },
        ],
        programId: this.sdk.getProgramId(),
        data: this.serializeSlash(reason),
      });

      const sig = await provider.sendAndConfirm!(
        new Transaction().add(instruction),
        [keypair],
      );

      return { signature: sig, slot: 0, blockTime: null, success: true };
    } catch (err: any) {
      throw SolFoundryError.fromAnchorError(err);
    }
  }

  // ─── Serialization ──────────────────────────────────────────────────────────

  private deserializeContributor(data: Buffer): Contributor {
    // Skip 8-byte discriminator
    let offset = 8;

    const address = new PublicKey(data.slice(offset, offset + 32)); offset += 32;
    const registry = new PublicKey(data.slice(offset, offset + 32)); offset += 32;

    const handleLen = data.readUInt32LE(offset); offset += 4;
    const githubHandle = data.slice(offset, offset + handleLen).toString('utf8'); offset += handleLen;

    const reputationScore = data.readUInt32LE(offset); offset += 4;
    const bountiesCompleted = data.readUInt32LE(offset); offset += 4;
    const totalEarned = data.readBigUInt64LE(offset); offset += 8;
    const slashCount = data.readUInt16LE(offset); offset += 2;
    const isBanned = data.readUInt8(offset) !== 0; offset += 1;
    const joinedAt = Number(data.readBigInt64LE(offset)); offset += 8;
    const lastActivity = Number(data.readBigInt64LE(offset)); offset += 8;
    const bump = data.readUInt8(offset); offset += 1;

    return {
      address,
      registry,
      githubHandle,
      reputationScore,
      bountiesCompleted,
      totalEarned,
      slashCount,
      isBanned,
      joinedAt,
      lastActivity,
      bump,
    };
  }

  private serializeRegister(githubHandle: string): Buffer {
    // Anchor discriminator for register_contributor
    const disc = Buffer.from([/* discriminator */]);
    const handleBuf = Buffer.from(githubHandle, 'utf8');
    const handleLen = Buffer.alloc(4);
    handleLen.writeUInt32LE(handleBuf.length);
    return Buffer.concat([disc, handleLen, handleBuf]);
  }

  private serializeSlash(reason: string): Buffer {
    const disc = Buffer.from([/* discriminator */]);
    const reasonBuf = Buffer.from(reason, 'utf8');
    const reasonLen = Buffer.alloc(4);
    reasonLen.writeUInt32LE(reasonBuf.length);
    return Buffer.concat([disc, reasonLen, reasonBuf]);
  }
}
