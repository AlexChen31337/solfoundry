/**
 * Event handlers — process parsed Solana program log events
 * and persist them to the database.
 */

import type { Database } from './db.js';

// ── Event types (mirror on-chain instruction names) ───────────────────────────

export interface BountyCreatedEvent {
  type: 'BountyCreated';
  bountyId: string;
  issueNumber: number;
  reward: bigint;
  rewardToken: string;
  tier: string;
  creatorAddress: string;
  slot: number;
  txSignature: string;
  timestamp: number;
}

export interface BountyCompletedEvent {
  type: 'BountyCompleted';
  bountyId: string;
  contributorAddress: string;
  prUrl: string;
  rewardPaid: bigint;
  slot: number;
  txSignature: string;
  timestamp: number;
}

export interface BountyCancelledEvent {
  type: 'BountyCancelled';
  bountyId: string;
  cancellerAddress: string;
  reason: string;
  slot: number;
  txSignature: string;
  timestamp: number;
}

export interface ContributorRegisteredEvent {
  type: 'ContributorRegistered';
  contributorAddress: string;
  githubHandle: string;
  tier: string;
  slot: number;
  txSignature: string;
  timestamp: number;
}

export interface ContributorSlashedEvent {
  type: 'ContributorSlashed';
  contributorAddress: string;
  reason: string;
  slashAmount: bigint;
  slot: number;
  txSignature: string;
  timestamp: number;
}

export type SolFoundryEvent =
  | BountyCreatedEvent
  | BountyCompletedEvent
  | BountyCancelledEvent
  | ContributorRegisteredEvent
  | ContributorSlashedEvent;

// ── Handler implementations ───────────────────────────────────────────────────

export class EventHandlers {
  constructor(private readonly db: Database) {}

  async handle(event: SolFoundryEvent): Promise<void> {
    switch (event.type) {
      case 'BountyCreated':       return this.onBountyCreated(event);
      case 'BountyCompleted':     return this.onBountyCompleted(event);
      case 'BountyCancelled':     return this.onBountyCancelled(event);
      case 'ContributorRegistered': return this.onContributorRegistered(event);
      case 'ContributorSlashed':  return this.onContributorSlashed(event);
      default: {
        const _exhaustive: never = event;
        console.warn('[handler] Unknown event type:', (_exhaustive as SolFoundryEvent).type);
      }
    }
  }

  private async onBountyCreated(event: BountyCreatedEvent): Promise<void> {
    await this.db.upsertBounty({
      bountyId:       event.bountyId,
      issueNumber:    event.issueNumber,
      reward:         event.reward.toString(),
      rewardToken:    event.rewardToken,
      tier:           event.tier,
      creatorAddress: event.creatorAddress,
      status:         'open',
      createdSlot:    event.slot,
      createdAt:      new Date(event.timestamp * 1000).toISOString(),
    });

    await this.db.insertEvent({
      txSignature: event.txSignature,
      eventType:   event.type,
      slot:        event.slot,
      timestamp:   event.timestamp,
      payload:     JSON.stringify(event),
    });

    console.log(`[BountyCreated] #${event.issueNumber} — reward: ${event.reward} ${event.rewardToken}`);
  }

  private async onBountyCompleted(event: BountyCompletedEvent): Promise<void> {
    await this.db.updateBountyStatus(event.bountyId, 'completed', {
      completedSlot:       event.slot,
      completedAt:         new Date(event.timestamp * 1000).toISOString(),
      contributorAddress:  event.contributorAddress,
      prUrl:               event.prUrl,
      rewardPaid:          event.rewardPaid.toString(),
    });

    await this.db.incrementContributorStats(event.contributorAddress, {
      bountiesCompleted: 1,
      totalEarned:       event.rewardPaid,
    });

    await this.db.insertEvent({
      txSignature: event.txSignature,
      eventType:   event.type,
      slot:        event.slot,
      timestamp:   event.timestamp,
      payload:     JSON.stringify(event),
    });

    console.log(`[BountyCompleted] bounty=${event.bountyId} contributor=${event.contributorAddress} prUrl=${event.prUrl}`);
  }

  private async onBountyCancelled(event: BountyCancelledEvent): Promise<void> {
    await this.db.updateBountyStatus(event.bountyId, 'cancelled', {
      cancelledSlot:  event.slot,
      cancelledAt:    new Date(event.timestamp * 1000).toISOString(),
      cancelReason:   event.reason,
    });

    await this.db.insertEvent({
      txSignature: event.txSignature,
      eventType:   event.type,
      slot:        event.slot,
      timestamp:   event.timestamp,
      payload:     JSON.stringify(event),
    });

    console.log(`[BountyCancelled] bounty=${event.bountyId} reason=${event.reason}`);
  }

  private async onContributorRegistered(event: ContributorRegisteredEvent): Promise<void> {
    await this.db.upsertContributor({
      address:      event.contributorAddress,
      githubHandle: event.githubHandle,
      tier:         event.tier,
      status:       'active',
      registeredSlot: event.slot,
      registeredAt:   new Date(event.timestamp * 1000).toISOString(),
    });

    await this.db.insertEvent({
      txSignature: event.txSignature,
      eventType:   event.type,
      slot:        event.slot,
      timestamp:   event.timestamp,
      payload:     JSON.stringify(event),
    });

    console.log(`[ContributorRegistered] @${event.githubHandle} (${event.tier}) — ${event.contributorAddress}`);
  }

  private async onContributorSlashed(event: ContributorSlashedEvent): Promise<void> {
    await this.db.slashContributor(event.contributorAddress, {
      slashAmount: event.rewardPaid ?? event.slashAmount,
      reason:      event.reason,
      slashedSlot: event.slot,
      slashedAt:   new Date(event.timestamp * 1000).toISOString(),
    });

    await this.db.insertEvent({
      txSignature: event.txSignature,
      eventType:   event.type,
      slot:        event.slot,
      timestamp:   event.timestamp,
      payload:     JSON.stringify(event),
    });

    console.log(`[ContributorSlashed] ${event.contributorAddress} — ${event.reason}`);
  }
}
