/**
 * Check or reset an account password.
 *
 * Passwords are stored as scrypt hashes with a per-account salt, so there is
 * no way to read one back — only to test a guess, or to overwrite it. That is
 * the point: a stolen database dump does not hand over anyone's password.
 *
 * Usage — from packages/dashboard:
 *
 *   MONGODB_URI=mongodb://localhost:27017 node scripts/password.mjs list
 *   MONGODB_URI=... node scripts/password.mjs check farmer@cropiq.in harvest2026
 *   MONGODB_URI=... node scripts/password.mjs reset farmer@cropiq.in newpassword123
 */

import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_URI is not set.');
  process.exit(1);
}

const [command, email, password] = process.argv.slice(2);

function hash(pw, salt) {
  // Must match hashPassword() in src/lib/auth/store.ts exactly, including the
  // 64-byte length and scrypt's default cost parameters.
  return crypto.scryptSync(pw, salt, 64).toString('hex');
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
await client.connect();
const accounts = client.db(process.env.MONGODB_DB || 'cropiq').collection('accounts');

try {
  if (command === 'list') {
    const docs = await accounts.find({}, { sort: { email: 1 } }).toArray();
    for (const d of docs) {
      console.log(
        `${String(d.role).padEnd(8)} ${String(d.email).padEnd(30)} ` +
          `onboarded=${d.onboarded} fields=${(d.fields ?? []).length} ` +
          `created=${new Date(d.createdAt).toISOString().slice(0, 10)}`
      );
    }
    console.log(`\n${docs.length} accounts.`);
  } else if (command === 'check') {
    if (!email || !password) {
      console.error('Usage: password.mjs check <email> <password>');
      process.exit(2);
    }
    const doc = await accounts.findOne({ email: email.trim().toLowerCase() });
    if (!doc) {
      console.log('No account with that email.');
      process.exit(1);
    }
    const expected = Buffer.from(doc.passwordHash, 'hex');
    const candidate = Buffer.from(hash(password, doc.salt), 'hex');
    const ok =
      candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    console.log(ok ? 'MATCH — that password is correct.' : 'No match.');
    process.exit(ok ? 0 : 1);
  } else if (command === 'reset') {
    if (!email || !password) {
      console.error('Usage: password.mjs reset <email> <new-password>');
      process.exit(2);
    }
    if (password.length < 8) {
      console.error('Password must be at least 8 characters — the same rule signup enforces.');
      process.exit(2);
    }
    // A fresh salt, so the new hash shares nothing with the old one.
    const salt = crypto.randomBytes(16).toString('hex');
    const result = await accounts.updateOne(
      { email: email.trim().toLowerCase() },
      { $set: { passwordHash: hash(password, salt), salt } }
    );
    if (result.matchedCount === 0) {
      console.log('No account with that email.');
      process.exit(1);
    }
    console.log(`Password reset for ${email}. Existing sessions stay valid until they expire.`);
  } else {
    console.error('Usage: password.mjs <check|reset|list> [email] [password]');
    process.exit(2);
  }
} finally {
  await client.close();
}
