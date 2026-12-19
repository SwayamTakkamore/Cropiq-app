import crypto from 'crypto';
import {
  accounts,
  isDuplicateKey,
  violatedIndex,
  type AccountDoc,
  type PasswordResetDoc,
} from '@/lib/db';
import {
  codeMatches,
  hashCode,
  newSalt,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_MINUTES,
} from './otp';

/**
 * Account store for the two roles the product serves.
 *
 * Passwords are stored as scrypt hashes with a per-account salt — never in
 * plain text, and never recoverable.
 *
 * Backed by MongoDB. A farmer's fields and documents are embedded in their
 * account document rather than kept in side collections: they are only ever
 * read with the account, every update becomes a single atomic write, and
 * deleting the account takes them with it — the cascade Mongo does not offer.
 * Uniqueness of an email, and single ownership of a field, are unique indexes
 * rather than checks the application has to remember to perform.
 */

export type Role = 'farmer' | 'insurer';

export interface AccountDocument {
  kind: string;
  filename: string;
  sha256: string;
  uploadedAt: string;
  fieldId?: string;
}

export interface Account {
  id: string;
  email: string;
  name: string;
  role: Role;
  organisation?: string;
  passwordHash: string;
  salt: string;
  createdAt: string;
  onboarded: boolean;
  /** When the password last changed. Sessions older than this are refused. */
  passwordChangedAt?: string;
  /** Field ids this farmer owns. */
  fieldIds: string[];
  walletAddress?: string;
  deedCommitment?: string;
  /** fieldId → SHA-256 of that field's own deed. */
  fieldDeeds?: Record<string, string>;
  documents?: AccountDocument[];
}

export function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

export function verifyPassword(password: string, account: Account): boolean {
  const candidate = Buffer.from(hashPassword(password, account.salt), 'hex');
  const expected = Buffer.from(account.passwordHash, 'hex');
  // Constant-time comparison — a length mismatch alone must not short-circuit.
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

/** Flattens the stored document into the shape the rest of the app expects. */
function hydrate(doc: AccountDoc | null): Account | undefined {
  if (!doc) return undefined;

  const fields = [...(doc.fields ?? [])].sort((a, b) => a.fieldId.localeCompare(b.fieldId));
  const fieldDeeds: Record<string, string> = {};
  for (const field of fields) {
    if (field.deedCommitment) fieldDeeds[field.fieldId] = field.deedCommitment;
  }

  return {
    id: doc._id,
    email: doc.email,
    name: doc.name,
    role: doc.role,
    organisation: doc.organisation ?? undefined,
    passwordHash: doc.passwordHash,
    salt: doc.salt,
    createdAt: doc.createdAt.toISOString(),
    onboarded: doc.onboarded,
    passwordChangedAt: doc.passwordChangedAt?.toISOString(),
    fieldIds: fields.map((f) => f.fieldId),
    walletAddress: doc.walletAddress ?? undefined,
    deedCommitment: doc.deedCommitment ?? undefined,
    fieldDeeds,
    documents: [...(doc.documents ?? [])]
      .sort((a, b) => a.uploadedAt.getTime() - b.uploadedAt.getTime())
      .map((d) => ({
        kind: d.kind,
        filename: d.filename,
        sha256: d.sha256,
        uploadedAt: d.uploadedAt.toISOString(),
        fieldId: d.fieldId ?? undefined,
      })),
  };
}

export async function findByEmail(email: string): Promise<Account | undefined> {
  const doc = await accounts().findOne({ email: email.trim().toLowerCase() });
  return hydrate(doc);
}

export async function findById(id: string): Promise<Account | undefined> {
  if (!id) return undefined;
  const doc = await accounts().findOne({ _id: id });
  return hydrate(doc);
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('An account with that email already exists');
  }
}

export async function createAccount(input: {
  email: string;
  password: string;
  name: string;
  role: Role;
  organisation?: string;
}): Promise<Account> {
  const salt = crypto.randomBytes(16).toString('hex');
  const doc: AccountDoc = {
    _id: crypto.randomUUID(),
    email: input.email.trim().toLowerCase(),
    name: input.name.trim(),
    role: input.role,
    organisation: input.organisation?.trim() || null,
    passwordHash: hashPassword(input.password, salt),
    salt,
    createdAt: new Date(),
    // Insurers have nothing to onboard — they only ever verify.
    onboarded: input.role === 'insurer',
    walletAddress: null,
    deedCommitment: null,
    fields: [],
    documents: [],
  };

  try {
    await accounts().insertOne(doc);
  } catch (err) {
    // Letting the index decide means two simultaneous signups cannot both
    // win, which a read-then-write check could not guarantee.
    if (isDuplicateKey(err)) throw new DuplicateEmailError();
    throw err;
  }
  return hydrate(doc)!;
}

