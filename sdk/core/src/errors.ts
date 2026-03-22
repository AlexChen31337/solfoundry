/**
 * Error types for the SolFoundry SDK.
 *
 * Provides structured error codes and messages that map to both
 * on-chain Anchor errors and SDK-level validation/network errors.
 */

export enum ErrorCode {
  // ── On-chain errors (mirroring Anchor error codes) ──────────────────────
  Unauthorized = 'UNAUTHORIZED',
  InvalidRewardAmount = 'INVALID_REWARD_AMOUNT',
  InvalidTitle = 'INVALID_TITLE',
  InvalidTier = 'INVALID_TIER',
  InvalidMetadataUri = 'INVALID_METADATA_URI',
  BountyNotOpenOrInProgress = 'BOUNTY_NOT_OPEN_OR_IN_PROGRESS',
  BountyAlreadyFinalised = 'BOUNTY_ALREADY_FINALISED',
  Overflow = 'OVERFLOW',
  InvalidReason = 'INVALID_REASON',
  InvalidGithubHandle = 'INVALID_GITHUB_HANDLE',

  // ── SDK-level errors ────────────────────────────────────────────────────
  NotInitialized = 'NOT_INITIALIZED',
  ConnectionFailed = 'CONNECTION_FAILED',
  TransactionFailed = 'TRANSACTION_FAILED',
  AccountNotFound = 'ACCOUNT_NOT_FOUND',
  InvalidInput = 'INVALID_INPUT',
  SerializationError = 'SERIALIZATION_ERROR',
  WalletNotConnected = 'WALLET_NOT_CONNECTED',
  InsufficientFunds = 'INSUFFICIENT_FUNDS',
  RateLimited = 'RATE_LIMITED',
  Timeout = 'TIMEOUT',
  NetworkError = 'NETWORK_ERROR',
}

/** Human-readable descriptions for each error code. */
const ERROR_MESSAGES: Record<ErrorCode, string> = {
  [ErrorCode.Unauthorized]: 'Caller is not the registry authority',
  [ErrorCode.InvalidRewardAmount]: 'Reward amount must be greater than zero',
  [ErrorCode.InvalidTitle]: 'Title must be between 1 and 128 characters',
  [ErrorCode.InvalidTier]: 'Tier must be 1, 2, or 3',
  [ErrorCode.InvalidMetadataUri]: 'Metadata URI must be between 1 and 256 characters',
  [ErrorCode.BountyNotOpenOrInProgress]: 'Bounty is not in an open or in-progress state',
  [ErrorCode.BountyAlreadyFinalised]: 'Bounty has already been completed or closed',
  [ErrorCode.Overflow]: 'Arithmetic overflow occurred',
  [ErrorCode.InvalidReason]: 'Reason must be between 1 and 256 characters',
  [ErrorCode.InvalidGithubHandle]: 'GitHub handle must be between 1 and 64 characters',
  [ErrorCode.NotInitialized]: 'SDK client has not been initialized — call connect() first',
  [ErrorCode.ConnectionFailed]: 'Failed to connect to Solana RPC endpoint',
  [ErrorCode.TransactionFailed]: 'Transaction failed to confirm',
  [ErrorCode.AccountNotFound]: 'Account does not exist on-chain',
  [ErrorCode.InvalidInput]: 'Invalid input parameters',
  [ErrorCode.SerializationError]: 'Failed to serialize or deserialize account data',
  [ErrorCode.WalletNotConnected]: 'No wallet connected — provide a keypair or wallet adapter',
  [ErrorCode.InsufficientFunds]: 'Insufficient SOL or token balance for this transaction',
  [ErrorCode.RateLimited]: 'RPC rate limit exceeded — retry after backoff',
  [ErrorCode.Timeout]: 'Operation timed out',
  [ErrorCode.NetworkError]: 'Network error communicating with Solana',
};

/**
 * Structured error class for the SolFoundry SDK.
 *
 * @example
 * ```ts
 * try {
 *   await client.bounties.create({ ... });
 * } catch (err) {
 *   if (err instanceof SolFoundryError) {
 *     console.error(`[${err.code}] ${err.message}`);
 *     if (err.txSignature) console.error(`Transaction: ${err.txSignature}`);
 *   }
 * }
 * ```
 */
export class SolFoundryError extends Error {
  /** Structured error code */
  public readonly code: ErrorCode;

  /** Transaction signature (if the error occurred during a transaction) */
  public readonly txSignature?: string;

  /** Solana error logs (if available from the transaction) */
  public readonly logs?: string[];

  /** Original error that caused this error */
  public readonly cause?: Error;

  constructor(
    code: ErrorCode,
    message?: string,
    options?: {
      txSignature?: string;
      logs?: string[];
      cause?: Error;
    },
  ) {
    const msg = message ?? ERROR_MESSAGES[code] ?? 'Unknown error';
    super(msg);
    this.name = 'SolFoundryError';
    this.code = code;
    this.txSignature = options?.txSignature;
    this.logs = options?.logs;
    this.cause = options?.cause;

    // Maintain proper stack trace in V8
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, SolFoundryError);
    }
  }

  /** Check if an unknown error is a SolFoundryError */
  static is(err: unknown): err is SolFoundryError {
    return err instanceof SolFoundryError;
  }

  /** Create from an Anchor error response */
  static fromAnchorError(err: any): SolFoundryError {
    const msg = err?.error?.errorMessage ?? err?.message ?? 'Unknown Anchor error';
    const code = mapAnchorErrorCode(err?.error?.errorCode?.code);
    const logs = err?.logs ?? err?.error?.logs;
    const sig = err?.signature;
    return new SolFoundryError(code, msg, { txSignature: sig, logs, cause: err });
  }

  /** Create from a network/RPC error */
  static fromNetworkError(err: Error): SolFoundryError {
    if (err.message.includes('429') || err.message.includes('rate limit')) {
      return new SolFoundryError(ErrorCode.RateLimited, undefined, { cause: err });
    }
    if (err.message.includes('timeout') || err.message.includes('ETIMEDOUT')) {
      return new SolFoundryError(ErrorCode.Timeout, undefined, { cause: err });
    }
    return new SolFoundryError(ErrorCode.NetworkError, err.message, { cause: err });
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      txSignature: this.txSignature,
      logs: this.logs,
    };
  }
}

// ─── Anchor error code mapping ────────────────────────────────────────────────

function mapAnchorErrorCode(anchorCode?: string): ErrorCode {
  if (!anchorCode) return ErrorCode.TransactionFailed;

  const mapping: Record<string, ErrorCode> = {
    Unauthorized: ErrorCode.Unauthorized,
    InvalidRewardAmount: ErrorCode.InvalidRewardAmount,
    InvalidTitle: ErrorCode.InvalidTitle,
    InvalidTier: ErrorCode.InvalidTier,
    InvalidMetadataUri: ErrorCode.InvalidMetadataUri,
    BountyNotOpenOrInProgress: ErrorCode.BountyNotOpenOrInProgress,
    BountyAlreadyFinalised: ErrorCode.BountyAlreadyFinalised,
    Overflow: ErrorCode.Overflow,
    InvalidReason: ErrorCode.InvalidReason,
    InvalidGithubHandle: ErrorCode.InvalidGithubHandle,
  };

  return mapping[anchorCode] ?? ErrorCode.TransactionFailed;
}
