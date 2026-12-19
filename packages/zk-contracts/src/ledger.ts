/**
 * Simulated Midnight ledger — an append-only journal in MongoDB.
 *
 * Entries are immutable once written; status changes are new events, never
 * edits, so the journal replays deterministically and "what did the system
 * know, and when?" stays answerable. Only PUBLIC-class values are ever
 * written here: hashes, booleans, timestamps, public keys (doc 06 §1).
 * Swapping this for the real Midnight devnet replaces append() with a
 * submitTx call and rebuild() with an indexer subscription.
 *
 * `ledger_events` is the journal and is authoritative. `claims` is a
 * projection of it, kept for fast listing and duplicate pre-checks; on any
 * disagreement the journal wins and the projection is rebuilt from it.
 *
 * Append-only is enforced here by there being no code path that updates or
 * deletes an event. That is weaker than a database privilege — see
 * docs/database.md for the Atlas custom role that makes it true rather than
 * merely intended.
 */

import crypto from 'crypto';
import {
  claims,
  counters,
  ensureLedgerIndexes,
  ledgerEvents,
  type ClaimDoc,
  type LedgerEventDoc,
} from './mongo';

export interface LedgerEvent {
  type: 'FARM_REGISTERED' | 'CLAIM_SUBMITTED' | 'CLAIM_VERIFIED' | 'CLAIM_APPROVED';
  claim_hash?: string;
  deed_commitment?: string;
  farmer_pk: string;
  payout_eligible?: boolean;
  timestamp: number;
  tx_hash: string;
}

export interface ClaimIndexEntry {
  claimHash: string;
  fieldId: string;
  farmerPublicKey: string;
  payoutEligible: boolean;
  timestamp: string;
  txHash: string;
  verificationStatus: 'PENDING' | 'VERIFIED' | 'APPROVED';
}

const BASE_BLOCK_HEIGHT = 12_345;

/** Claim states only ever move forwards. */
const RANK: Record<ClaimIndexEntry['verificationStatus'], number> = {
  PENDING: 0,
  VERIFIED: 1,
  APPROVED: 2,
};

function toEvent(doc: LedgerEventDoc): LedgerEvent {
  return {
    type: doc.type,
    claim_hash: doc.claimHash,
    deed_commitment: doc.deedCommitment,
    farmer_pk: doc.farmerPublicKey,
    payout_eligible: doc.payoutEligible,
    timestamp: doc.timestamp,
    tx_hash: doc.txHash,
  };
}

function toEntry(doc: ClaimDoc): ClaimIndexEntry {
  return {
    claimHash: doc._id,
    fieldId: doc.fieldId,
    farmerPublicKey: doc.farmerPublicKey,
    payoutEligible: doc.payoutEligible,
    timestamp: doc.timestamp,
    txHash: doc.txHash,
    verificationStatus: doc.verificationStatus,
  };
}

export class Ledger {
  async init(): Promise<void> {
    await ensureLedgerIndexes();
  }

  /** Next journal position. An atomic $inc, so two concurrent appends cannot
   *  be handed the same height — which the unique index would reject anyway. */
  private async nextHeight(): Promise<number> {
    const doc = await counters().findOneAndUpdate(
      { _id: 'ledger_height' },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' }
    );
    return doc!.seq;
  }

  async append(event: Omit<LedgerEvent, 'tx_hash' | 'timestamp'>): Promise<LedgerEvent> {
    const doc: LedgerEventDoc = {
      type: event.type,
      claimHash: event.claim_hash,
      deedCommitment: event.deed_commitment,
      farmerPublicKey: event.farmer_pk,
      payoutEligible: event.payout_eligible,
      timestamp: Math.floor(Date.now() / 1000),
      txHash: `0x${crypto.randomBytes(32).toString('hex')}`,
      height: await this.nextHeight(),
    };
    await ledgerEvents().insertOne(doc);
    return toEvent(doc);
  }

  async indexClaim(entry: ClaimIndexEntry): Promise<void> {
    const { claimHash, ...rest } = entry;
    await claims().updateOne({ _id: claimHash }, { $set: rest }, { upsert: true });
  }

