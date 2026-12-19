import crypto from 'crypto';
import { cookies } from 'next/headers';
import { findById, publicAccount, type PublicAccount, type Role } from './store';

/**
 * Stateless signed sessions in an httpOnly cookie.
 *
 * The cookie carries `accountId.expiry.hmac`. The HMAC is computed with a
 * server-only secret, so a tampered id or a stretched expiry is rejected.
 * Nothing sensitive travels in the cookie — the account is looked up server-side.
 */

const COOKIE_NAME = 'cropiq_session';
const MAX_AGE_SECONDS = 60 * 60 * 12;

function secret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.length >= 32) return configured;
  // Derived per-process fallback: sessions do not survive a restart without
  // SESSION_SECRET set, which is the safe default for an unconfigured deploy.
  globalThis.__cropiqSessionSecret ??= crypto.randomBytes(32).toString('hex');
  return globalThis.__cropiqSessionSecret;
}

declare global {
  // eslint-disable-next-line no-var
  var __cropiqSessionSecret: string | undefined;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', secret()).update(payload).digest('hex');
}

/**
 * Compares two hex MACs.
 *
 * The format check is load-bearing: Buffer.from(x, 'hex') stops at the first
 * non-hex character and returns what it parsed, so "<valid-mac>junk" decodes
 * to the same bytes as the real MAC and would otherwise be accepted.
 */
function macEquals(candidate: string, expected: string): boolean {
  if (!/^[0-9a-f]+$/i.test(candidate) || candidate.length !== expected.length) return false;
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createSessionToken(accountId: string): string {
  const expiry = Date.now() + MAX_AGE_SECONDS * 1000;
  const payload = `${accountId}.${expiry}`;
  return `${payload}.${sign(payload)}`;
}

export function readSessionToken(
  token: string | undefined
): { accountId: string; issuedAt: number } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [accountId, expiry, mac] = parts;
  if (!macEquals(mac, sign(`${accountId}.${expiry}`))) return null;
  if (!/^\d+$/.test(expiry) || Number(expiry) < Date.now()) return null;
  // Tokens carry an expiry, not an issue time; the difference is the fixed
  // lifetime, so the issue time is recoverable.
  return { accountId, issuedAt: Number(expiry) - MAX_AGE_SECONDS * 1000 };
}

export async function setSessionCookie(accountId: string): Promise<void> {
  const store = await cookies();
  store.set(COOKIE_NAME, createSessionToken(accountId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE_NAME);
}

/** The signed-in account, or null. Safe to call from any server component. */
export async function currentAccount(): Promise<PublicAccount | null> {
  const store = await cookies();
  const session = readSessionToken(store.get(COOKIE_NAME)?.value);
  if (!session) return null;
  const account = await findById(session.accountId);
  if (!account) return null;

  // A password reset ends every session that predates it — otherwise
  // resetting after a compromise leaves the attacker signed in.
  if (account.passwordChangedAt) {
    const changedAt = new Date(account.passwordChangedAt).getTime();
    if (session.issuedAt < changedAt) return null;
  }
  return publicAccount(account);
}

export async function requireRole(role: Role): Promise<PublicAccount | null> {
  const account = await currentAccount();
  return account && account.role === role ? account : null;
}

export const SESSION_COOKIE = COOKIE_NAME;
