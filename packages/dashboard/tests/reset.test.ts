/**
 * Password reset contract tests.
 *
 * Skipped unless TEST_MONGODB_URI is set. No email is sent — the store layer
 * is where the security properties live, and it takes the code as an argument.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

const TEST_MONGODB_URI = process.env.TEST_MONGODB_URI?.trim();
const TEST_DB = 'cropiq_test_reset';

if (!TEST_MONGODB_URI) {
  describe('password reset', () => {
    it('skipped — TEST_MONGODB_URI not set', () => {});
  });
} else {
  process.env.MONGODB_URI = TEST_MONGODB_URI;
  process.env.MONGODB_DB = TEST_DB;
  process.env.SESSION_SECRET = 'test-secret-at-least-thirty-two-characters-long';

  let store: typeof import('../src/lib/auth/store');
  let otp: typeof import('../src/lib/auth/otp');
  let db: typeof import('../src/lib/db');

  before(async () => {
    db = await import('../src/lib/db');
    store = await import('../src/lib/auth/store');
    otp = await import('../src/lib/auth/otp');
  });

  beforeEach(async () => {
    await db.getClient().db(TEST_DB).dropDatabase();
    await db.ensureIndexes();
    await store.createAccount({
      email: 'reset@example.in',
      password: 'original-password',
      name: 'Reset Tester',
      role: 'farmer',
    });
  });

  after(async () => {
    await db.getClient().db(TEST_DB).dropDatabase();
    await db.getClient().close();
  });

  /** Removes the cooldown so a test can issue a second code immediately. */
  async function clearCooldown(email: string) {
    await db
      .accounts()
      .updateOne({ email }, { $set: { 'passwordReset.sentAt': new Date(0) } });
  }

  async function resetTo(newPassword: string) {
    const code = otp.generateCode();
    await store.startPasswordReset('reset@example.in', code);
    const outcome = await store.verifyResetCode('reset@example.in', code);
    assert.ok(outcome.ok);
    await store.completePasswordReset(outcome.accountId, outcome.salt, newPassword);
  }

  describe('password reset', () => {
    it('completes the happy path and the new password works', async () => {
      await resetTo('brand-new-password');
      const account = (await store.findByEmail('reset@example.in'))!;
      assert.equal(store.verifyPassword('brand-new-password', account), true);
      assert.equal(store.verifyPassword('original-password', account), false);
    });

    it('never stores the code itself', async () => {
      const code = otp.generateCode();
      await store.startPasswordReset('reset@example.in', code);
      const doc = await db.accounts().findOne({ email: 'reset@example.in' });
      assert.ok(doc?.passwordReset);
      assert.ok(!JSON.stringify(doc.passwordReset).includes(code));
    });

    it('rejects a wrong code and counts the attempt', async () => {
      const code = otp.generateCode();
      await store.startPasswordReset('reset@example.in', code);
      const wrong = code === '000000' ? '111111' : '000000';

      const outcome = await store.verifyResetCode('reset@example.in', wrong);
      assert.equal(outcome.ok, false);
      const doc = await db.accounts().findOne({ email: 'reset@example.in' });
      assert.equal(doc?.passwordReset?.attempts, 1);
    });

    it('kills the request after too many wrong guesses', async () => {
      const code = otp.generateCode();
      await store.startPasswordReset('reset@example.in', code);
      const wrong = code === '000000' ? '111111' : '000000';

      for (let i = 0; i < otp.OTP_MAX_ATTEMPTS; i += 1) {
        await store.verifyResetCode('reset@example.in', wrong);
      }
      // Even the correct code is now useless — brute force costs a new email.
      const outcome = await store.verifyResetCode('reset@example.in', code);
      assert.equal(outcome.ok, false);
      assert.equal((await db.accounts().findOne({ email: 'reset@example.in' }))?.passwordReset, undefined);
    });

    it('refuses an expired code', async () => {
      const code = otp.generateCode();
      await store.startPasswordReset('reset@example.in', code);
      await db
        .accounts()
        .updateOne(
          { email: 'reset@example.in' },
          { $set: { 'passwordReset.expiresAt': new Date(Date.now() - 1000) } }
        );

      const outcome = await store.verifyResetCode('reset@example.in', code);
      assert.equal(outcome.ok, false);
      assert.equal(outcome.ok === false && outcome.reason, 'expired');
    });

    it('a code can only be used once', async () => {
      const code = otp.generateCode();
      await store.startPasswordReset('reset@example.in', code);
      const first = await store.verifyResetCode('reset@example.in', code);
      assert.ok(first.ok);
      await store.completePasswordReset(first.accountId, first.salt, 'password-one');

      // Replaying the same code and token must not work.
      assert.equal(
        await store.completePasswordReset(first.accountId, first.salt, 'password-two'),
        false
      );
      const account = (await store.findByEmail('reset@example.in'))!;
      assert.equal(store.verifyPassword('password-one', account), true);
      assert.equal(store.verifyPassword('password-two', account), false);
    });

    it('issuing a new code invalidates the previous one', async () => {
      const first = otp.generateCode();
      await store.startPasswordReset('reset@example.in', first);
      await clearCooldown('reset@example.in');
      const second = otp.generateCode() === first ? `${(Number(first) + 1) % 1000000}`.padStart(6, '0') : otp.generateCode();
      await store.startPasswordReset('reset@example.in', second);

      assert.equal((await store.verifyResetCode('reset@example.in', first)).ok, false);
    });

    it('enforces a cooldown between sends', async () => {
      await store.startPasswordReset('reset@example.in', otp.generateCode());
      await assert.rejects(
        () => store.startPasswordReset('reset@example.in', otp.generateCode()),
        (err: Error) => err instanceof store.ResendTooSoonError
      );
    });

    it('returns null for an unknown email rather than throwing', async () => {
      // The route turns this into the same answer a real address gets, so the
      // endpoint cannot be used to discover who has an account.
      assert.equal(await store.startPasswordReset('nobody@example.in', '123456'), null);
    });

    it('a reset token is bound to its salt and rejects a forged one', async () => {
      const code = otp.generateCode();
      await store.startPasswordReset('reset@example.in', code);
      const outcome = await store.verifyResetCode('reset@example.in', code);
      assert.ok(outcome.ok);

      const token = otp.createResetToken(outcome.accountId, outcome.salt);
      assert.deepEqual(otp.readResetToken(token), {
        accountId: outcome.accountId,
        salt: outcome.salt,
      });
      // Tampering with any part invalidates the signature.
      assert.equal(otp.readResetToken(token.replace(outcome.accountId, 'someone-else')), null);
      assert.equal(otp.readResetToken(`${token}x`), null);
      assert.equal(otp.readResetToken(undefined), null);
    });

    it('records when the password changed, so older sessions can be refused', async () => {
      const before = Date.now();
      await resetTo('another-password');
      const account = (await store.findByEmail('reset@example.in'))!;
      assert.ok(account.passwordChangedAt);
      assert.ok(new Date(account.passwordChangedAt).getTime() >= before - 1000);
    });

    it('generates codes in range and uses the full width', async () => {
      const codes = Array.from({ length: 200 }, () => otp.generateCode());
      assert.ok(codes.every((c) => /^\d{6}$/.test(c)));
      // A biased generator would collapse the space; 200 draws should be
      // nearly all distinct out of a million.
      assert.ok(new Set(codes).size > 190);
    });
  });
}
