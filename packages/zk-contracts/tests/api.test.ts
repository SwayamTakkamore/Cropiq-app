import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { createApiRouter } from '../src/api';
import { Ledger } from '../src/ledger';
import { PrivateStateStore } from '../src/privateState';
import { SatelliteClient } from '../src/satellite';
import { deriveLoss } from '../src/yieldLoss';

const FARMER = 'mn_shield-addr_test1xyz789';
// Identity now comes from an account id established by the session, never
// from a value the caller supplies — see custody.ts.
const ACCOUNT = 'acct_test_farmer_0000000001';
const OTHER_ACCOUNT = 'acct_test_farmer_0000000002';
// The claim gate needs a date. Today's satellite record is what the seeded
// drought scenario produces, so a recent date is the one under test.
const CALAMITY_DATE = new Date().toISOString().slice(0, 10);
const DEED_COMMITMENT = crypto.createHash('sha256').update('deed-bytes-stay-on-device').digest('hex');

// FARM-001 is in drought: NDVI far below threshold, NDMI negative.
const DROUGHT = { ndvi: { mean: 0.18 }, evi: { mean: 0.14 }, ndmi: { mean: -0.16 } };
// FARM-002 is healthy: a claim for it must fail the circuit's own assert.
const HEALTHY = { ndvi: { mean: 0.71 }, evi: { mean: 0.55 }, ndmi: { mean: 0.22 } };

const TEST_MONGODB_URI = process.env.TEST_MONGODB_URI?.trim() || 'mongodb://localhost:27017';
const TEST_DB = 'cropiq_test_zk';

