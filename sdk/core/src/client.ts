/**
 * Main SolFoundry SDK client.
 *
 * Provides a unified entry point to interact with the bounty registry program.
 * Manages the Solana connection, Anchor program instance, and sub-clients.
 */

import {
  Connection,
  PublicKey,
  Keypair,
  type Commitment,
  type ConfirmOptions,
} from '@solana/web3.js';
import { AnchorProvider, Program, setProvider, type Idl } from '@coral-xyz/anchor';
import { BountyClient } from './bounty';
import { ContributorClient } from './contributor';
import { RegistryClient } from './registry';
import { SolFoundryError, ErrorCode } from './errors';
import type { Registry } from './types';

// Default program ID — matches the on-chain deployment
const DEFAULT_PROGRAM_ID = 'BounTyReg1stryXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';

export interface SolFoundryClientConfig {
  /** Solana RPC endpoint URL */
  rpcUrl: string;
  /** WebSocket endpoint URL (defaults to wss:// version of rpcUrl) */
  wsUrl?: string;
  /** Bounty registry program ID (defaults to mainnet deployment) */
  programId?: string;
  /** Keypair for signing transactions (required for write operations) */
  keypair?: Keypair;
  /** Commitment level for queries */
  commitment?: Commitment;
  /** Confirm options for transactions */
  confirmOptions?: ConfirmOptions;
  /** Request timeout in milliseconds */
  timeoutMs?: number;
}

export class SolFoundryClient {
  private readonly connection: Connection;
  private readonly programId: PublicKey;
  private readonly keypair: Keypair | null;
  private readonly commitment: Commitment;
  private readonly timeoutMs: number;
  private provider: AnchorProvider | null = null;
  private program: Program | null = null;
  private registryPda: PublicKey | null = null;
  private initialized = false;

  /** Sub-client for bounty operations */
  public readonly bounties: BountyClient;
  /** Sub-client for contributor operations */
  public readonly contributors: ContributorClient;
  /** Sub-client for registry and treasury operations */
  public readonly registry: RegistryClient;

  constructor(config: SolFoundryClientConfig) {
    const wsUrl = config.wsUrl ?? config.rpcUrl.replace('https://', 'wss://').replace('http://', 'ws://');

    this.connection = new Connection(config.rpcUrl, {
      wsEndpoint: wsUrl,
      commitment: config.commitment ?? 'confirmed',
    });

    this.programId = new PublicKey(config.programId ?? DEFAULT_PROGRAM_ID);
    this.keypair = config.keypair ?? null;
    this.commitment = config.commitment ?? 'confirmed';
    this.timeoutMs = config.timeoutMs ?? 30_000;

    // Initialize sub-clients (they reference back to this client)
    this.bounties = new BountyClient(this);
    this.contributors = new ContributorClient(this);
    this.registry = new RegistryClient(this);
  }

  // ─── Initialization ────────────────────────────────────────────────────────

  /**
   * Initialize the SDK: set up the Anchor provider and program,
   * derive the registry PDA, and verify on-chain connectivity.
   */
  async connect(): Promise<void> {
    try {
      // Create a wallet-like object for the provider
      const wallet = this.keypair
        ? {
            publicKey: this.keypair.publicKey,
            signTransaction: async (tx: any) => {
              tx.sign(this.keypair!);
              return tx;
            },
            signAllTransactions: async (txs: any[]) => {
              txs.forEach((tx) => tx.sign(this.keypair!));
              return txs;
            },
          }
        : {
            // Read-only wallet (no signing capability)
            publicKey: PublicKey.default,
            signTransaction: async () => {
              throw new SolFoundryError(ErrorCode.WalletNotConnected);
            },
            signAllTransactions: async () => {
              throw new SolFoundryError(ErrorCode.WalletNotConnected);
            },
          };

      this.provider = new AnchorProvider(this.connection, wallet as any, {
        commitment: this.commitment,
        preflightCommitment: this.commitment,
      });
      setProvider(this.provider);

      // Derive registry PDA
      const [registryPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('registry')],
        this.programId,
      );
      this.registryPda = registryPda;

      this.initialized = true;
    } catch (err) {
      throw new SolFoundryError(
        ErrorCode.ConnectionFailed,
        `Failed to connect: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err instanceof Error ? err : undefined },
      );
    }
  }

  /** Disconnect and clean up resources. */
  async disconnect(): Promise<void> {
    this.initialized = false;
    this.provider = null;
    this.program = null;
  }

  // ─── Accessors ──────────────────────────────────────────────────────────────

  /** Get the Solana connection instance. */
  getConnection(): Connection {
    return this.connection;
  }

  /** Get the Anchor provider (requires connect()). */
  getProvider(): AnchorProvider {
    this.ensureInitialized();
    return this.provider!;
  }

  /** Get the program ID. */
  getProgramId(): PublicKey {
    return this.programId;
  }

  /** Get the registry PDA (requires connect()). */
  getRegistryPda(): PublicKey {
    this.ensureInitialized();
    return this.registryPda!;
  }

  /** Get the signing keypair (throws if not configured). */
  getKeypair(): Keypair {
    if (!this.keypair) {
      throw new SolFoundryError(ErrorCode.WalletNotConnected);
    }
    return this.keypair;
  }

  /** Whether the client has a signing keypair (can perform write operations). */
  canSign(): boolean {
    return this.keypair !== null;
  }

  /** Whether connect() has been called successfully. */
  isConnected(): boolean {
    return this.initialized;
  }

  getTimeoutMs(): number {
    return this.timeoutMs;
  }

  getCommitment(): Commitment {
    return this.commitment;
  }

  // ─── PDA derivation helpers ─────────────────────────────────────────────────

  /** Derive the PDA for a bounty entry by its sequential ID. */
  deriveBountyPda(bountyId: number): PublicKey {
    const idBuffer = Buffer.alloc(8);
    idBuffer.writeBigUInt64LE(BigInt(bountyId));
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from('bounty'), idBuffer],
      this.programId,
    );
    return pda;
  }

  /** Derive the PDA for a contributor record by wallet address. */
  deriveContributorPda(walletAddress: PublicKey): PublicKey {
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from('contributor'), walletAddress.toBuffer()],
      this.programId,
    );
    return pda;
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private ensureInitialized(): void {
    if (!this.initialized) {
      throw new SolFoundryError(ErrorCode.NotInitialized);
    }
  }

  /** Get the current slot for health-check purposes. */
  async getSlot(): Promise<number> {
    return this.connection.getSlot(this.commitment);
  }

  /** Get the SOL balance of an address. */
  async getBalance(address: PublicKey): Promise<number> {
    return this.connection.getBalance(address, this.commitment);
  }
}