export interface AccountPatch {
  onboarded?: boolean;
  walletAddress?: string;
  deedCommitment?: string;
  name?: string;
  organisation?: string;
}

export async function updateAccount(id: string, patch: AccountPatch): Promise<Account> {
  const set: Partial<AccountDoc> = {};
  if (patch.onboarded !== undefined) set.onboarded = patch.onboarded;
  if (patch.walletAddress !== undefined) set.walletAddress = patch.walletAddress;
  if (patch.deedCommitment !== undefined) set.deedCommitment = patch.deedCommitment;
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.organisation !== undefined) set.organisation = patch.organisation;

  const doc =
    Object.keys(set).length > 0
      ? await accounts().findOneAndUpdate(
          { _id: id },
          { $set: set },
          { returnDocument: 'after' }
        )
      : await accounts().findOne({ _id: id });

  const account = hydrate(doc);
  if (!account) throw new Error('Account not found');
  return account;
}

export class FieldOwnedByAnotherAccountError extends Error {
  constructor(fieldId: string) {
    super(`${fieldId} already belongs to another account`);
  }
}

/** Binds a field to an account, with the deed commitment for that parcel. */
export async function addFieldToAccount(
  accountId: string,
  fieldId: string,
  deedCommitment: string
): Promise<void> {
  // Re-binding a field this account already owns updates the deed rather than
  // appending a second entry — done as a positional update so it stays one
  // atomic write.
  const updated = await accounts().updateOne(
    { _id: accountId, 'fields.fieldId': fieldId },
    { $set: { 'fields.$.deedCommitment': deedCommitment } }
  );
  if (updated.matchedCount > 0) return;

  try {
    await accounts().updateOne(
      { _id: accountId },
      { $push: { fields: { fieldId, deedCommitment, addedAt: new Date() } } }
    );
  } catch (err) {
    // The unique index on fields.fieldId — someone else already owns it.
    if (isDuplicateKey(err) && violatedIndex(err) !== 'email_unique') {
      throw new FieldOwnedByAnotherAccountError(fieldId);
    }
    throw err;
  }
}

/** Unbinds a field and drops its document records. Returns false if this
 *  account did not own it, which is what stops one farmer removing another's
 *  field. */
export async function removeFieldFromAccount(
  accountId: string,
  fieldId: string
): Promise<boolean> {
  const result = await accounts().updateOne(
    { _id: accountId, 'fields.fieldId': fieldId },
    { $pull: { fields: { fieldId }, documents: { fieldId } } }
  );
  return result.modifiedCount > 0;
}

/** Kept as its own call for the paths that remove documents without
 *  unbinding the field. */
export async function removeDocumentsForField(
  accountId: string,
  fieldId: string
): Promise<void> {
  await accounts().updateOne({ _id: accountId }, { $pull: { documents: { fieldId } } });
}

export async function addDocument(
  accountId: string,
  doc: { kind: string; filename: string; sha256: string; fieldId?: string }
): Promise<void> {
  await accounts().updateOne(
    { _id: accountId },
    {
      $push: {
        documents: {
          kind: doc.kind,
          filename: doc.filename,
          sha256: doc.sha256,
          fieldId: doc.fieldId ?? null,
          uploadedAt: new Date(),
        },
      },
    }
  );
}

/** Shape safe to send to the browser — no hash, no salt. */
export function publicAccount(account: Account) {
  return {
    id: account.id,
    email: account.email,
    name: account.name,
    role: account.role,
    organisation: account.organisation,
    onboarded: account.onboarded,
    fieldIds: account.fieldIds,
    walletAddress: account.walletAddress,
    deedCommitment: account.deedCommitment,
    fieldDeeds: account.fieldDeeds ?? {},
    documents: account.documents ?? [],
  };
}

export type PublicAccount = ReturnType<typeof publicAccount>;

/** Seeds one farmer and one insurer so a fresh deployment is demonstrable
 *  immediately. Real signups are unaffected. */
