/**
 * Replays farm registrations into the contract ledger at boot.
 *
 * The contract's ledger — `farmDeedCommitments`, `farmOwnerKeys`,
 * `claimNullifiers` — lives in the prover process's memory and does not
 * survive a restart. The registrations themselves do: they are sealed on the
 * private-state volume. So after a restart the two disagree, and the
 * disagreement is not cosmetic. `submitClaim` opens with
 *
 *     assert(farmDeedCommitments.member(publicFarmId), "farm is not registered")
 *
 * against the *contract* ledger, so a farmer who registered before the last
 * restart has their claim refused by the circuit — correctly, on the state it
 * can see. From the outside it looks like the app forgot them.
 *
 * Replaying is exact rather than approximate. `registerFarm` derives the deed
 * commitment from `landDeedHash()` and the owner key from
 * `farmerSecretKey()`, both witnesses; the farmer's secret is persisted under
 * `identities` and the deed commitment inside the registration itself, so the
 * same inputs produce the same commitments. Anything less would rebuild a
 * ledger that `submitClaim`'s deed check would then reject.
 *
 * This is a consequence of the ledger being in-process. Once the contract is
 * deployed to a node the chain holds this state and none of it is needed —
 * see docs/on-chain-status.md.
 */

import crypto from 'crypto';
import { log } from '../logger';
import { PrivateStateStore } from '../privateState';
import { FarmRegistration } from '../types';
import { claimIdentifier, idFor, ledgerStats, runCircuit, type FarmerPrivateState } from './prover';

function witnessFor(
  privateState: PrivateStateStore,
  farmerAddress: string,
  deedCommitment: string
): FarmerPrivateState | null {
  const stored = privateState.get<{ secret: string }>('identities', farmerAddress);
  // No secret means the identity was never created here, so the owner key
  // cannot be reproduced. Registering with a fresh secret would write a
  // different owner into the ledger and lock the farmer out of their own
  // claim, which is worse than leaving the farm unregistered.
  if (!stored?.secret) return null;
  return {
    secretKey: new Uint8Array(Buffer.from(stored.secret, 'hex')),
    deedHash: new Uint8Array(Buffer.from(deedCommitment, 'hex')),
    lossBps: 0n,
  };
}

export interface RehydrationResult {
  restored: number;
  skipped: number;
  failed: number;
}

export async function rehydrateContractLedger(
  privateState: PrivateStateStore
): Promise<RehydrationResult> {
  const registrations = privateState.list<FarmRegistration>('farms');
  const result: RehydrationResult = { restored: 0, skipped: 0, failed: 0 };
  if (registrations.length === 0) return result;

  for (const registration of registrations) {
    const { fieldId, farmerAddress, deedCommitment } = registration ?? {};
    if (!fieldId || !farmerAddress || !deedCommitment) {
      result.skipped += 1;
      continue;
    }
    const witness = witnessFor(privateState, farmerAddress, deedCommitment);
    if (!witness) {
      log('warn', 'cannot replay registration: no stored identity', { fieldId });
      result.skipped += 1;
      continue;
    }
    try {
      await runCircuit('registerFarm', [idFor(fieldId)], witness);
      result.restored += 1;
    } catch (err) {
      // "farm already registered" is the benign case — the ledger already
      // holds it, which is exactly the state we were trying to reach.
      const message = (err as Error).message ?? '';
      if (/already registered/i.test(message)) {
        result.restored += 1;
      } else {
        log('error', 'registration replay failed', { fieldId, reason: message });
        result.failed += 1;
      }
    }
  }

  const stats = ledgerStats();
  log('info', 'contract ledger rehydrated from sealed registrations', {
    ...result,
    totalFarms: String(stats.totalFarms ?? ''),
  });
  return result;
}

/** The season string a claim was filed under, from when it was filed. */
function seasonAt(timestamp: string): string {
  const at = new Date(timestamp);
  const half = at.getMonth() < 6 ? 'RABI' : 'KHARIF';
  return `${at.getFullYear()}-${half}`;
}

/**
 * Replays eligible claims into the contract ledger.
 *
 * Registrations alone are not enough. `acknowledgeClaim` — the insurer's
 * approval — opens with
 *
 *     assert(claimEligible.member(publicClaimHash), "unknown claim")
 *
 * and `claimEligible` is in-process state like everything else in this ledger.
 * So after a restart an insurer trying to settle a claim filed yesterday is
 * told the claim does not exist, which is both alarming and wrong.
 *
 * The replay is checked rather than assumed. A claim hash is
 * `claimIdentifier(fieldId, season)`, so the season is recomputed from the
 * claim's own timestamp and the resulting hash compared against the stored
 * one; a mismatch means the season guess was wrong and the claim is skipped
 * rather than a different claim being written. The loss witness is set to the
 * insured threshold because the original proof already established the loss
 * met it — this restores state that was proven, it does not create it.
 */
export async function rehydrateClaims(
  privateState: PrivateStateStore,
  claims: Array<{ claimHash: string; fieldId: string; payoutEligible: boolean; timestamp: string }>,
  thresholdBps: number
): Promise<RehydrationResult> {
  const result: RehydrationResult = { restored: 0, skipped: 0, failed: 0 };
  const registrations = new Map(
    privateState.list<FarmRegistration>('farms').map((r) => [r?.fieldId, r])
  );

  for (const claim of claims) {
    if (!claim.payoutEligible) {
      result.skipped += 1;
      continue;
    }
    const registration = registrations.get(claim.fieldId);
    if (!registration?.farmerAddress || !registration.deedCommitment) {
      result.skipped += 1;
      continue;
    }
    const witness = witnessFor(privateState, registration.farmerAddress, registration.deedCommitment);
    if (!witness) {
      result.skipped += 1;
      continue;
    }

    const season = seasonAt(claim.timestamp);
    const expected = Buffer.from(
      claimIdentifier(idFor(claim.fieldId), idFor(season))
    ).toString('hex');
    if (expected !== claim.claimHash) {
      log('warn', 'cannot replay claim: season does not reproduce the hash', {
        claimHash: claim.claimHash,
        season,
      });
      result.skipped += 1;
      continue;
    }

    try {
      await runCircuit(
        'submitClaim',
        [idFor(claim.fieldId), idFor(season)],
        { ...witness, lossBps: BigInt(thresholdBps) },
        claimIdentifier(idFor(claim.fieldId), idFor(season))
      );
      result.restored += 1;
    } catch (err) {
      const message = (err as Error).message ?? '';
      // The nullifier is already spent — the ledger holds this claim, which
      // is the state we wanted.
      if (/already been filed/i.test(message)) {
        result.restored += 1;
      } else {
        log('error', 'claim replay failed', { claimHash: claim.claimHash, reason: message });
        result.failed += 1;
      }
    }
  }

  log('info', 'contract ledger claims rehydrated', { ...result });
  return result;
}

/** Kept alongside the replay so both hash the field id the same way. */
export const fieldIdHash = (fieldId: string): string =>
  crypto.createHash('sha256').update(fieldId).digest('hex');
