import { NextResponse } from 'next/server';
import {
  createAccount,
  DuplicateEmailError,
  publicAccount,
} from '@/lib/auth/store';
import { setSessionCookie } from '@/lib/auth/session';

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  const { email, password, name, role, organisation } = body as Record<string, string>;

  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: 'Enter a valid email address' }, { status: 422 });
  }
  if (!password || password.length < 8) {
    return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 422 });
  }
  if (!name || name.trim().length < 2) {
    return NextResponse.json({ error: 'Enter your full name' }, { status: 422 });
  }
  if (role !== 'farmer' && role !== 'insurer') {
    return NextResponse.json({ error: 'Choose whether you are a farmer or an insurer' }, { status: 422 });
  }
  if (role === 'insurer' && (!organisation || organisation.trim().length < 2)) {
    return NextResponse.json({ error: 'Enter your organisation name' }, { status: 422 });
  }

  try {
    const account = await createAccount({ email, password, name, role, organisation });
    await setSessionCookie(account.id);
    return NextResponse.json({ account: publicAccount(account) }, { status: 201 });
  } catch (err) {
    if (err instanceof DuplicateEmailError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    // Anything else is our problem, not the visitor's — don't report it as a
    // conflict they could fix by picking a different email.
    console.error('registration failed', err);
    return NextResponse.json(
      { error: 'Could not create your account. Please try again.' },
      { status: 500 }
    );
  }
}
