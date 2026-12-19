import { NextResponse } from 'next/server';
import { readResetToken } from '@/lib/auth/otp';
import { clearSessionCookie } from '@/lib/auth/session';
import { completePasswordReset } from '@/lib/auth/store';

/**
 * Step 3: set the new password.
 *
 * Deliberately does not sign the visitor in afterwards. Someone who has just
 * proved control of the mailbox should still prove they know the password
 * they chose — and it means a reset link forwarded by mistake cannot hand
 * over a live session.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const resetToken = String((body as { resetToken?: string })?.resetToken ?? '');
  const password = String((body as { password?: string })?.password ?? '');

  if (password.length < 8) {
    return NextResponse.json(
      { error: 'Password must be at least 8 characters' },
      { status: 422 }
    );
  }

  const claim = readResetToken(resetToken);
  if (!claim) {
    return NextResponse.json(
      { error: 'This reset has expired. Request a new code.', restart: true },
      { status: 410 }
    );
  }

  const done = await completePasswordReset(claim.accountId, claim.salt, password);
  if (!done) {
    return NextResponse.json(
      { error: 'This reset is no longer valid. Request a new code.', restart: true },
      { status: 410 }
    );
  }

  // Any session this browser was holding predates the change and is now
  // refused anyway; clearing the cookie avoids a confusing half-signed-in state.
  await clearSessionCookie();

  return NextResponse.json({ reset: true });
}