describe('CropIQ ZK claim API', () => {
  let app: express.Express;
  let stubSatellite: http.Server;
  let stateDir: string;

  before(async () => {
    const stub = express();
    stub.get('/fields', (_req, res) => {
      res.json([
        { field_id: 'FARM-001', name: 'North Plot', crop: 'wheat' },
        { field_id: 'FARM-002', name: 'South Block', crop: 'wheat' },
      ]);
    });
    stub.get('/latest/:id', (req, res) => {
      res.json(req.params.id === 'FARM-001' ? DROUGHT : HEALTHY);
    });
    await new Promise<void>((resolve) => {
      stubSatellite = stub.listen(0, resolve);
    });
    const port = (stubSatellite.address() as { port: number }).port;

    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zk-state-'));

    // The ledger lives in MongoDB now. A throwaway database per run keeps the
    // journal assertions meaningful without touching anything real.
    process.env.MONGODB_URI = TEST_MONGODB_URI;
    process.env.MONGODB_DB = TEST_DB;
    const mongo = await import('../src/mongo');
    await mongo.getClient().db(TEST_DB).dropDatabase();

    const privateState = new PrivateStateStore(stateDir);
    const ledger = new Ledger();
    await ledger.init();
    const satellite = new SatelliteClient(`http://127.0.0.1:${port}`);

    app = express();
    app.use(express.json());
    app.use('/api', createApiRouter({ satellite, privateState, ledger }));
  });

  after(async () => {
    stubSatellite?.close();
    const mongo = await import('../src/mongo');
    await mongo.getClient().db(TEST_DB).dropDatabase();
    await mongo.closeClient();
  });

  // ── loss derivation: indices → the number the circuit judges ─────────────
  it('derives high loss from drought indices and low loss from healthy ones', () => {
    const drought = deriveLoss({ ndvi: 0.18, evi: 0.14, ndmi: -0.16 }, 'wheat');
    const healthy = deriveLoss({ ndvi: 0.71, evi: 0.55, ndmi: 0.22 }, 'wheat');
    assert.ok(drought.lossBps > 3000, `drought loss ${drought.lossBps} should exceed 3000 bps`);
    assert.ok(healthy.lossBps < 3000, `healthy loss ${healthy.lossBps} should be under 3000 bps`);
    assert.match(drought.explanation.join(' '), /NDMI/);
  });

  it('reports a real compiled ZK toolchain', async () => {
    const res = await request(app).get('/api/zk/status');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.circuits, ['registerFarm', 'submitClaim', 'acknowledgeClaim']);
    // Real compiled artifacts, not placeholders.
    assert.ok(res.body.proverKeyBytes > 100_000, 'prover key should be megabytes');
    assert.ok(res.body.verifierKeyBytes > 100, 'verifier key should be present');
  });

  it('rejects a malformed deed commitment at the boundary', async () => {
    const res = await request(app)
      .post('/api/register-farm')
      .send({ fieldId: 'FARM-001', accountId: ACCOUNT, deedCommitment: 'nothex' });
    assert.equal(res.status, 422);
  });

  it('registers a farm through the registerFarm circuit', async () => {
    const res = await request(app)
      .post('/api/register-farm')
      .send({ fieldId: 'FARM-001', accountId: ACCOUNT, deedCommitment: DEED_COMMITMENT });
    assert.equal(res.status, 200);
    assert.equal(res.body.deedCommitment, DEED_COMMITMENT);
    assert.equal(res.body.zk.circuit, 'registerFarm');
    assert.ok(Number(res.body.zk.ledgerSummary.totalFarms) >= 1);
  });

  it('rejects duplicate registration', async () => {
    const res = await request(app)
      .post('/api/register-farm')
      .send({ fieldId: 'FARM-001', accountId: ACCOUNT, deedCommitment: DEED_COMMITMENT });
    assert.equal(res.status, 409);
  });

  it('previews a claim without proving or writing anything', async () => {
    const res = await request(app).get('/api/claim-preview/FARM-001');
    assert.equal(res.status, 200);
    assert.equal(res.body.meetsThreshold, true);
    assert.ok(res.body.indices.ndmi < 0);
    assert.match(res.body.claimHash, /^[0-9a-f]{64}$/);
  });

  it('blocks a claim for an unregistered farm', async () => {
    await request(app).get('/api/policies/FARM-002');
    const res = await request(app)
      .post('/api/submit-claim')
      .send({ fieldId: 'FARM-002', policyId: 'POL-FARM-002', accountId: ACCOUNT, calamityDate: CALAMITY_DATE });
    assert.equal(res.status, 412);
  });

  it('proves an eligible claim and verifies it with exactly three keys', async () => {
    const submit = await request(app)
      .post('/api/submit-claim')
      .send({ fieldId: 'FARM-001', policyId: 'POL-FARM-001', accountId: ACCOUNT, calamityDate: CALAMITY_DATE });
    assert.equal(submit.status, 200);
    assert.equal(submit.body.payoutEligible, true);
    assert.equal(submit.body.zk.circuit, 'submitClaim');
    // Eligibility read back out of the contract's own ledger.
    assert.equal(submit.body.zk.ledgerSummary.claimEligible, true);
    assert.ok(Number(submit.body.zk.ledgerSummary.nullifiersSpent) >= 1);

    const verify = await request(app).get(`/api/verify/${submit.body.claimHash}`);
    assert.equal(verify.status, 200);
    assert.deepEqual(Object.keys(verify.body).sort(), ['payout_eligible', 'timestamp', 'verified']);
    assert.equal(verify.body.payout_eligible, true);
  });

  it('rejects a second claim for the same farm and season via the nullifier', async () => {
    const res = await request(app)
      .post('/api/submit-claim')
      .send({ fieldId: 'FARM-001', policyId: 'POL-FARM-001', accountId: ACCOUNT, calamityDate: CALAMITY_DATE });
    assert.equal(res.status, 422);
    assert.equal(res.body.constraintFailure, true);
    assert.match(res.body.error, /already been filed/i);
  });

  it('refuses a healthy field — the circuit assert fails and nothing is recorded', async () => {
    const owner = 'mn_shield-addr_owner2abc';
    await request(app)
      .post('/api/register-farm')
      .send({ fieldId: 'FARM-002', accountId: OTHER_ACCOUNT, deedCommitment: DEED_COMMITMENT });
    const before = (await request(app).get('/api/claims')).body.length;

    const res = await request(app)
      .post('/api/submit-claim')
      .send({ fieldId: 'FARM-002', policyId: 'POL-FARM-002', accountId: OTHER_ACCOUNT, calamityDate: CALAMITY_DATE });
    assert.equal(res.status, 422);
    assert.equal(res.body.constraintFailure, true);
    assert.match(res.body.error, /below the insured threshold/i);

    const after = (await request(app).get('/api/claims')).body.length;
    assert.equal(after, before);
  });

  it('rejects a claim filed by an account that does not own the field', async () => {
    // FARM-002 was registered to OTHER_ACCOUNT above. A third account must not
    // be able to claim on it — and crucially there is no address parameter to
    // spoof any more, so naming the owner is not an option either.
    const res = await request(app)
      .post('/api/submit-claim')
      .send({
        fieldId: 'FARM-002',
        policyId: 'POL-FARM-002',
        accountId: 'acct_test_intruder_000000009',
        calamityDate: CALAMITY_DATE,
      });
    assert.equal(res.status, 403);
    // Worded for the farmer who reads it, not for the log.
    assert.match(res.body.error, /registered to someone else/i);
    assert.match(res.body.error, /contact us/i);
  });

  it('approves a claim through the acknowledgeClaim circuit, once', async () => {
    const claims = (await request(app).get('/api/claims')).body;
    const eligible = claims.find((c: { payoutEligible: boolean }) => c.payoutEligible);
    assert.ok(eligible, 'expected an eligible claim from the earlier submission');

    const approve = await request(app).post(`/api/claim/${eligible.claimHash}/approve`);
    assert.equal(approve.status, 200);
    assert.equal(approve.body.approved, true);
    assert.equal(approve.body.zk.circuit, 'acknowledgeClaim');
    assert.ok(approve.body.txHash);

    // The circuit asserts against its own ledger, so a second approval of the
    // same claim cannot succeed however often it is asked for — this is what
    // stops one claim being paid twice.
    const again = await request(app).post(`/api/claim/${eligible.claimHash}/approve`);
    assert.equal(again.status, 409);
    assert.equal(again.body.constraintFailure, true);
    assert.match(again.body.error, /already acknowledged/i);

    // Approval must survive being read back. The journal-wins rule used to
    // force anything that was not exactly VERIFIED back to VERIFIED, which
    // quietly undid every settlement on the next read.
    const listed = (await request(app).get('/api/claims')).body.find(
      (c: { claimHash: string }) => c.claimHash === eligible.claimHash
    );
    assert.equal(listed.verificationStatus, 'APPROVED');
    const reread = await request(app).get(`/api/claim/${eligible.claimHash}`);
    assert.equal(reread.body.verificationStatus, 'APPROVED');

    // And it lands on the transaction ledger as its own record.
    const mongo = await import('../src/mongo');
    const approved = await mongo
      .getClient()
      .db(TEST_DB)
      .collection('transactions')
      .findOne({ kind: 'CLAIM_APPROVED', claimHash: eligible.claimHash });
    assert.ok(approved, 'approval should be recorded as a transaction');
    assert.equal(approved!.circuit, 'acknowledgeClaim');
  });

  it('refuses to approve a claim the ledger has never seen', async () => {
    const res = await request(app).post(`/api/claim/${'b'.repeat(64)}/approve`);
    assert.equal(res.status, 404);
    assert.equal((await request(app).post('/api/claim/not-a-hash/approve')).status, 422);
  });

  it('shows a farmer only their own claims', async () => {
    // The farmer's claim history read the whole ledger, so every farmer was
    // shown every other farmer's claims — their field ids, dates and
    // outcomes. The identity is derived from the account id here, never taken
    // from the caller, so naming somebody else's account is not a way in.
    const all = (await request(app).get('/api/claims')).body;
    assert.ok(all.length > 0, 'expected claims from the earlier submissions');

    const mine = await request(app).get(`/api/claims/account/${ACCOUNT}`);
    assert.equal(mine.status, 200);
    assert.ok(mine.body.length > 0, 'this account filed a claim earlier');
    assert.ok(
      mine.body.every((c: { fieldId: string }) => c.fieldId === 'FARM-001'),
      'only this account\'s own field should appear'
    );

    // A different account sees none of them.
    const theirs = await request(app).get(`/api/claims/account/${OTHER_ACCOUNT}`);
    assert.equal(theirs.status, 200);
    const mineHashes = new Set(mine.body.map((c: { claimHash: string }) => c.claimHash));
    assert.ok(
      theirs.body.every((c: { claimHash: string }) => !mineHashes.has(c.claimHash)),
      'one account must never see another account\'s claims'
    );

    // An account that has never filed anything gets an empty list, not the
    // whole ledger.
    const stranger = await request(app).get('/api/claims/account/acct_never_filed_anything');
    assert.deepEqual(stranger.body, []);
  });

  it('rejects unknown and malformed claim references', async () => {
    assert.equal((await request(app).get('/api/verify/not-a-hash')).status, 422);
    assert.equal((await request(app).get(`/api/verify/${'a'.repeat(64)}`)).status, 404);
  });

  it('keeps only PUBLIC-class values in the ledger journal', async () => {
    const mongo = await import('../src/mongo');
    const events = await mongo.ledgerEvents().find().toArray();
    assert.ok(events.length > 0, 'expected the journal to have entries');
    const journal = JSON.stringify(events);
    assert.doesNotMatch(journal, /ndvi|ndmi|lossBps|signature/i);
    assert.match(journal, /claimHash/);
  });

  it('assigns every journal entry a distinct, monotonic height', async () => {
    const mongo = await import('../src/mongo');
    const heights = (await mongo.ledgerEvents().find().sort({ height: 1 }).toArray()).map(
      (e) => e.height
    );
    assert.deepEqual(heights, [...new Set(heights)], 'heights must be unique');
    assert.deepEqual(heights, [...heights].sort((a, b) => a - b));
  });

  it('records a verification as a new event rather than editing the old one', async () => {
    // Append-only is the claim being made to an insurer: the journal has to
    // stay replayable, so a status change is another entry.
    const mongo = await import('../src/mongo');
    const verifications = await mongo.ledgerEvents().find({ type: 'CLAIM_VERIFIED' }).toArray();
    assert.ok(verifications.length > 0);
    const submissions = await mongo.ledgerEvents().find({ type: 'CLAIM_SUBMITTED' }).toArray();
    assert.ok(submissions.length > 0, 'the original submission is still there');
  });

  it('encrypts private state at rest', () => {
    const raw = fs.readFileSync(path.join(stateDir, 'farms', 'FARM-001.enc'));
    assert.equal(raw.includes(Buffer.from(FARMER)), false);
    assert.equal(raw.includes(Buffer.from(DEED_COMMITMENT)), false);
  });
});
