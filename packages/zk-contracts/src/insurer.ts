/**
 * What an insurer is allowed to see.
 *
 * The product's claim is that verification discloses whether a claim
 * qualifies and nothing else. That is easy to state and easy to erode one
 * convenient field at a time, so the boundary is drawn here explicitly rather
 * than left to whoever writes the next endpoint.
 *
 * Everything in this module is derived from the **public ledger** and from the
 * compiled circuit artefacts. None of it touches privateState, satellite
 * observations, index values, or the size of a loss. A portfolio view is
 * aggregate; a claim view is the claim's own public record plus the material
 * needed to check the proof independently.
 *
 * The one genuine judgement call: a claim carries `fieldId` and
 * `farmerPublicKey` on the ledger already, because a claim has to be about
 * something and signed by someone. Those are surfaced. Nothing is added.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { ClaimIndexEntry, Ledger } from './ledger';

const KEYS_DIR = process.env.VERIFIER_KEYS_DIR
  ?? path.join(process.cwd(), 'contracts/managed/crop_insurance/keys');

export const CIRCUITS = ['registerFarm', 'submitClaim', 'acknowledgeClaim'] as const;
export type CircuitName = (typeof CIRCUITS)[number];

export interface CircuitKey {
  circuit: CircuitName;
  /** SHA-256 of the verifier key. This is what an insurer compares against a
   *  key they obtained independently — if it differs, the proofs were checked
   *  against a different contract than the one they audited. */
  verifierKeySha256: string | null;
  verifierKeyBytes: number | null;
  available: boolean;
}

function keyPath(circuit: CircuitName): string {
  return path.join(KEYS_DIR, `${circuit}.verifier`);
}

export function circuitKeys(): CircuitKey[] {
  return CIRCUITS.map((circuit) => {
    try {
      const bytes = fs.readFileSync(keyPath(circuit));
      return {
        circuit,
        verifierKeySha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        verifierKeyBytes: bytes.length,
        available: true,
      };
    } catch {
      return { circuit, verifierKeySha256: null, verifierKeyBytes: null, available: false };
    }
  });
}

export function verifierKey(circuit: CircuitName): Buffer | null {
  try {
    return fs.readFileSync(keyPath(circuit));
  } catch {
    return null;
  }
}

export interface Portfolio {
  claims: {
    total: number;
    eligible: number;
    declined: number;
    verified: number;
    pending: number;
  };
  eligibilityRate: number;
  verificationRate: number;
  farmers: number;
  fields: number;
  byMonth: Array<{ month: string; total: number; eligible: number; verified: number }>;
  latestClaim: string | null;
}

/**
 * Aggregate over every claim on the ledger.
 *
 * Counts only. An insurer needs to know their exposure and how the book is
 * moving; none of that requires a single farmer's crop measurements.
 */
export async function portfolio(ledger: Ledger): Promise<Portfolio> {
  const claims = await ledger.listClaims();

  const eligible = claims.filter((c) => c.payoutEligible).length;
  const verified = claims.filter((c) => c.verificationStatus === 'VERIFIED').length;

  const months = new Map<string, { total: number; eligible: number; verified: number }>();
  for (const claim of claims) {
    const month = String(claim.timestamp).slice(0, 7);
    const row = months.get(month) ?? { total: 0, eligible: 0, verified: 0 };
    row.total += 1;
    if (claim.payoutEligible) row.eligible += 1;
    if (claim.verificationStatus === 'VERIFIED') row.verified += 1;
    months.set(month, row);
  }

  return {
    claims: {
      total: claims.length,
      eligible,
      declined: claims.length - eligible,
      verified,
      pending: claims.length - verified,
    },
    // Rates are reported as 0 for an empty book rather than NaN, which renders
    // as "NaN%" and looks like a bug in the product rather than an empty one.
    eligibilityRate: claims.length ? round(eligible / claims.length) : 0,
    verificationRate: claims.length ? round(verified / claims.length) : 0,
    farmers: new Set(claims.map((c) => c.farmerPublicKey)).size,
    fields: new Set(claims.map((c) => c.fieldId)).size,
    byMonth: [...months.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, row]) => ({ month, ...row })),
    latestClaim: claims.length ? String(claims[0].timestamp) : null,
  };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface ClaimEvidence {
  claim: ClaimIndexEntry;
  /** Read live from the contract's own ledger ADT. */
  onChainEligible: boolean;
  /** From the persisted journal projection. */
  ledgerEligible: boolean;
  /** What an insurer should act on, and why the two can differ.
   *
   *  The contract's ledger lives in the prover process's memory and does not
   *  survive a restart; the journal in MongoDB does. So a claim proved before
   *  the last restart reads false on-chain and true in the journal. That is a
   *  deployment property, not a verdict about the claim, and hiding it behind
   *  an `||` would leave an insurer unable to tell the two cases apart. */
  effectiveEligible: boolean;
  stateNote: string | null;
  circuit: CircuitKey;
  /** The append-only journal for this claim: what was recorded and when. */
  journal: Array<{ type: string; height: number; txHash: string; at: string }>;
  /** Stated explicitly so the boundary is visible in the product, not just in
   *  a design document. */
  disclosed: string[];
  withheld: string[];
}

export async function claimEvidence(
  ledger: Ledger,
  claimHash: string,
  onChainEligible: boolean
): Promise<ClaimEvidence | null> {
  const claim = await ledger.getClaim(claimHash);
  if (!claim) return null;

  const events = await ledger.eventsForClaim(claimHash);
  const submitKey = circuitKeys().find((k) => k.circuit === 'submitClaim')!;

  const stateMismatch = claim.payoutEligible && !onChainEligible;

  return {
    claim,
    onChainEligible,
    ledgerEligible: claim.payoutEligible,
    effectiveEligible: onChainEligible || claim.payoutEligible,
    stateNote: stateMismatch
      ? 'The contract ledger was reset since this claim was proved, so its on-chain flag '
        + 'reads false. The append-only journal below still records the proof and its '
        + 'verification, and is what this verdict rests on.'
      : null,
    circuit: submitKey,
    journal: events.map((e) => ({
      type: e.type,
      height: e.height,
      txHash: e.tx_hash,
      at: e.recorded_at,
    })),
    disclosed: [
      'Whether the claim qualifies for payout',
      'The claim reference and its position on the ledger',
      'The field the claim is about, and the public key that signed it',
      'When it was submitted and when it was verified',
      'The verifier key the proof was checked against',
    ],
    withheld: [
      'The size of the crop loss',
      'NDVI, EVI and NDMI values for the field',
      "The farmer's identity, name and location",
      'The land deed and its contents',
      'Policy terms and sum insured',
    ],
  };
}
