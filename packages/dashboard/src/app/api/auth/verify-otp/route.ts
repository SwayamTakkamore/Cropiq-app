import { NextResponse } from 'next/server';
import { createResetToken, OTP_MAX_ATTEMPTS } from '@/lib/auth/otp';
import { verifyResetCode } from '@/lib/auth/store';

/**
 * Step 2: check the code and hand back a short-lived token.
 *
 * The token means the code does not have to travel again alongside the new
 * password, and it is bound to the reset's salt — so it dies the moment a
 * newer code is requested or the reset is consumed.
 */

const MESSAGES: Record<string, string> = {
  'no-request': 'That code has expired or was already used. Request a new one.',
  expired: 'That code has expired. Request a new one.',
  'too-many-attempts': `Too many incorrect attempts. Request a new code.`,
  'wrong-code': 'That code is not right. Check it and try again.',
};

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const email = String((body as { email?: string })?.email ?? '').trim();
  const code = String((body as { code?: string })?.code ?? '').trim();

  if (!email || !/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: 'Enter the 6-digit code from your email' }, { status: 422 });
  }

  const outcome = await verifyResetCode(email, code);
  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: MESSAGES[outcome.reason] ?? 'Could not verify that code',
        // Lets the UI send them back to step 1 rather than leaving them
        // typing into a request that no longer exists.
        restart: outcome.reason !== 'wrong-code',
        maxAttempts: OTP_MAX_ATTEMPTS,
      },
      { status: outcome.reason === 'wrong-code' ? 401 : 410 }
    );
  }

  return NextResponse.json({
    verified: true,
    resetToken: createResetToken(outcome.accountId, outcome.salt),
  });
}
