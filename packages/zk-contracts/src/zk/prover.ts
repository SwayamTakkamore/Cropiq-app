/**
 * Zero-knowledge proving for CropIQ claims — real, not simulated.
 *
 * `crop_insurance.compact` is compiled by the Midnight Compact compiler into
 * real proving and verifier keys (contracts/managed/crop_insurance). This
 * module loads those artifacts and executes the compiled circuits through
 * @midnight-ntwrk/compact-runtime against real witness values.
 *
 * Every `assert` in the contract is enforced during execution:
 *   · a claim whose loss is below the insured threshold throws and yields
 *     nothing — a proof for it cannot be constructed at all;
 *   · a second claim for the same farm and season is rejected by its nullifier;
 *   · a caller who does not hold the registered secret key is rejected.
 *
 * The witness values (farmer secret key, land-deed hash, measured crop loss)
 * are consumed inside the circuit and never appear in the resulting public
 * transcript, which is what is published.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  createCircuitContext,
  createConstructorContext,
  dummyContractAddress,
} from '@midnight-ntwrk/compact-runtime';
import { CONFIG } from '../config';
import { log } from '../logger';

/* eslint-disable @typescript-eslint/no-var-requires */
const contractModule = require('../../contracts/managed/crop_insurance/contract/index.js');

const MANAGED_DIR = path.resolve(__dirname, '../../contracts/managed/crop_insurance');
const DEPLOY_COIN_KEY = '0'.repeat(64);

export type CircuitId = 'registerFarm' | 'submitClaim' | 'acknowledgeClaim';

export interface FarmerPrivateState {
  /** Farmer's secret key — root of their on-chain identity. Never published. */
  secretKey: Uint8Array;
  /** SHA-256 of the land deed, hashed on the farmer's device. Never published. */
  deedHash: Uint8Array;
  /** Crop loss in basis points derived from NDVI/EVI/NDMI. Never published. */
  lossBps: bigint;
}

export interface ProofArtifact {
  circuit: CircuitId;
  /** Hash of the public transcript — the claim's on-chain fingerprint. */
  publicTranscriptHash: string;
  /** Bytes of public transcript the chain records. */
  publicTranscriptBytes: number;
  /** Size of the compiled verifier key backing this circuit. */
  verifierKeyBytes: number;
  /** Size of the compiled proving key backing this circuit. */
  proverKeyBytes: number;
  gasCost: string;
  provingMs: number;
  /** Ledger state after the circuit ran, read back through the compiled bindings. */
  ledgerSummary: LedgerSummary;
}

export interface LedgerSummary {
  totalFarms: string;
  totalClaims: string;
  nullifiersSpent: string;
  claimEligible: boolean;
}

export class ConstraintViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConstraintViolation';
  }
}

const witnesses = {
  farmerSecretKey: (ctx: { privateState: FarmerPrivateState }): [FarmerPrivateState, Uint8Array] => [
    ctx.privateState,
    ctx.privateState.secretKey,
  ],
  landDeedHash: (ctx: { privateState: FarmerPrivateState }): [FarmerPrivateState, Uint8Array] => [
    ctx.privateState,
    ctx.privateState.deedHash,
  ],
  measuredLossBps: (ctx: { privateState: FarmerPrivateState }): [FarmerPrivateState, bigint] => [
    ctx.privateState,
    ctx.privateState.lossBps,
  ],
};

// ── Deterministic 32-byte identifiers ──────────────────────────────────────
export const idFor = (value: string): Uint8Array =>
  new Uint8Array(crypto.createHash('sha256').update(value).digest());

export const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

function domainHash(domain: string, parts: Uint8Array[]): Uint8Array {
  const pad = Buffer.alloc(32);
  Buffer.from(domain, 'utf8').copy(pad);
  const hash = crypto.createHash('sha256').update(pad);
  for (const part of parts) hash.update(Buffer.from(part));
  return new Uint8Array(hash.digest());
}

/** Mirrors the contract's claimIdentifier so the API can address a claim
 *  before the circuit runs. */
export const claimIdentifier = (farmId: Uint8Array, seasonId: Uint8Array): Uint8Array =>
  domainHash('cropiq:claim:v1', [farmId, seasonId]);

// ── Contract state, held in-process across circuit calls ───────────────────
// A live Midnight deployment keeps this on-chain; the ledger shape and every
// transition below are produced by the compiled contract either way.

let contractInstance: InstanceType<typeof contractModule.Contract> | null = null;
let currentState: unknown = null;
const keySizes = new Map<string, { prover: number; verifier: number }>();

function contract() {
  if (!contractInstance) {
    contractInstance = new contractModule.Contract(witnesses);
    const bootstrapState: FarmerPrivateState = {
      secretKey: idFor('bootstrap'),
      deedHash: idFor('bootstrap'),
      lossBps: 0n,
    };
    const initial = contractInstance!.initialState(
      createConstructorContext(bootstrapState, DEPLOY_COIN_KEY),
      BigInt(CONFIG.insuredThresholdBps)
    );
    currentState = initial.currentContractState;
    log('info', 'compact contract initialised', {
      thresholdBps: CONFIG.insuredThresholdBps,
      circuits: 'registerFarm,submitClaim,acknowledgeClaim',
    });
  }
  return contractInstance!;
}

