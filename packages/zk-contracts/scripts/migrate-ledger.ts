/**
 * One-shot migration of the file-backed ledger into MongoDB.
 *
 * Reads the append-only journal from LEDGER_DIR and the claims projection out
 * of the encrypted private state, then writes both to Mongo. Must run inside
 * the zk-contracts container: the claims index is sealed with a key that lives
 * on the private-state volume.
 *
 *   docker compose exec zk-contracts npx tsx scripts/migrate-ledger.ts
 *
 * Idempotent. Journal entries are keyed on their tx hash, which is 32 random
 * bytes, so re-running matches the same rows rather than duplicating them.
 */

import fs from 'fs';
import path from 'path';
import { CONFIG } from '../src/config';
import { PrivateStateStore } from '../src/privateState';
import { claims, counters, ensureLedgerIndexes, ledgerEvents, closeClient } from '../src/mongo';
import type { ClaimIndexEntry } from '../src/ledger';

interface FileEvent {
  type: 'FARM_REGISTERED' | 'CLAIM_SUBMITTED' | 'CLAIM_VERIFIED';
  claim_hash?: string;
  deed_commitment?: string;
  farmer_pk: string;
  payout_eligible?: boolean;
  timestamp: number;
  tx_hash: string;
}

async function main() {
  await ensureLedgerIndexes();

  const journalPath = path.join(CONFIG.ledgerDir, 'journal.jsonl');
  const events: FileEvent[] = fs.existsSync(journalPath)
    ? fs
        .readFileSync(journalPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as FileEvent)
    : [];

  console.log(`→ ${events.length} journal entries`);

  let height = 0;
  let inserted = 0;
  for (const event of events) {
    height += 1;
    // Heights are assigned by journal order, which is the order they were
    // appended in — the same ordering the file gave them.
    const result = await ledgerEvents().updateOne(
      { txHash: event.tx_hash },
      {
        $setOnInsert: {
          type: event.type,
          claimHash: event.claim_hash,
          deedCommitment: event.deed_commitment,
          farmerPublicKey: event.farmer_pk,
          payoutEligible: event.payout_eligible,
          timestamp: event.timestamp,
          txHash: event.tx_hash,
          height,
        },
      },
      { upsert: true }
    );
    if (result.upsertedCount > 0) inserted += 1;
  }
  await counters().updateOne(
    { _id: 'ledger_height' },
    { $max: { seq: height } },
    { upsert: true }
  );

  const privateState = new PrivateStateStore(CONFIG.privateStateDir);
  const entries = privateState.list<ClaimIndexEntry>('claims-index');
  console.log(`→ ${entries.length} claims in the projection`);

  let claimsWritten = 0;
  for (const entry of entries) {
    const { claimHash, ...rest } = entry;
    await claims().updateOne({ _id: claimHash }, { $set: rest }, { upsert: true });
    claimsWritten += 1;
  }

  console.log(
    `\nMigrated ${inserted} new journal entries (${events.length} seen, ` +
      `height now ${height}) and ${claimsWritten} claims.`
  );
  console.log(`  ledger_events: ${await ledgerEvents().countDocuments()}`);
  console.log(`  claims:        ${await claims().countDocuments()}`);
  await closeClient();
}

main().catch((err) => {
  console.error('migration failed:', err);
  process.exit(1);
});
