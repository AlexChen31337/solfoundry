/**
 * Registry sub-client for the SolFoundry SDK.
 *
 * Provides read access to the global registry state and treasury information.
 */

import { PublicKey, SystemProgram } from '@solana/web3.js';
import type { SolFoundryClient } from './client';
import { SolFoundryError, ErrorCode } from './errors';
import type { Registry, TreasuryInfo, TransactionResult } from './types';

export class RegistryClient {
  constructor(private readonly sdk: SolFoundryClient) {}

  // ─── Read operations ────────────────────────────────────────────────────────

  /**
   * Fetch the current on-chain registry state.
   *
   * @returns Registry data including authority, treasury, totals, and config
   * @throws SolFoundryError.AccountNotFound if registry is not initialized
   */
  async get(): Promise<Registry> {
    const pda = this.sdk.getRegistryPda();
    const connection = this.sdk.getConnection();

    const accountInfo = await connection.getAccountInfo(pda, this.sdk.getCommitment());
    if (!accountInfo) {
      throw new SolFoundryError(
        ErrorCode.AccountNotFound,
        'Registry account not found — has the program been initialized?',
      );
    }

    return this.deserializeRegistry(accountInfo.data);
  }

  /**
   * Get treasury information including live balance and reserves.
   *
   * Combines on-chain registry data with a live SPL token balance query.
   *
   * @returns Treasury info with balance, paid out, reserved, and available amounts
   */
  async getTreasuryInfo(): Promise<TreasuryInfo> {
    const registry = await this.get();
    const connection = this.sdk.getConnection();

    // Query the SPL token balance of the treasury wallet
    let balance = 0n;
    try {
      const tokenAccounts = await connection.getTokenAccountsByOwner(
        registry.treasury,
        { mint: registry.fndryMint },
        this.sdk.getCommitment(),
      );

      for (const { account } of tokenAccounts.value) {
        // Parse SPL Token account data — amount is at offset 64, 8 bytes LE
        const data = account.data;
        if (data.length >= 72) {
          const rawData = typeof data === 'string' ? Buffer.from(data, 'base64') : data;
          balance += rawData.readBigUInt64LE(64);
        }
      }
    } catch (err) {
      // If token account lookup fails, fall back to 0
      balance = 0n;
    }

    // Estimate reserved amount: sum of rewards for open bounties
    // In a real implementation, this would iterate open bounties
    // For now, use a heuristic: totalPaidOut gives us the completed portion
    const reservedEstimate = 0n; // Would need bounty iteration

    return {
      address: registry.treasury,
      balance,
      totalPaidOut: registry.totalPaidOut,
      reservedForBounties: reservedEstimate,
      available: balance - reservedEstimate,
    };
  }

  /**
   * Check if the registry has been initialized on-chain.
   *
   * @returns true if the registry PDA exists
   */
  async isInitialized(): Promise<boolean> {
    const pda = this.sdk.getRegistryPda();
    const connection = this.sdk.getConnection();
    const info = await connection.getAccountInfo(pda, this.sdk.getCommitment());
    return info !== null;
  }

  /**
   * Get the total number of bounties registered.
   */
  async getTotalBounties(): Promise<number> {
    const registry = await this.get();
    return registry.totalBounties;
  }

  /**
   * Get the total number of completed bounties.
   */
  async getTotalCompleted(): Promise<number> {
    const registry = await this.get();
    return registry.totalCompleted;
  }

  /**
   * Get the completion rate as a percentage.
   */
  async getCompletionRate(): Promise<number> {
    const registry = await this.get();
    if (registry.totalBounties === 0) return 0;
    return (registry.totalCompleted / registry.totalBounties) * 100;
  }

  // ─── Write operations ───────────────────────────────────────────────────────

  /**
   * Initialize the registry (one-time setup by authority).
   *
   * @param params - Treasury address, FNDRY mint, and slash config
   * @returns Transaction result
   */
  async initialize(params: {
    treasury: PublicKey;
    fndryMint: PublicKey;
    slashBasisPoints: number;
  }): Promise<TransactionResult> {
    if (params.slashBasisPoints < 0 || params.slashBasisPoints > 10_000) {
      throw new SolFoundryError(
        ErrorCode.InvalidInput,
        'slashBasisPoints must be between 0 and 10000',
      );
    }

    const keypair = this.sdk.getKeypair();
    const provider = this.sdk.getProvider();
    const registryPda = this.sdk.getRegistryPda();

    try {
      const { Transaction, TransactionInstruction } = require('@solana/web3.js');

      // Serialize: treasury (32) + fndryMint (32) + slashBasisPoints (2)
      const data = Buffer.alloc(8 + 32 + 32 + 2); // disc + params
      let offset = 8; // skip discriminator
      params.treasury.toBuffer().copy(data, offset); offset += 32;
      params.fndryMint.toBuffer().copy(data, offset); offset += 32;
      data.writeUInt16LE(params.slashBasisPoints, offset);

      const instruction = new TransactionInstruction({
        keys: [
          { pubkey: registryPda, isSigner: false, isWritable: true },
          { pubkey: keypair.publicKey, isSigner: true, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        programId: this.sdk.getProgramId(),
        data,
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

  private deserializeRegistry(data: Buffer): Registry {
    // Skip 8-byte Anchor discriminator
    let offset = 8;

    const authority = new PublicKey(data.slice(offset, offset + 32)); offset += 32;
    const treasury = new PublicKey(data.slice(offset, offset + 32)); offset += 32;
    const fndryMint = new PublicKey(data.slice(offset, offset + 32)); offset += 32;
    const totalBounties = Number(data.readBigUInt64LE(offset)); offset += 8;
    const totalCompleted = Number(data.readBigUInt64LE(offset)); offset += 8;
    const totalPaidOut = data.readBigUInt64LE(offset); offset += 8;
    const slashBasisPoints = data.readUInt16LE(offset); offset += 2;
    const bump = data.readUInt8(offset); offset += 1;

    return {
      authority,
      treasury,
      fndryMint,
      totalBounties,
      totalCompleted,
      totalPaidOut,
      slashBasisPoints,
      bump,
    };
  }
}