export async function ensureSeedAccounts(): Promise<void> {
  if ((await accounts().countDocuments({}, { limit: 1 })) > 0) return;

  try {
    const farmer = await createAccount({
      email: 'farmer@cropiq.in',
      password: 'harvest2026',
      name: 'Ramesh Patil',
      role: 'farmer',
    });
    const deed = crypto.createHash('sha256').update('seed-deed-ramesh-north-plot').digest('hex');
    await updateAccount(farmer.id, {
      onboarded: true,
      walletAddress: 'mn_shield-addr_ramesh_patil_001',
      deedCommitment: deed,
    });
    await addFieldToAccount(farmer.id, 'FARM-001', deed);
    await addFieldToAccount(farmer.id, 'FARM-002', deed);
    await addDocument(farmer.id, {
      kind: 'land_deed',
      filename: 'land-deed-north-plot.pdf',
      sha256: deed,
      fieldId: 'FARM-001',
    });

    await createAccount({
      email: 'verify@bharatagri-insure.in',
      password: 'verify2026',
      name: 'Anjali Desai',
      role: 'insurer',
      organisation: 'Bharat Agri Insure',
    });
  } catch (err) {
    // Two workers booting at once both see an empty collection. The unique
    // index settles it; the loser has nothing to do.
    if (err instanceof DuplicateEmailError || err instanceof FieldOwnedByAnotherAccountError) {
      return;
    }
    throw err;
  }
}

// ── password reset ──────────────────────────────────────────────────────────

export class ResendTooSoonError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super(`Wait ${retryAfterSeconds}s before requesting another code`);
  }
}

/**
 * Records a new reset code against the account and returns the plaintext once,
 * for emailing. Only the hash is stored.
 *
 * Issuing a code invalidates any previous one — the salt changes, so an older
 * code and any reset token derived from it stop verifying.
 */
export async function startPasswordReset(
  email: string,
  code: string
): Promise<{ account: Account } | null> {
  const doc = await accounts().findOne({ email: email.trim().toLowerCase() });
  if (!doc) return null;

  const previous = doc.passwordReset;
  if (previous) {
    const elapsed = (Date.now() - new Date(previous.sentAt).getTime()) / 1000;
    if (elapsed < OTP_RESEND_COOLDOWN_SECONDS) {
      throw new ResendTooSoonError(Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - elapsed));
    }
  }

  const salt = newSalt();
  const reset: PasswordResetDoc = {
    codeHash: hashCode(code, salt),
    salt,
    expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60_000),
    attempts: 0,
    sentAt: new Date(),
  };
  await accounts().updateOne({ _id: doc._id }, { $set: { passwordReset: reset } });
  return { account: hydrate({ ...doc, passwordReset: reset })! };
}

export type VerifyOutcome =
  | { ok: true; accountId: string; salt: string }
  | { ok: false; reason: 'no-request' | 'expired' | 'too-many-attempts' | 'wrong-code' };

/** Checks a submitted code. A wrong guess costs an attempt; running out kills
 *  the request rather than leaving it open to be ground down. */
export async function verifyResetCode(email: string, code: string): Promise<VerifyOutcome> {
  const doc = await accounts().findOne({ email: email.trim().toLowerCase() });
  const reset = doc?.passwordReset;
  if (!doc || !reset) return { ok: false, reason: 'no-request' };

  if (new Date(reset.expiresAt).getTime() < Date.now()) {
    await accounts().updateOne({ _id: doc._id }, { $unset: { passwordReset: '' } });
    return { ok: false, reason: 'expired' };
  }
  if (reset.attempts >= OTP_MAX_ATTEMPTS) {
    await accounts().updateOne({ _id: doc._id }, { $unset: { passwordReset: '' } });
    return { ok: false, reason: 'too-many-attempts' };
  }
  if (!codeMatches(code, reset.salt, reset.codeHash)) {
    const updated = await accounts().findOneAndUpdate(
      { _id: doc._id },
      { $inc: { 'passwordReset.attempts': 1 } },
      { returnDocument: 'after' }
    );
    if ((updated?.passwordReset?.attempts ?? 0) >= OTP_MAX_ATTEMPTS) {
      await accounts().updateOne({ _id: doc._id }, { $unset: { passwordReset: '' } });
      return { ok: false, reason: 'too-many-attempts' };
    }
    return { ok: false, reason: 'wrong-code' };
  }

  return { ok: true, accountId: doc._id, salt: reset.salt };
}

/**
 * Sets a new password and clears the reset.
 *
 * `salt` must match the one the code was issued under, so a token minted
 * before a newer code was requested cannot still be redeemed.
 */
export async function completePasswordReset(
  accountId: string,
  salt: string,
  newPassword: string
): Promise<boolean> {
  const doc = await accounts().findOne({ _id: accountId });
  if (!doc?.passwordReset || doc.passwordReset.salt !== salt) return false;
  if (new Date(doc.passwordReset.expiresAt).getTime() < Date.now()) return false;

  const passwordSalt = crypto.randomBytes(16).toString('hex');
  await accounts().updateOne(
    { _id: accountId },
    {
      $set: {
        passwordHash: hashPassword(newPassword, passwordSalt),
        salt: passwordSalt,
        // Sessions issued before this are refused, so a reset ends any session
        // an attacker was already holding.
        passwordChangedAt: new Date(),
      },
      $unset: { passwordReset: '' },
    }
  );
  return true;
}
