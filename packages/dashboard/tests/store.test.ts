/**
 * Account store contract tests.
 *
 * Skipped unless TEST_MONGODB_URI points at a throwaway server:
 *
 *   TEST_MONGODB_URI=mongodb://localhost:27017 npm test
 *
 * The properties worth pinning down are the ones that are the database's job
 * rather than the application's: unique emails under concurrency, and a field
 * belonging to exactly one farmer.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

const TEST_MONGODB_URI = process.env.TEST_MONGODB_URI?.trim();
const TEST_DB = 'cropiq_test_dashboard';

if (!TEST_MONGODB_URI) {
  describe('account store', () => {
    it('skipped — TEST_MONGODB_URI not set', () => {});
  });
} else {
  process.env.MONGODB_URI = TEST_MONGODB_URI;
  process.env.MONGODB_DB = TEST_DB;

  // Loaded in before() rather than at the top level: this file compiles to
  // CJS, which has no top-level await.
  let store: typeof import('../src/lib/auth/store');
  let db: typeof import('../src/lib/db');

  before(async () => {
    db = await import('../src/lib/db');
    store = await import('../src/lib/auth/store');
  });

  beforeEach(async () => {
    await db.getClient().db(TEST_DB).dropDatabase();
    await db.ensureIndexes();
  });

  after(async () => {
    await db.getClient().db(TEST_DB).dropDatabase();
    await db.getClient().close();
  });

  async function freshAccount(email: string, role: 'farmer' | 'insurer' = 'farmer') {
    return store.createAccount({
      email,
      password: 'harvest2026',
      name: 'Test Farmer',
      role,
      organisation: role === 'insurer' ? 'Test Insure' : undefined,
    });
  }

  describe('account store', () => {
    it('creates an account and finds it by email, case-insensitively', async () => {
      const created = await freshAccount('Ramesh@Example.IN');
      assert.equal(created.email, 'ramesh@example.in');

      const found = await store.findByEmail('  RAMESH@example.in  ');
      assert.ok(found);
      assert.equal(found.id, created.id);
    });

    it('verifies the right password and rejects the wrong one', async () => {
      await freshAccount('pw@example.in');
      const loaded = (await store.findByEmail('pw@example.in'))!;
      assert.equal(store.verifyPassword('harvest2026', loaded), true);
      assert.equal(store.verifyPassword('harvest2027', loaded), false);
    });

    it('never stores the password itself', async () => {
      await freshAccount('secret@example.in');
      const doc = await db.accounts().findOne({ email: 'secret@example.in' });
      assert.ok(!JSON.stringify(doc).includes('harvest2026'));
    });

    it('refuses a duplicate email', async () => {
      await freshAccount('dupe@example.in');
      await assert.rejects(
        () => freshAccount('dupe@example.in'),
        (err: Error) => err instanceof store.DuplicateEmailError
      );
    });

    it('refuses a duplicate email even when both signups race', async () => {
      const results = await Promise.allSettled([
        freshAccount('race@example.in'),
        freshAccount('race@example.in'),
      ]);
      assert.equal(
        results.filter((r) => r.status === 'fulfilled').length,
        1,
        'exactly one signup should win'
      );
      assert.equal(await db.accounts().countDocuments({ email: 'race@example.in' }), 1);
    });

    it('lets many accounts exist with no fields yet', async () => {
      // The partial filter on the fields.fieldId index is what makes this
      // work; without it every field-less account collides on a missing key.
      await freshAccount('nofields1@example.in');
      await freshAccount('nofields2@example.in');
      await freshAccount('nofields3@example.in');
      assert.equal(await db.accounts().countDocuments({}), 3);
    });

    it('onboards insurers on creation and farmers not', async () => {
      const insurer = await freshAccount('insurer@example.in', 'insurer');
      const farmer = await freshAccount('farmer2@example.in', 'farmer');
      assert.equal(insurer.onboarded, true);
      assert.equal(farmer.onboarded, false);
    });

    it('binds fields with their own deed commitments', async () => {
      const account = await freshAccount('fields@example.in');
      await store.addFieldToAccount(account.id, 'FARM-201', 'a'.repeat(64));
      await store.addFieldToAccount(account.id, 'FARM-202', 'b'.repeat(64));

      const loaded = (await store.findById(account.id))!;
      assert.deepEqual(loaded.fieldIds, ['FARM-201', 'FARM-202']);
      assert.equal(loaded.fieldDeeds!['FARM-201'], 'a'.repeat(64));
      assert.equal(loaded.fieldDeeds!['FARM-202'], 'b'.repeat(64));
    });

    it('refuses to bind a field that another account already owns', async () => {
      const first = await freshAccount('owner1@example.in');
      const second = await freshAccount('owner2@example.in');
      await store.addFieldToAccount(first.id, 'FARM-210', 'c'.repeat(64));

      await assert.rejects(
        () => store.addFieldToAccount(second.id, 'FARM-210', 'd'.repeat(64)),
        (err: Error) => err instanceof store.FieldOwnedByAnotherAccountError
      );
      assert.deepEqual((await store.findById(second.id))!.fieldIds, []);
    });

    it('re-binding your own field updates the deed rather than duplicating it', async () => {
      const account = await freshAccount('rebind@example.in');
      await store.addFieldToAccount(account.id, 'FARM-211', 'e'.repeat(64));
      await store.addFieldToAccount(account.id, 'FARM-211', 'f'.repeat(64));

      const loaded = (await store.findById(account.id))!;
      assert.equal(loaded.fieldIds.length, 1);
      assert.equal(loaded.fieldDeeds!['FARM-211'], 'f'.repeat(64));
    });

    it('only the owner can unbind a field', async () => {
      const owner = await freshAccount('unbind1@example.in');
      const other = await freshAccount('unbind2@example.in');
      await store.addFieldToAccount(owner.id, 'FARM-220', 'a'.repeat(64));

      assert.equal(await store.removeFieldFromAccount(other.id, 'FARM-220'), false);
      assert.equal(await store.removeFieldFromAccount(owner.id, 'FARM-220'), true);
      assert.deepEqual((await store.findById(owner.id))!.fieldIds, []);
    });

    it('a released field can be claimed by someone else', async () => {
      const first = await freshAccount('release1@example.in');
      const second = await freshAccount('release2@example.in');
      await store.addFieldToAccount(first.id, 'FARM-221', 'a'.repeat(64));
      await store.removeFieldFromAccount(first.id, 'FARM-221');

      await store.addFieldToAccount(second.id, 'FARM-221', 'b'.repeat(64));
      assert.deepEqual((await store.findById(second.id))!.fieldIds, ['FARM-221']);
    });

    it('unbinding a field takes its documents with it', async () => {
      const account = await freshAccount('docs@example.in');
      await store.addFieldToAccount(account.id, 'FARM-230', 'a'.repeat(64));
      await store.addDocument(account.id, {
        kind: 'land_deed',
        filename: 'deed.pdf',
        sha256: 'a'.repeat(64),
        fieldId: 'FARM-230',
      });
      assert.equal((await store.findById(account.id))!.documents!.length, 1);

      await store.removeFieldFromAccount(account.id, 'FARM-230');
      assert.equal((await store.findById(account.id))!.documents!.length, 0);
    });

    it('deleting an account takes its fields and documents with it', async () => {
      // The cascade Mongo does not have, bought by embedding.
      const account = await freshAccount('cascade@example.in');
      await store.addFieldToAccount(account.id, 'FARM-240', 'a'.repeat(64));
      await store.addDocument(account.id, {
        kind: 'land_deed',
        filename: 'd.pdf',
        sha256: 'a'.repeat(64),
        fieldId: 'FARM-240',
      });

      await db.accounts().deleteOne({ _id: account.id });
      assert.equal(await store.findById(account.id), undefined);
      // And the field is free for someone else to claim.
      const next = await freshAccount('cascade2@example.in');
      await store.addFieldToAccount(next.id, 'FARM-240', 'b'.repeat(64));
      assert.deepEqual((await store.findById(next.id))!.fieldIds, ['FARM-240']);
    });

    it('publicAccount never leaks the hash or salt', async () => {
      const account = await freshAccount('public@example.in');
      const serialised = JSON.stringify(store.publicAccount(account));
      assert.ok(!serialised.includes(account.passwordHash));
      assert.ok(!serialised.includes(account.salt));
      assert.ok(!serialised.includes('passwordHash'));
      assert.ok(!serialised.includes('salt'));
    });

    it('findById tolerates a malformed id instead of throwing', async () => {
      assert.equal(await store.findById('not-a-uuid'), undefined);
      assert.equal(await store.findById(''), undefined);
    });

    it('seeds a farmer and an insurer exactly once', async () => {
      await store.ensureSeedAccounts();
      await store.ensureSeedAccounts();

      assert.equal(await db.accounts().countDocuments({}), 2);

      const farmer = await store.findByEmail('farmer@cropiq.in');
      assert.ok(farmer);
      assert.equal(store.verifyPassword('harvest2026', farmer), true);
      assert.deepEqual(farmer.fieldIds, ['FARM-001', 'FARM-002']);
    });
  });
}
