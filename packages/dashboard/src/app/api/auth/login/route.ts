import { NextResponse } from 'next/server';
import { findByEmail, publicAccount, verifyPassword } from '@/lib/auth/store';
import { setSessionCookie } from '@/lib/auth/session';

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  const { email, password } = body as Record<string, string>;
  const account = email ? await findByEmail(email) : undefined;

  // One message for both cases — never reveal whether an email is registered.
  if (!account || !password || !verifyPassword(password, account)) {
    return NextResponse.json({ error: 'Email or password is incorrect' }, { status: 401 });
  }

  await setSessionCookie(account.id);
  return NextResponse.json({ account: publicAccount(account) });
}