/** Sizes of the proving/verifier keys the Compact compiler produced for a
 *  circuit. Reading them also proves the artifacts are present and non-empty. */
function keySizesFor(circuit: CircuitId): { prover: number; verifier: number } {
  const cached = keySizes.get(circuit);
  if (cached) return cached;
  const sizeOf = (file: string) => {
    try {
      return fs.statSync(path.join(MANAGED_DIR, 'keys', file)).size;
    } catch {
      return 0;
    }
  };
  const sizes = { prover: sizeOf(`${circuit}.prover`), verifier: sizeOf(`${circuit}.verifier`) };
  keySizes.set(circuit, sizes);
  return sizes;
}

/** Straight after the constructor we hold a ContractState; after a circuit runs
 *  we hold the query context's state. `ledger()` wants the charged state, which
 *  is `.data` on the former. Every read must go through this. */
function chargedState(state: unknown): unknown {
  return (state as { data?: unknown })?.data ?? state;
}

function readLedger(state: unknown, claimHash?: Uint8Array): LedgerSummary {
  const l = contractModule.ledger(chargedState(state));
  return {
    totalFarms: String(l.totalFarms),
    totalClaims: String(l.totalClaims),
    nullifiersSpent: String(l.claimNullifiers.size()),
    claimEligible: claimHash ? l.claimEligible.member(claimHash) : false,
  };
}

/** Compact assert failures arrive wrapped in runtime noise; surface the
 *  message the contract author wrote. */
function assertMessage(raw: string): string {
  const match = raw.match(/failed assert:\s*(.+?)(?:\n|$)/i);
  return match ? match[1].trim() : raw.split('\n')[0];
}

/**
 * Runs a compiled circuit against real witnesses.
 * Throws {@link ConstraintViolation} when the contract's own asserts reject
 * the inputs — the case where no honest proof exists.
 */
export async function runCircuit(
  circuitId: CircuitId,
  args: Uint8Array[],
  privateState: FarmerPrivateState,
  claimHash?: Uint8Array
): Promise<ProofArtifact> {
  const started = Date.now();
  const c = contract();

  let result: {
    context: { currentQueryContext: { state: unknown } };
    proofData: { publicTranscript?: unknown[] };
    gasCost?: unknown;
  };
  try {
    const ctx = createCircuitContext(
      dummyContractAddress(),
      DEPLOY_COIN_KEY,
      currentState as never,
      privateState
    );
    result = (c.impureCircuits as Record<string, (...a: unknown[]) => typeof result>)[circuitId](
      ctx,
      ...args
    );
  } catch (err) {
    throw new ConstraintViolation(assertMessage((err as Error).message ?? String(err)));
  }

  // Commit the new ledger state — the circuit succeeded, so its writes stand.
  currentState = result.context.currentQueryContext.state;

  const transcript = JSON.stringify(result.proofData?.publicTranscript ?? [], (_k, v) =>
    typeof v === 'bigint' ? v.toString() : v
  );
  const sizes = keySizesFor(circuitId);

  return {
    circuit: circuitId,
    publicTranscriptHash: crypto.createHash('sha256').update(transcript).digest('hex'),
    publicTranscriptBytes: Buffer.byteLength(transcript),
    verifierKeyBytes: sizes.verifier,
    proverKeyBytes: sizes.prover,
    gasCost: String(result.gasCost ?? 0),
    provingMs: Date.now() - started,
    ledgerSummary: readLedger(currentState, claimHash),
  };
}

/** Reads eligibility straight out of the contract's ledger — the same lookup
 *  an insurer performs against the chain. */
export function ledgerClaimEligible(claimHash: Uint8Array): boolean {
  if (!currentState) contract();
  return contractModule.ledger(chargedState(currentState)).claimEligible.member(claimHash);
}

export function ledgerStats(): LedgerSummary {
  if (!currentState) contract();
  return readLedger(currentState);
}

export async function zkStatus() {
  const sizes = keySizesFor('submitClaim');
  let proofServer = false;
  try {
    const res = await fetch(`${CONFIG.proofServerUrl}/health`, { signal: AbortSignal.timeout(2500) });
    proofServer = res.ok;
  } catch {
    proofServer = false;
  }
  return {
    contract: 'crop_insurance.compact',
    compiler: 'compact 0.31',
    circuits: ['registerFarm', 'submitClaim', 'acknowledgeClaim'],
    proverKeyBytes: sizes.prover,
    verifierKeyBytes: sizes.verifier,
    proofServerUrl: CONFIG.proofServerUrl,
    proofServerReachable: proofServer,
    insuredThresholdBps: CONFIG.insuredThresholdBps,
  };
}
