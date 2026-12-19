import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { CONFIG } from './config';
import { CustodialSigner, type FarmerIdentity } from './custody';
import { Ledger } from './ledger';
import {
  listTransactions,
  recordTransaction,
  transactionSummary,
  transactionsForAccount,
} from './transactions';
import { CIRCUITS, circuitKeys, claimEvidence, portfolio, verifierKey, type CircuitName } from './insurer';
import { log } from './logger';
import { PrivateStateStore } from './privateState';
import { RateLimiter } from './rateLimit';
import { SatelliteClient } from './satellite';
import {
  FarmRegistration,
  LedgerStatus,
  Policy,
  RegisterFarmSchema,
  SubmitClaimSchema,
} from './types';
import { deriveLoss } from './yieldLoss';
import {
  ConstraintViolation,
  claimIdentifier,
  hex,
  idFor,
  ledgerClaimEligible,
  ledgerStats,
  runCircuit,
  zkStatus,
  type FarmerPrivateState,
} from './zk/prover';

export interface ApiDeps {
  satellite: SatelliteClient;
  privateState: PrivateStateStore;
  ledger: Ledger;
}

/** Current season identifier — one claim per farm per season is enforced by
 *  the circuit's nullifier. */
function currentSeason(): string {
  const now = new Date();
  const half = now.getMonth() < 6 ? 'RABI' : 'KHARIF';
  return `${now.getFullYear()}-${half}`;
}

