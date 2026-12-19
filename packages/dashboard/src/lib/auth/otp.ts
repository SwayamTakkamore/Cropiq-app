import crypto from 'crypto';

/**
 * One-time codes for password reset.
 *
 * The code is never stored. What is stored is a scrypt hash of it with a
 * per-request salt, exactly as a password would be — a leaked database must
 * not hand over a working reset code any more than it hands over a password.
 */

export const OTP_LENGTH = 6;
export const OTP_TTL_MINUTES = 10;
/** After this many wrong guesses the code is dead and a new one is needed.
 *  Six digits is a million combinations, but only if guessing is bounded. */
export const OTP_MAX_ATTEMPTS = 5;
/** Minimum gap between sends for one account, so the endpoint cannot be used
 *  to flood someone's inbox — or to burn your Resend quota. */
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

export function generateCode(): string {
  // randomInt is uniform; `Math.random()` and `% 1000000` are not, and a
  // biased code is a smaller search space than it looks.
  return String(crypto.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
}

export function hashCode(code: string, salt: string): string {
  return crypto.scryptSync(code, salt, 32).toString('hex');
}

export function newSalt(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function codeMatches(candidate: string, salt: string, expected: string): boolean {
  const a = Buffer.from(hashCode(candidate, salt), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * A short-lived token proving "this person just entered the right code", so
 * the code itself does not have to be sent again alongside the new password.
 *
 * Bound to the account id and to the reset request's salt, which means it
 * stops working the moment the reset is consumed or a new code is issued.
 */
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000;

function secret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.length >= 32) return configured;
  globalThis.__cropiqResetSecret ??= crypto.randomBytes(32).toString('hex');
  return globalThis.__cropiqResetSecret;
}

declare global {
  // eslint-disable-next-line no-var
  var __cropiqResetSecret: string | undefined;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', secret()).update(payload).digest('hex');
}

/**
 * Compares two hex MACs.
 *
 * The explicit format check is load-bearing: Buffer.from(x, 'hex') stops at
 * the first character that is not hex and returns what it parsed, so
 * "<valid-mac>junk" decodes to exactly the same bytes as "<valid-mac>" and
 * would otherwise be accepted.
 */
function macEquals(candidate: string, expected: string): boolean {
  if (!/^[0-9a-f]+$/i.test(candidate) || candidate.length !== expected.length) return false;
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createResetToken(accountId: string, salt: string): string {
  const expiry = Date.now() + RESET_TOKEN_TTL_MS;
  const payload = `${accountId}.${salt}.${expiry}`;
  return `${payload}.${sign(payload)}`;
}

export function readResetToken(
  token: string | undefined
): { accountId: string; salt: string } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [accountId, salt, expiry, mac] = parts;
  if (!macEquals(mac, sign(`${accountId}.${salt}.${expiry}`))) return null;
  if (!/^\d+$/.test(expiry) || Number(expiry) < Date.now()) return null;
  return { accountId, salt };
}
