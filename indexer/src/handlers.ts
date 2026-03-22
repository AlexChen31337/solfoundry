/**
 * Event handlers for the SolFoundry Event Indexer.
 *
 * Each handler takes a raw SolanaEvent, normalizes it into an IndexedEvent,
 * and persists it to the database. Handlers are dispatched by event name
 * from the main subscription loop.
 */

import { EventType, type SolanaEvent, type IndexedEvent } from './types';
import { insertEvent } from './db';
import { logger } from './index';

// ─── Handler map ──────────────────────────────────────────────────────────────

type EventHandler = (event: SolanaEvent) => Omit<IndexedEvent, 'id' | 'indexedAt'> | null;

const handlers: Record<string, EventHandler> = {};

/** Register a handler for a given anchor event name. */
function register(eventName: string, handler: EventHandler): void {
  handlers[eventName] = handler;
}

/** Dispatch a raw event to the appropriate handler and persist the result. */
export function dispatch(event: SolanaEvent): boolean {
  const handler = handlers[event.eventName];
  if (!handler) {
    logger.debug({ eventName: event.eventName, sig: event.signature }, 'No handler registered — skipping');
    return false;
  }

  try {
    const indexed = handler(event);
    if (!indexed) return false;
    const inserted = insertEvent(indexed);
    if (inserted > 0) {
      logger.info({ type: indexed.type, sig: event.signature.slice(0, 16) }, 'Indexed event');
    }
    return inserted > 0;
  } catch (err) {
    logger.error({ err, eventName: event.eventName, sig: event.signature }, 'Handler error');
    return false;
  }
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function baseFields(event: SolanaEvent, type: EventType): Pick<
  IndexedEvent,
  'type' | 'signature' | 'slot' | 'timestamp' | 'programId' | 'rawData'
> {
  return {
    type,
    signature: event.signature,
    slot: event.slot,
    timestamp: event.blockTime ?? Math.floor(Date.now() / 1000),
    programId: event.programId,
    rawData: event.data,
  };
}

function str(val: unknown): string | null {
  return typeof val === 'string' ? val : null;
}

function num(val: unknown): number | null {
  return typeof val === 'number' ? val : null;
}

// ─── BountyCreated / BountyRegistered ─────────────────────────────────────────

register('BountyRegistered', (event): Omit<IndexedEvent, 'id' | 'indexedAt'> => {
  const d = event.data;
  const bountyId = num(d.bountyId ?? d.bounty_id);
  const issueNumber = num(d.issueNumber ?? d.issue_number);
  const rewardAmount = num(d.rewardAmount ?? d.reward_amount);
  const tier = num(d.tier);
  const creator = str(d.creator);

  return {
    ...baseFields(event, EventType.BountyCreated),
    actor: creator,
    bountyId,
    issueNumber,
    rewardAmount,
    tier,
    contributorAddress: null,
    contributorGithub: null,
    reputationAfter: null,
    description: `Bounty #${bountyId ?? '?'} registered (issue #${issueNumber ?? '?'}, ${formatReward(rewardAmount)} $FNDRY, T${tier ?? '?'})`,
  };
});

// ─── BountyCompleted ──────────────────────────────────────────────────────────

register('BountyCompleted', (event): Omit<IndexedEvent, 'id' | 'indexedAt'> => {
  const d = event.data;
  const bountyId = num(d.bountyId ?? d.bounty_id);
  const rewardAmount = num(d.rewardAmount ?? d.reward_amount);
  const contributor = str(d.contributor);
  const prUrl = str(d.prUrl ?? d.pr_url);

  return {
    ...baseFields(event, EventType.BountyCompleted),
    actor: contributor,
    bountyId,
    issueNumber: null,
    rewardAmount,
    tier: null,
    contributorAddress: contributor,
    contributorGithub: null,
    reputationAfter: null,
    description: `Bounty #${bountyId ?? '?'} completed by ${shortAddr(contributor)} — ${formatReward(rewardAmount)} $FNDRY${prUrl ? ` (${prUrl})` : ''}`,
  };
});

// ─── BountyMetadataUpdated ────────────────────────────────────────────────────

register('BountyMetadataUpdated', (event): Omit<IndexedEvent, 'id' | 'indexedAt'> => {
  const d = event.data;
  const bountyId = num(d.bountyId ?? d.bounty_id);
  const updater = str(d.updater);

  return {
    ...baseFields(event, EventType.BountyUpdated),
    actor: updater,
    bountyId,
    issueNumber: null,
    rewardAmount: null,
    tier: null,
    contributorAddress: null,
    contributorGithub: null,
    reputationAfter: null,
    description: `Bounty #${bountyId ?? '?'} metadata updated by ${shortAddr(updater)}`,
  };
});

// ─── ContributorRegistered ────────────────────────────────────────────────────

register('ContributorRegistered', (event): Omit<IndexedEvent, 'id' | 'indexedAt'> => {
  const d = event.data;
  const contributor = str(d.contributor);
  const githubHandle = str(d.githubHandle ?? d.github_handle);

  return {
    ...baseFields(event, EventType.ContributorRegistered),
    actor: contributor,
    bountyId: null,
    issueNumber: null,
    rewardAmount: null,
    tier: null,
    contributorAddress: contributor,
    contributorGithub: githubHandle,
    reputationAfter: 100, // starting score
    description: `Contributor registered: ${githubHandle ? `@${githubHandle}` : shortAddr(contributor)}`,
  };
});

// ─── ContributorSlashed ───────────────────────────────────────────────────────

register('ContributorSlashed', (event): Omit<IndexedEvent, 'id' | 'indexedAt'> => {
  const d = event.data;
  const contributor = str(d.contributor);
  const prevReputation = num(d.prevReputation ?? d.prev_reputation);
  const newReputation = num(d.newReputation ?? d.new_reputation);
  const reason = str(d.reason);
  const authority = str(d.authority);

  return {
    ...baseFields(event, EventType.ContributorSlashed),
    actor: authority,
    bountyId: null,
    issueNumber: null,
    rewardAmount: null,
    tier: null,
    contributorAddress: contributor,
    contributorGithub: null,
    reputationAfter: newReputation,
    description: `Contributor ${shortAddr(contributor)} slashed: ${prevReputation} → ${newReputation} (${reason ?? 'no reason'})`,
  };
});

// ─── RegistryInitialized ──────────────────────────────────────────────────────

register('RegistryInitialized', (event): Omit<IndexedEvent, 'id' | 'indexedAt'> => {
  const d = event.data;
  const authority = str(d.authority);

  return {
    ...baseFields(event, EventType.RegistryInitialized),
    actor: authority,
    bountyId: null,
    issueNumber: null,
    rewardAmount: null,
    tier: null,
    contributorAddress: null,
    contributorGithub: null,
    reputationAfter: null,
    description: `Registry initialized by ${shortAddr(authority)}`,
  };
});

// ─── Utilities ────────────────────────────────────────────────────────────────

function shortAddr(addr: string | null): string {
  if (!addr) return 'unknown';
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function formatReward(amount: number | null): string {
  if (amount === null) return '?';
  if (amount >= 1_000_000) return `${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `${(amount / 1_000).toFixed(1)}K`;
  return String(amount);
}

/** Get the full list of registered event names (for debugging). */
export function getRegisteredEventNames(): string[] {
  return Object.keys(handlers);
}
