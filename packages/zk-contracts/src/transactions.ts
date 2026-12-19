/**
 * The transaction ledger — what the company actually did on-chain.
 *
 * Distinct from `ledger_events`, and the distinction matters. That journal is
 * the *contract's* record: what the circuit wrote, in circuit terms. This one
 * is the *custodian's* record: which transaction we submitted, on whose
 * behalf, what it cost, whether it landed.
 *
 * Because CropIQ signs and pays for everything, this is the accountability
 * trail. If a farmer asks "did you actually file my claim", or an auditor asks
 * "what did you submit and when", the answer has to be a record that exists
 * independently of the chain being reachable. It is append-only for the same
 * reason the claim journal is: a status that can be rewritten is not evidence.
 */

import { Collection } from 'mongodb';
import { getDb } from './mongo';
import { log } from './logger';

export type TransactionKind =
  | 'FARM_REGISTERED'
  | 'CLAIM_SUBMITTED'
  | 'CLAIM_VERIFIED'
  | 'CLAIM_APPROVED'
  | 'CONTRACT_DEPLOYED';

export type TransactionStatus = 'submitted' | 'confirmed' | 'failed';

export interface TransactionRecord {
  _id: string;
  kind: TransactionKind;
  status: TransactionStatus;
  /** The account this was done for. Null for company-level actions such as a
   *  deployment. */
  accountId: string | null;
  /** The farmer's contract identity, never a key. */
  farmerHandle: string | null;
  fieldId: string | null;
  claimHash: string | null;
  /** On-chain transaction id where one exists. In-process proving has none,
   *  and recording a fake one would be worse than recording null. */
  txId: string | null;
  blockHeight: number | null;
  contractAddress: string | null;
  circuit: string | null;
  /** How long proving took, in ms — the honest cost of the privacy. */
  provingMs: number | null;
  /** Why it failed, when it did. */
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function transactions(): Collection<TransactionRecord> {
  return getDb().collection<TransactionRecord>('transactions');
}

export async function ensureTransactionIndexes(): Promise<void> {
  await transactions().createIndex({ createdAt: -1 }, { name: 'recent' });
  await transactions().createIndex({ accountId: 1, createdAt: -1 }, { name: 'by_account' });
  await transactions().createIndex({ claimHash: 1 }, { sparse: true, name: 'by_claim' });
  await transactions().createIndex({ status: 1 }, { name: 'by_status' });
}

export interface RecordInput {
  kind: TransactionKind;
  accountId?: string | null;
  farmerHandle?: string | null;
  fieldId?: string | null;
  claimHash?: string | null;
  txId?: string | null;
  blockHeight?: number | null;
  contractAddress?: string | null;
  circuit?: string | null;
  provingMs?: number | null;
  status?: TransactionStatus;
  error?: string | null;
}

/** Records one transaction. Returns its id so a later status can find it. */
export async function recordTransaction(input: RecordInput): Promise<string> {
  const now = new Date();
  const id = `${input.kind}:${input.claimHash ?? input.fieldId ?? 'na'}:${now.getTime()}`;
  const doc: TransactionRecord = {
    _id: id,
    kind: input.kind,
    status: input.status ?? 'submitted',
    accountId: input.accountId ?? null,
    farmerHandle: input.farmerHandle ?? null,
    fieldId: input.fieldId ?? null,
    claimHash: input.claimHash ?? null,
    txId: input.txId ?? null,
    blockHeight: input.blockHeight ?? null,
    contractAddress: input.contractAddress ?? null,
    circuit: input.circuit ?? null,
    provingMs: input.provingMs ?? null,
    error: input.error ?? null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await transactions().insertOne(doc);
  } catch (err) {
    // The ledger is the accountability trail, but failing to write it must
    // not undo work that already happened on-chain. Log loudly instead.
    log('error', 'could not record transaction', {
      kind: input.kind,
      reason: (err as Error).message,
    });
  }
  return id;
}

export async function markTransaction(
  id: string,
  status: TransactionStatus,
  patch: Partial<Pick<TransactionRecord, 'txId' | 'blockHeight' | 'error'>> = {}
): Promise<void> {
  await transactions()
    .updateOne({ _id: id }, { $set: { status, ...patch, updatedAt: new Date() } })
    .catch((err) => log('error', 'could not update transaction', { id, reason: err.message }));
}

export async function listTransactions(limit = 100): Promise<TransactionRecord[]> {
  return transactions().find().sort({ createdAt: -1 }).limit(limit).toArray();
}

export async function transactionsForAccount(
  accountId: string,
  limit = 50
): Promise<TransactionRecord[]> {
  return transactions()
    .find({ accountId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

export interface TransactionSummary {
  total: number;
  byKind: Record<string, number>;
  byStatus: Record<string, number>;
  onChain: number;
  latest: string | null;
}

/** For the operator view — how much the company has actually done. */
export async function transactionSummary(): Promise<TransactionSummary> {
  const all = await transactions()
    .find({}, { projection: { kind: 1, status: 1, txId: 1, createdAt: 1 } })
    .toArray();
  const byKind: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const t of all) {
    byKind[t.kind] = (byKind[t.kind] ?? 0) + 1;
    byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
  }
  return {
    total: all.length,
    byKind,
    byStatus,
    onChain: all.filter((t) => t.txId).length,
    latest: all.length ? all[0].createdAt.toISOString() : null,
  };
}