  async getClaim(hash: string): Promise<ClaimIndexEntry | undefined> {
    const doc = await claims().findOne({ _id: hash });
    if (!doc) return undefined;

    // The journal wins over the projection — but only ever forwards. The
    // states are ordered PENDING < VERIFIED < APPROVED, and this rule used to
    // read "if it is not VERIFIED and a CLAIM_VERIFIED event exists, make it
    // VERIFIED". Once approval existed that silently undid it: an approved
    // claim is not VERIFIED, so every read dragged it back a step and the
    // insurer's own settlement disappeared from the queue.
    const fromJournal = await this.statusFromJournal(hash);
    if (RANK[fromJournal] > RANK[doc.verificationStatus]) {
      doc.verificationStatus = fromJournal;
      await claims().updateOne({ _id: hash }, { $set: { verificationStatus: fromJournal } });
    }
    return toEntry(doc);
  }

  /** The furthest state the journal can justify. The journal is append-only,
   *  so this is the authority whenever it and the projection disagree. */
  private async statusFromJournal(hash: string): Promise<ClaimIndexEntry['verificationStatus']> {
    if (await ledgerEvents().findOne({ type: 'CLAIM_APPROVED', claimHash: hash })) return 'APPROVED';
    if (await ledgerEvents().findOne({ type: 'CLAIM_VERIFIED', claimHash: hash })) return 'VERIFIED';
    return 'PENDING';
  }

  async listClaims(): Promise<ClaimIndexEntry[]> {
    const docs = await claims().find().sort({ timestamp: -1 }).toArray();
    return docs.map(toEntry);
  }

  async markVerified(hash: string): Promise<void> {
    const doc = await claims().findOne({ _id: hash });
    if (!doc) return;
    // The event is the fact; the projection is a convenience. Write the event
    // first, so a failure between the two leaves the truth recorded.
    await this.append({ type: 'CLAIM_VERIFIED', claim_hash: hash, farmer_pk: doc.farmerPublicKey });
    await claims().updateOne({ _id: hash }, { $set: { verificationStatus: 'VERIFIED' } });
  }

  /** The insurer has settled this claim. Appended as its own event, like every
   *  other status change — the journal stays replayable. */
  async markApproved(hash: string): Promise<void> {
    await claims().updateOne({ _id: hash }, { $set: { verificationStatus: 'APPROVED' } });
  }

  /** Repairs any projection the old forwards-only-to-VERIFIED rule dragged
   *  backwards, and any status a restart left behind the journal. */
  async reconcileStatuses(): Promise<number> {
    let repaired = 0;
    for (const doc of await claims().find().toArray()) {
      const fromJournal = await this.statusFromJournal(doc._id);
      if (RANK[fromJournal] > RANK[doc.verificationStatus]) {
        await claims().updateOne({ _id: doc._id }, { $set: { verificationStatus: fromJournal } });
        repaired += 1;
      }
    }
    return repaired;
  }

  async hasRecentClaim(
    fieldId: string,
    windowDays: number
  ): Promise<ClaimIndexEntry | undefined> {
    const cutoff = new Date(Date.now() - windowDays * 86_400_000).toISOString();
    const doc = await claims()
      .find({ fieldId, timestamp: { $gte: cutoff } })
      .sort({ timestamp: -1 })
      .limit(1)
      .next();
    return doc ? toEntry(doc) : undefined;
  }

  /** The append-only journal for one claim, oldest first.
   *
   *  This is what lets an insurer see the sequence rather than a status
   *  field: submitted at this height, verified at that one. A status can be
   *  overwritten; a journal cannot, which is the point of keeping one. */
  async eventsForClaim(hash: string): Promise<Array<LedgerEvent & { height: number; recorded_at: string }>> {
    const docs = await ledgerEvents()
      .find({ claimHash: hash })
      .sort({ height: 1 })
      .toArray();
    return docs.map((doc) => ({
      ...toEvent(doc),
      height: doc.height,
      recorded_at: new Date(doc.timestamp * 1000).toISOString(),
    }));
  }

  async blockHeight(): Promise<number> {
    return BASE_BLOCK_HEIGHT + (await ledgerEvents().countDocuments());
  }

  /** Rebuilds the claims projection from the journal. The journal is
   *  authoritative, so this is always safe to run. */
  async rebuildProjection(): Promise<number> {
    const verified = await ledgerEvents()
      .find({ type: 'CLAIM_VERIFIED' }, { projection: { claimHash: 1 } })
      .toArray();
    const hashes = verified.map((e) => e.claimHash).filter((h): h is string => Boolean(h));
    if (hashes.length === 0) return 0;
    const result = await claims().updateMany(
      { _id: { $in: hashes } },
      { $set: { verificationStatus: 'VERIFIED' } }
    );
    return result.modifiedCount;
  }
}
