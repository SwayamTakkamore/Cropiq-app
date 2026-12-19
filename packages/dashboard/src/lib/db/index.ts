/**
 * MongoDB client and collection handles.
 *
 * One client per process, created lazily and cached on globalThis — Next keeps
 * route handlers in a long-lived server process, but a hot reload in `next dev`
 * would otherwise leak a connection pool on every save.
 */

import { MongoClient, type Collection, type Db } from 'mongodb';

export interface AccountFieldDoc {
  fieldId: string;
  /** Each parcel has its own title, so each gets its own commitment on-chain. */
  deedCommitment: string | null;
  addedAt: Date;
}

export interface AccountDocumentDoc {
  kind: string;
  filename: string;
  /** The commitment itself. The document never leaves the farmer's machine —
   *  only its hash is uploaded. */
  sha256: string;
  fieldId: string | null;
  uploadedAt: Date;
}

export interface AccountDoc {
  /** The account id. A string uuid rather than an ObjectId, so ids issued
   *  before this database existed still resolve the session cookies that
   *  carry them. */
  _id: string;
  /** Always stored lowercased and trimmed; a unique index makes "already
   *  registered" a database guarantee rather than a race. */
  email: string;
  name: string;
  role: 'farmer' | 'insurer';
  organisation: string | null;
  passwordHash: string;
  salt: string;
  createdAt: Date;
  /** Farmer onboarding state. Insurers are onboarded on creation — they only
   *  ever verify, so there is nothing for them to set up. */
  onboarded: boolean;
  /** Bound at onboarding; the ZK identity claims are filed against. */
  walletAddress: string | null;
  /** SHA-256 of the first land deed uploaded. Retained for accounts created
   *  before per-field deeds existed. */
  deedCommitment: string | null;
  /** Embedded rather than a separate collection: a farmer has a handful of
   *  fields, they are always read with the account, and keeping them in one
   *  document makes every account update a single atomic write. Deleting the
   *  account takes them with it, which is the cascade Mongo does not have. */
  fields: AccountFieldDoc[];
  documents: AccountDocumentDoc[];
  /** In-flight password reset. Absent when there is none. */
  passwordReset?: PasswordResetDoc | null;
  /** When the password last changed. Sessions issued before this are refused,
   *  so a reset ends any session an attacker already had. */
  passwordChangedAt?: Date | null;
}

export interface PasswordResetDoc {
  /** scrypt hash of the code — never the code itself. */
  codeHash: string;
  salt: string;
  expiresAt: Date;
  attempts: number;
  sentAt: Date;
}

export function mongoUri(): string {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error(
      'MONGODB_URI is not set. The dashboard stores accounts in MongoDB — ' +
        'copy .env.example to .env and fill it in.'
    );
  }
  return uri;
}

export function databaseName(): string {
  return process.env.MONGODB_DB?.trim() || 'cropiq';
}

declare global {
  // eslint-disable-next-line no-var
  var __cropiqMongo: MongoClient | undefined;
}

export function getClient(): MongoClient {
  globalThis.__cropiqMongo ??= new MongoClient(mongoUri(), {
    // Fail with a clear error rather than hanging a page render for 30s when
    // Atlas is unreachable or this IP is not allow-listed.
    serverSelectionTimeoutMS: Number(process.env.MONGODB_TIMEOUT_MS ?? 10_000),
    retryWrites: true,
  });
  return globalThis.__cropiqMongo;
}

export function getDb(): Db {
  return getClient().db(databaseName());
}

export function accounts(): Collection<AccountDoc> {
  return getDb().collection<AccountDoc>('accounts');
}

/**
 * Declares the two indexes that are load-bearing rather than merely fast.
 * Idempotent — safe on every boot.
 */
export async function ensureIndexes(): Promise<void> {
  await accounts().createIndex({ email: 1 }, { unique: true, name: 'email_unique' });

  // A field belongs to exactly one account, enforced across every document.
  //
  // partialFilterExpression is not optional here: without it, every account
  // that has not added a field yet indexes the same missing value, and the
  // second such signup is rejected as a duplicate.
  await accounts().createIndex(
    { 'fields.fieldId': 1 },
    {
      unique: true,
      name: 'field_owner_unique',
      partialFilterExpression: { 'fields.fieldId': { $exists: true } },
    }
  );

  await accounts().createIndex({ role: 1 }, { name: 'role' });
}

/** 11000 is Mongo's duplicate-key error. */
export function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number })?.code === 11000;
}

/** Which index tripped, so a violation can be attributed to the right cause
 *  when a collection has more than one unique index. */
export function violatedIndex(err: unknown): string {
  const message = (err as { message?: string })?.message ?? '';
  const match = message.match(/index:\s*(\S+)/);
  return match?.[1] ?? '';
}
