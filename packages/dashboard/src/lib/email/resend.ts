/**
 * Transactional email via Resend.
 *
 * Called over the REST API rather than through the SDK — one fetch, no extra
 * dependency to trace into the standalone build.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

export interface SendResult {
  ok: boolean;
  id?: string;
  /** Present on failure. Safe to log; never shown to the visitor. */
  error?: string;
  /** True when Resend refused because the account has no verified domain and
   *  the recipient is not the account owner. Distinguished because it is a
   *  configuration problem, not a transient one, and retrying cannot fix it. */
  unverifiedDomain?: boolean;
}

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { ok: false, error: 'RESEND_API_KEY is not set' };

  const from = process.env.EMAIL_FROM?.trim() || 'CropIQ <onboarding@resend.dev>';

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
      // A slow provider must not hold a request open indefinitely; the caller
      // reports success either way, so a timeout costs the visitor nothing.
      signal: AbortSignal.timeout(10_000),
    });

    const body = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      statusCode?: number;
    };

    if (!res.ok) {
      const message = body.message ?? `Resend returned ${res.status}`;
      return {
        ok: false,
        error: message,
        unverifiedDomain: res.status === 403 && /verify a domain/i.test(message),
      };
    }
    return { ok: true, id: body.id };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** The reset email. Plain text matters: a one-time code that only renders in
 *  an HTML client is a code half your users cannot read. */
export function resetCodeEmail(code: string, minutes: number) {
  const subject = `${code} is your CropIQ password reset code`;

  const text = [
    `Your CropIQ password reset code is ${code}.`,
    '',
    `It expires in ${minutes} minutes and can be used once.`,
    '',
    'If you did not ask to reset your password, you can ignore this email —',
    'nothing has changed on your account.',
  ].join('\n');

  const html = `
<div style="font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#18181b">
  <p style="margin:0 0 4px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#71717a">CropIQ</p>
  <h1 style="margin:0 0 16px;font-size:20px;font-weight:700">Reset your password</h1>
  <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#3f3f46">
    Enter this code to continue. It expires in ${minutes} minutes and can be used once.
  </p>
  <p style="margin:0 0 24px;font-size:34px;font-weight:700;letter-spacing:.28em;font-family:ui-monospace,SFMono-Regular,Menlo,monospace">
    ${code}
  </p>
  <p style="margin:0;font-size:13px;line-height:1.6;color:#71717a">
    If you did not ask to reset your password, you can ignore this email — nothing
    has changed on your account.
  </p>
</div>`.trim();

  return { subject, text, html };
}