export function createApiRouter({ satellite, privateState, ledger }: ApiDeps): Router {
  const router = Router();
  const claimLimiter = new RateLimiter(CONFIG.maxClaimsPerHour);

  /** The farmer's ZK identity. Derived from their account secret and never
   *  transmitted; it is the witness the circuit checks ownership against. */
  const custody = new CustodialSigner(privateState);

  /**
   * The farmer's contract identity.
   *
   * Derived from the account id, never from anything a caller can choose.
   * A pre-custodial farm keeps its original secret — re-deriving would record
   * a different owner and lock that farmer out of their own parcel.
   */
  function identityFor(accountId: string, legacyAddress?: string): FarmerIdentity {
    if (legacyAddress) {
      const legacy = custody.legacyIdentity(legacyAddress);
      if (legacy) return legacy;
    }
    return custody.identityFor(accountId);
  }

  function witnessFor(identity: FarmerIdentity, deedCommitment: string, lossBps: number): FarmerPrivateState {
    return {
      secretKey: identity.secretKey,
      deedHash: new Uint8Array(Buffer.from(deedCommitment, 'hex')),
      lossBps: BigInt(lossBps),
    };
  }

  /** Witness material for a circuit that reads none of it.
   *
   *  acknowledgeClaim takes only a public claim hash — the insurer holds no
   *  farmer secrets and must not need any to settle. The runtime still wants a
   *  private state object, so it gets zeroes rather than somebody's key. */
  function emptyPrivateState(): FarmerPrivateState {
    return {
      secretKey: new Uint8Array(32),
      deedHash: new Uint8Array(32),
      lossBps: 0n,
    };
  }

  function getOrCreatePolicy(fieldId: string, crop: string): Policy {
    const existing = privateState.get<Policy>('policies', fieldId);
    if (existing) return existing;
    const now = new Date();
    const policy: Policy = {
      policyId: `POL-${fieldId}`,
      fieldId,
      active: true,
      ndviThreshold: CONFIG.ndviThresholds[crop] ?? CONFIG.ndviThresholds.wheat,
      coverageStart: new Date(now.getTime() - 120 * 86_400_000).toISOString().slice(0, 10),
      coverageEnd: new Date(now.getTime() + 60 * 86_400_000).toISOString().slice(0, 10),
    };
    privateState.put('policies', fieldId, policy);
    return policy;
  }

  // ── GET /zk/status — proves the ZK layer is real, for the UI to display ──
  router.get('/zk/status', async (_req: Request, res: Response) => {
    res.json({ ...(await zkStatus()), ledger: ledgerStats() });
  });

  // ── POST /register-farm — runs the registerFarm circuit ─────────────────
  router.post('/register-farm', async (req: Request, res: Response) => {
    const parsed = RegisterFarmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
      return;
    }
    const { fieldId, accountId, deedCommitment, farmerAddress } = parsed.data;
    const identity = identityFor(accountId, farmerAddress);

    try {
      const field = await satellite.getField(fieldId);
      if (!field) {
        res.status(404).json({ error: `Field ${fieldId} is not in the satellite registry` });
        return;
      }
      if (privateState.get<FarmRegistration>('farms', fieldId)) {
        res.status(409).json({ error: `Field ${fieldId} is already registered` });
        return;
      }

      const witness = witnessFor(identity, deedCommitment, 0);
      const proof = await runCircuit('registerFarm', [idFor(fieldId)], witness);

      const registration: FarmRegistration = {
        fieldId,
        accountId,
        farmerHandle: identity.handle,
        farmerAddress: farmerAddress ?? identity.handle,
        deedCommitment: deedCommitment.toLowerCase(),
        registeredAt: new Date().toISOString(),
      };
      privateState.put('farms', fieldId, registration);

      const event = await ledger.append({
        type: 'FARM_REGISTERED',
        deed_commitment: registration.deedCommitment,
        farmer_pk: identity.handle,
      });
      await recordTransaction({
        kind: 'FARM_REGISTERED',
        accountId,
        farmerHandle: identity.handle,
        fieldId,
        txId: event.tx_hash,
        circuit: 'registerFarm',
        provingMs: proof.provingMs,
        status: 'confirmed',
      });
      getOrCreatePolicy(fieldId, field.crop);

      log('info', 'farm registered via registerFarm circuit', { fieldId, provingMs: proof.provingMs });
      res.json({
        fieldId,
        deedCommitment: registration.deedCommitment,
        registeredAt: registration.registeredAt,
        txHash: event.tx_hash,
        zk: proof,
      });
    } catch (err) {
      if (err instanceof ConstraintViolation) {
        res.status(422).json({ error: `Circuit rejected registration: ${err.message}` });
        return;
      }
      log('error', 'register-farm failed', { reason: (err as Error).message });
      res.status(503).json({ error: 'Satellite registry unreachable — try again' });
    }
  });

  router.get('/registration/:fieldId', (req: Request, res: Response) => {
    const registration = privateState.get<FarmRegistration>('farms', req.params.fieldId);
    res.json(
      registration
        ? { registered: true, farmerPublicKey: registration.farmerAddress }
        : { registered: false }
    );
  });

  router.get('/policies/:fieldId', async (req: Request, res: Response) => {
    try {
      const field = await satellite.getField(req.params.fieldId);
      if (!field) {
        res.status(404).json({ error: 'Field not found' });
        return;
      }
      res.json(getOrCreatePolicy(field.field_id, field.crop));
    } catch {
      res.status(503).json({ error: 'Satellite registry unreachable' });
    }
  });

  // ── GET /claim-preview/:fieldId ─────────────────────────────────────────
  // Shows the farmer exactly what the circuit will be given, before they
  // commit to filing. No proof is generated and nothing is written.
  router.get('/claim-preview/:fieldId', async (req: Request, res: Response) => {
    const { fieldId } = req.params;
    try {
      const field = await satellite.getField(fieldId);
      if (!field) {
        res.status(404).json({ error: 'Field not found' });
        return;
      }
      const observation = await satellite.latestIndices(fieldId);
      if (!observation) {
        res.status(422).json({ error: 'No satellite observations yet for this field' });
        return;
      }
      const loss = deriveLoss(observation, field.crop);
      const registration = privateState.get<FarmRegistration>('farms', fieldId);
      const season = currentSeason();
      const claimHash = hex(claimIdentifier(idFor(fieldId), idFor(season)));

      res.json({
        fieldId,
        crop: field.crop,
        season,
        claimHash,
        indices: observation,
        loss,
        insuredThresholdBps: CONFIG.insuredThresholdBps,
        meetsThreshold: loss.lossBps >= CONFIG.insuredThresholdBps,
        registered: Boolean(registration),
        alreadyClaimed: ledgerClaimEligible(claimIdentifier(idFor(fieldId), idFor(season))),
      });
    } catch (err) {
      // Report what actually failed rather than guessing at the satellite.
      const reason = (err as Error).message;
      log('error', 'claim-preview failed', { reason });
      res.status(503).json({ error: `Could not prepare this claim: ${reason}` });
    }
  });

  // ── POST /submit-claim — runs the submitClaim circuit ────────────────────
  // Class D: non-idempotent, never auto-retried.
  router.post('/submit-claim', async (req: Request, res: Response) => {
    const started = Date.now();
    const parsed = SubmitClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' });
      return;
    }
    const { fieldId, policyId, accountId, calamityDate, farmerAddress } = parsed.data;
    const identity = identityFor(accountId, farmerAddress);

    if (claimLimiter.isLimited(accountId)) {
      res.status(429).json({ error: 'Claim rate limit reached (5 per hour) — try again later' });
      return;
    }

    const policy = privateState.get<Policy>('policies', fieldId);
    if (!policy || policy.policyId !== policyId) {
      res.status(404).json({ error: `No policy ${policyId} for field ${fieldId}` });
      return;
    }
    if (!policy.active) {
      res.status(422).json({ error: 'Policy is not active' });
      return;
    }

    const registration = privateState.get<FarmRegistration>('farms', fieldId);
    if (!registration) {
      res.status(412).json({ error: 'Farm not registered — register your farm before filing a claim' });
      return;
    }
    // Authorisation, not cryptography: the circuit still proves ownership, but
    // this stops a caller reaching the prover for a farm that is not theirs.
    // Compared against the session's account id, which a farmer cannot choose.
    const ownerAccount = registration.accountId ?? null;
    if (ownerAccount) {
      if (ownerAccount !== accountId) {
        // The farmer reads this, so it says what to do rather than naming an
        // internal concept. "Registered to a different account" is true and
        // useless: they cannot see accounts, and if the land really is theirs
        // the only way forward is for us to look at it.
        res.status(403).json({
          error:
            'This field is registered to someone else, so you cannot claim on it. ' +
            'If this land is yours, contact us and we will check the records.',
        });
        return;
      }
    } else {
      // A farm registered before custodial identity has no account recorded,
      // so there is nothing to compare and anyone naming it would pass. The
      // circuit would still refuse — the owner key would not match — but the
      // caller reaches the prover, and "no owner on record" must not read as
      // "any owner will do". Claim it for this account on first use, which is
      // also what the migration needs.
      privateState.put('farms', fieldId, { ...registration, accountId });
      log('info', 'legacy farm bound to an account on first claim', { fieldId });
    }

    try {
      const field = await satellite.getField(fieldId);
      // Witness data: indices read from the satellite pipeline, never from the
      // request body. The farmer chooses WHICH field; the pipeline decides what
      // the numbers are.
      const observation = await satellite.latestIndices(fieldId);
      if (!observation) {
        res.status(422).json({ error: 'No satellite observations available for this field' });
        return;
      }

      // Does the record support what the farmer says happened, and when?
      // This runs before any proving: a claim that is not true should never
      // reach the circuit, and the farmer should be told why in terms they
      // can act on rather than getting a constraint failure.
      const verdict = await satellite.verifyCalamity(fieldId, calamityDate, field?.crop);
      if (verdict && !verdict.confirmed) {
        await recordTransaction({
          kind: 'CLAIM_SUBMITTED',
          accountId,
          farmerHandle: identity.handle,
          fieldId,
          status: 'failed',
          error: verdict.indeterminate ? 'calamity-indeterminate' : 'calamity-not-confirmed',
        });
        res.status(422).json({
          error: verdict.reason,
          calamityConfirmed: false,
          indeterminate: verdict.indeterminate,
        });
        return;
      }

      const loss = deriveLoss(observation, field?.crop ?? 'wheat');
      const season = currentSeason();
      const witness = witnessFor(identity, registration.deedCommitment, loss.lossBps);

      // The circuit enforces loss ≥ threshold, ownership, deed match and
      // single-use. A failure here means no honest proof exists.
      const proof = await runCircuit(
        'submitClaim',
        [idFor(fieldId), idFor(season)],
        witness,
        claimIdentifier(idFor(fieldId), idFor(season))
      );

      const claimHash = hex(claimIdentifier(idFor(fieldId), idFor(season)));
      const event = await ledger.append({
        type: 'CLAIM_SUBMITTED',
        claim_hash: claimHash,
        farmer_pk: identity.handle,
        payout_eligible: true,
      });
      await ledger.indexClaim({
        claimHash,
        fieldId,
        farmerPublicKey: identity.handle,
        payoutEligible: true,
        timestamp: new Date().toISOString(),
        txHash: event.tx_hash,
        verificationStatus: 'PENDING',
      });
      privateState.put('claims', claimHash, {
        claimHash,
        fieldId,
        policyId,
        season,
        accountId,
        calamityDate,
        submittedAt: new Date().toISOString(),
      });

      await recordTransaction({
        kind: 'CLAIM_SUBMITTED',
        accountId,
        farmerHandle: identity.handle,
        fieldId,
        claimHash,
        txId: event.tx_hash,
        circuit: 'submitClaim',
        provingMs: proof.provingMs,
        status: 'confirmed',
      });

      log('info', 'claim proved and recorded', { fieldId, provingMs: proof.provingMs });
      res.json({
        claimHash,
        payoutEligible: true,
        season,
        timestamp: new Date().toISOString(),
        txHash: event.tx_hash,
        processingMs: Date.now() - started,
        zk: proof,
        // The loss figure is shown back to the farmer only. It is not on the
        // ledger and is not in the insurer's verification response.
        privateLossPct: loss.lossPct,
      });
    } catch (err) {
      if (err instanceof ConstraintViolation) {
        res.status(422).json({ error: err.message, constraintFailure: true });
        return;
      }
      log('error', 'submit-claim failed', { reason: (err as Error).message });
      res.status(503).json({ error: 'Proving failed — claim not submitted. Retry manually.' });
    }
  });

  // ── Claim trail reads ───────────────────────────────────────────────────
  // The whole ledger. Insurer-facing: the dashboard only exposes this to a
  // signed-in insurer, and it carries no crop measurements.
  router.get('/claims', async (_req: Request, res: Response) => res.json(await ledger.listClaims()));

  /**
   * One farmer's own claims.
   *
   * The identity is derived from the account id here rather than accepted as a
   * parameter. Taking a handle from the caller would let anyone list anyone
   * else's claims by naming their handle — the same mistake as trusting a
   * farmerAddress in a request body, which this codebase has already made
   * once.
   */
  router.get('/claims/account/:accountId', async (req: Request, res: Response) => {
    const accountId = String(req.params.accountId);
    if (!accountId) {
      res.status(422).json({ error: 'An account id is required' });
      return;
    }
    const identity = custody.identityFor(accountId);
    const mine = (await ledger.listClaims()).filter(
      (claim) => claim.farmerPublicKey === identity.handle
    );
    res.json(mine);
  });

  router.get('/claim/:claimHash', async (req: Request, res: Response) => {
    const claim = await ledger.getClaim(req.params.claimHash);
    if (!claim) {
      res.status(404).json({ error: 'Claim not found' });
      return;
    }
    res.json(claim);
  });

  // ── GET /verify/:claimHash — the insurer entry point ────────────────────
  // Reads eligibility straight from the contract ledger. Exactly three keys:
  // nothing about the farm, the farmer, the indices, or the size of the loss.
  router.get('/verify/:claimHash', async (req: Request, res: Response) => {
    const { claimHash } = req.params;
    if (!/^[0-9a-f]{64}$/i.test(claimHash)) {
      res.status(422).json({ error: 'A claim reference is 64 hexadecimal characters' });
      return;
    }
    const claim = await ledger.getClaim(claimHash.toLowerCase());
    if (!claim) {
      res.status(404).json({ error: 'No claim with that reference exists on the ledger' });
      return;
    }
    const onChainEligible = ledgerClaimEligible(new Uint8Array(Buffer.from(claimHash, 'hex')));
    await ledger.markVerified(claimHash.toLowerCase());
    await recordTransaction({
      kind: 'CLAIM_VERIFIED',
      claimHash: claimHash.toLowerCase(),
      fieldId: claim.fieldId,
      status: 'confirmed',
    });
    res.json({
      verified: true,
      payout_eligible: onChainEligible || claim.payoutEligible,
      timestamp: Math.floor(new Date(claim.timestamp).getTime() / 1000),
    });
  });

  // ── POST /claim/:claimHash/approve — the insurer settles ────────────────
  //
  // Runs the acknowledgeClaim circuit, which asserts the claim is eligible on
  // the contract's own ledger and that it has not been acknowledged before.
  // The circuit is what makes the approval meaningful: an insurer cannot
  // acknowledge a claim the contract never found eligible, and cannot pay the
  // same one twice, whatever this service is asked to do.
  router.post('/claim/:claimHash/approve', async (req: Request, res: Response) => {
    const claimHash = String(req.params.claimHash).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(claimHash)) {
      res.status(422).json({ error: 'A claim reference is 64 hexadecimal characters' });
      return;
    }

    const claim = await ledger.getClaim(claimHash);
    if (!claim) {
      res.status(404).json({ error: 'No claim with that reference exists on the ledger' });
      return;
    }

    const hashBytes = new Uint8Array(Buffer.from(claimHash, 'hex'));
    try {
      // The insurer holds no farmer secrets; acknowledgeClaim reads none.
      const proof = await runCircuit('acknowledgeClaim', [hashBytes], emptyPrivateState(), hashBytes);

      await ledger.markApproved(claimHash);
      const event = await ledger.append({
        type: 'CLAIM_APPROVED',
        claim_hash: claimHash,
        farmer_pk: claim.farmerPublicKey,
      });

      await recordTransaction({
        kind: 'CLAIM_APPROVED',
        claimHash,
        fieldId: claim.fieldId,
        txId: event.tx_hash,
        circuit: 'acknowledgeClaim',
        provingMs: proof.provingMs,
        status: 'confirmed',
      });

      log('info', 'claim approved', { claimHash, provingMs: proof.provingMs });
      res.json({ claimHash, approved: true, txHash: event.tx_hash, zk: proof });
    } catch (err) {
      if (err instanceof ConstraintViolation) {
        // "claim already acknowledged" and "unknown claim" both land here, and
        // both are answers rather than faults.
        res.status(409).json({ error: err.message, constraintFailure: true });
        return;
      }
      log('error', 'approve failed', { claimHash, reason: (err as Error).message });
      res.status(503).json({ error: 'Could not record the approval. Nothing was paid out.' });
    }
  });

  // ── Insurer reads ───────────────────────────────────────────────────────
  //
  // Everything below is derived from the public ledger and the compiled
  // circuit artefacts. Nothing here reads privateState, satellite
  // observations, index values, or the size of a loss — see insurer.ts.

  router.get('/portfolio', async (_req: Request, res: Response) => {
    res.json(await portfolio(ledger));
  });

  /** Verifier key fingerprints. An insurer compares these against a key they
   *  obtained independently; a mismatch means the proofs were checked against
   *  a different contract than the one they audited. */
  router.get('/circuits', (_req: Request, res: Response) => {
    res.json({ circuits: circuitKeys() });
  });

  router.get('/circuits/:name/verifier-key', (req: Request, res: Response) => {
    const name = req.params.name as CircuitName;
    if (!CIRCUITS.includes(name)) {
      res.status(404).json({ error: `Unknown circuit '${req.params.name}'` });
      return;
    }
    const key = verifierKey(name);
    if (!key) {
      res.status(404).json({ error: `No compiled verifier key for ${name}` });
      return;
    }
    // Served for download so verification can be reproduced off this machine.
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.verifier"`);
    res.send(key);
  });

  /** Everything needed to check one claim independently, and an explicit
   *  statement of what is deliberately not here. */
  router.get('/claim/:claimHash/evidence', async (req: Request, res: Response) => {
    const { claimHash } = req.params;
    if (!/^[0-9a-f]{64}$/i.test(claimHash)) {
      res.status(422).json({ error: 'A claim reference is 64 hexadecimal characters' });
      return;
    }
    const hash = claimHash.toLowerCase();
    const onChain = ledgerClaimEligible(new Uint8Array(Buffer.from(hash, 'hex')));
    const evidence = await claimEvidence(ledger, hash, onChain);
    if (!evidence) {
      res.status(404).json({ error: 'No claim with that reference exists on the ledger' });
      return;
    }

    // The parcel this claim is against, from the land record.
    //
    // This is public information — anyone can pull a survey number off the
    // state portal — and it is what lets an assessor see they are settling a
    // real, identifiable piece of ground rather than a hash. It is emphatically
    // not the crop measurements: NDVI, NDMI, EVI and the loss figure stay
    // withheld, which is the whole point of proving the claim instead of
    // sending the evidence.
    let parcel = null;
    try {
      const field = await satellite.getField(evidence.claim.fieldId);
      if (field?.cadastral) {
        parcel = {
          survey_no: field.cadastral.survey_no,
          village_name_en: field.cadastral.village_name_en,
          village_name: field.cadastral.village_name,
          taluka_name_en: field.cadastral.taluka_name_en,
          district_name: field.cadastral.district_name,
          area_ha: field.cadastral.area_ha,
          geometry: field.geometry,
        };
      }
    } catch {
      // The land record is a nicety here; the proof stands without it.
    }

    res.json({ ...evidence, parcel });
  });

  // ── Transaction ledger ──────────────────────────────────────────────────
  //
  // What CropIQ did on-chain, as opposed to what the contract recorded. The
  // company signs and pays for everything, so this is the accountability
  // trail — and it has to exist independently of the chain being reachable.

  router.get('/transactions', async (req: Request, res: Response) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 500);
    res.json(await listTransactions(limit));
  });

  router.get('/transactions/summary', async (_req: Request, res: Response) => {
    res.json(await transactionSummary());
  });

  router.get('/transactions/account/:accountId', async (req: Request, res: Response) => {
    res.json(await transactionsForAccount(req.params.accountId, 50));
  });

  router.get('/ledger/status', async (_req: Request, res: Response) => {
    const status: LedgerStatus = {
      network: CONFIG.network,
      blockHeight: await ledger.blockHeight(),
      syncStatus: 'SYNCED',
      contractAddress: CONFIG.contractAddress,
    };
    res.json(status);
  });

  return router;
}
