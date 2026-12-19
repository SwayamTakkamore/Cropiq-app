/**
 * MongoDB client for the ledger.
 *
 * One client per process. The connection is opened lazily so the service can
 * still boot and report health while the database is briefly unreachable —
 * the failure then surfaces on the request that needs it, with a message
 * naming the database rather than a generic 500.
 */

import { MongoClient, type Collection, type Db } from 'mongodb';

export interface LedgerEventDoc {
  type: 'FARM_REGISTERED' | 'CLAIM_SUBMITTED' | 'CLAIM_VERIFIED' | 'CLAIM_APPROVED';
  claimHash?: string;
  deedCommitment?: string;
  farmerPublicKey: string;
  payoutEligible?: boolean;
  timestamp: number;
  txHash: string;
  /** Monotonic position in the journal. Assigned from a counter document so
   *  two concurrent appends cannot share a height. */
  height: number;
}

export interface ClaimDoc {
  _id: string;
  fieldId: string;
  farmerPublicKey: string;
  payoutEligible: boolean;
  timestamp: string;
  txHash: string;
  verificationStatus: 'PENDING' | 'VERIFIED' | 'APPROVED';
}

export function mongoUri(): string {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error(
      'MONGODB_URI is not set. The ledger lives in MongoDB — copy .env.example ' +
        'to .env and fill it in.'
    );
  }
  return uri;
}

export function databaseName(): string {
  return process.env.MONGODB_DB?.trim() || 'cropiq';
}

let client: MongoClient | undefined;

export function getClient(): MongoClient {
  client ??= new MongoClient(mongoUri(), {
    serverSelectionTimeoutMS: Number(process.env.MONGODB_TIMEOUT_MS ?? 10_000),
    retryWrites: true,
  });
  return client;
}

export function getDb(): Db {
  return getClient().db(databaseName());
}

export function ledgerEvents(): Collection<LedgerEventDoc> {
  return getDb().collection<LedgerEventDoc>('ledger_events');
}

export function claims(): Collection<ClaimDoc> {
  return getDb().collection<ClaimDoc>('claims');
}

export function counters(): Collection<{ _id: string; seq: number }> {
  return getDb().collection<{ _id: string; seq: number }>('counters');
}

export async function ensureLedgerIndexes(): Promise<void> {
  // Height is the journal's ordering and its identity. Unique means a
  // duplicated append is rejected rather than quietly creating two events
  // that claim the same position.
  await ledgerEvents().createIndex({ height: 1 }, { unique: true, name: 'height_unique' });
  await ledgerEvents().createIndex({ claimHash: 1 }, { name: 'claim_hash' });
  await ledgerEvents().createIndex({ farmerPublicKey: 1 }, { name: 'farmer' });
  await claims().createIndex({ farmerPublicKey: 1 }, { name: 'farmer' });
  await claims().createIndex({ fieldId: 1, timestamp: -1 }, { name: 'field_recent' });
}

export async function closeClient(): Promise<void> {
  await client?.close();
  client = undefined;
}
