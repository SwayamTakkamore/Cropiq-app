import { z } from 'zod';

// ── Zod schemas: every API boundary is validated (doc 03 §1) ────────────────

const hex64 = z.string().regex(/^[0-9a-f]{64}$/i, 'must be a 64-char hex commitment');
const address = z.string().min(8).max(256);
const fieldId = z.string().regex(/^[A-Z0-9-]{3,32}$/, 'invalid field id');

// `accountId` replaces the old `farmerAddress`, and the difference is a
// security property rather than a rename. An address was a public value a
// caller supplied; the server looked up that farmer's secret and proved with
// it, so anyone who could read a registration endpoint could file a claim as
// its owner. An account id is established by the dashboard's session and is
// never taken from a farmer-facing request body.
export const RegisterFarmSchema = z.object({
  fieldId,
  accountId: z.string().min(8).max(128),
  /** SHA-256 commitment of the deed, computed on the farmer's device.
   *  The deed bytes themselves are RESTRICTED and never transmitted. */
  deedCommitment: hex64,
  /** Optional: legacy callers that still hold a wallet address. Used only to
   *  find a pre-custodial identity so those farms keep working. */
  farmerAddress: address.optional(),
});

export const SubmitClaimSchema = z.object({
  fieldId,
  policyId: z.string().min(3).max(64),
  accountId: z.string().min(8).max(128),
  /** The date the farmer says their crop failed. The satellite record for the
   *  fortnight before it decides whether the claim is true. */
  calamityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the date as YYYY-MM-DD'),
  farmerAddress: address.optional(),
});

export type RegisterFarmRequest = z.infer<typeof RegisterFarmSchema>;
export type SubmitClaimRequest = z.infer<typeof SubmitClaimSchema>;

// ── Response shapes ─────────────────────────────────────────────────────────

export interface RegisterFarmResponse {
  fieldId: string;
  deedCommitment: string;
  registeredAt: string;
  txHash: string;
}

export interface SubmitClaimResponse {
  claimHash: string;
  payoutEligible: boolean;
  timestamp: string;
  txHash: string;
  proofSize: number;
  observationsUsed: number;
  processingMs: number;
}

export interface Policy {
  policyId: string;
  fieldId: string;
  active: boolean;
  ndviThreshold: number;
  coverageStart: string;
  coverageEnd: string;
}

export interface FarmRegistration {
  fieldId: string;
  /** The account this farm belongs to. Authorisation compares against this,
   *  never against a value from the request. Optional so farms registered
   *  before custodial identity keep working. */
  accountId?: string;
  /** The farmer's contract identity, derived and never a key. */
  farmerHandle?: string;
  farmerAddress: string;
  deedCommitment: string;
  registeredAt: string;
}

export interface LedgerStatus {
  network: string;
  blockHeight: number;
  syncStatus: string;
  contractAddress: string;
}
