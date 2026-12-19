import { NextResponse } from 'next/server';
import { generateCode, OTP_TTL_MINUTES } from '@/lib/auth/otp';
import { ResendTooSoonError, startPasswordReset } from '@/lib/auth/store';
import { emailConfigured, resetCodeEmail, sendEmail } from '@/lib/email/resend';

/**
 * Step 1: issue a one-time code and email it.
 *
 * Always answers the same way whether or not the address is registered. A
 * "no such account" response here would turn this endpoint into a way to test
 * which of your users exist.
 */

const SAME_ANSWER = {
  sent: true,
  message: 'If that email is registered, a reset code is on its way.',
};

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const email = String((body as { email?: string })?.email ?? '').trim();

  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: 'Enter a valid email address' }, { status: 422 });
  }

  const code = generateCode();

  let started;
  try {
    started = await startPasswordReset(email, code);
  } catch (err) {
    if (err instanceof ResendTooSoonError) {
      // Worth telling the truth about: the visitor knows they just asked, so
      // this leaks nothing, and silence would look broken.
      return NextResponse.json(
        {
          error: `A code was just sent. Try again in ${err.retryAfterSeconds}s.`,
          retryAfterSeconds: err.retryAfterSeconds,
        },
        { status: 429 }
      );
    }
    console.error('password reset failed to start', err);
    return NextResponse.json({ error: 'Could not start the reset' }, { status: 500 });
  }

  if (!started) return NextResponse.json(SAME_ANSWER);

  if (!emailConfigured()) {
    console.warn('RESEND_API_KEY is not set — no reset email was sent');
  } else {
    const { subject, html, text } = resetCodeEmail(code, OTP_TTL_MINUTES);
    const result = await sendEmail({ to: started.account.email, subject, html, text });
    if (!result.ok) {
      if (result.unverifiedDomain) {
        console.error(
          `Resend refused ${started.account.email}: the account has no verified domain, ` +
            'so it can only deliver to the Resend account owner. Verify a domain at ' +
            'resend.com/domains and set EMAIL_FROM to an address on it.'
        );
      } else {
        console.error('reset email failed', result.error);
      }
    }
  }

  // Demo escape hatch: without a verified domain Resend will not deliver to
  // most of the seeded accounts, and a reset flow that cannot be shown is
  // worth nothing at a demo. Off unless explicitly enabled.
  if (process.env.OTP_DEV_ECHO === 'true') {
    console.warn(`[OTP_DEV_ECHO] reset code for ${started.account.email}: ${code}`);
  }

  return NextResponse.json(SAME_ANSWER);
}
