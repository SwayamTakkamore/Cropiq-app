import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';

/**
 * The signed-in farmer's own claims.
 *
 * `/api/zk/claims` is a Next rewrite straight through to the ZK service, so it
 * has no session behind it and returns the whole ledger. The farmer's claim
 * history was reading from it, which meant every farmer was shown every other
 * farmer's claims — their field ids, their dates, their outcomes.
 *
 * This scopes it. The account id comes from the session cookie and is never
 * read from the request, so a farmer cannot ask for somebody else's history by
 * naming their account.
 */

const ZK_API = process.env.ZK_API ?? 'http://localhost:8003';

export async function GET() {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // An insurer assessing the book needs the whole ledger; a farmer needs their
  // own rows and nothing else.
  const path =
    session.role === 'insurer'
      ? '/api/claims'
      : `/api/claims/account/${encodeURIComponent(session.id)}`;

  const upstream = await fetch(`${ZK_API}${path}`).catch(() => null);
  if (!upstream) {
    return NextResponse.json({ error: 'Could not reach the claims service' }, { status: 503 });
  }
  return new NextResponse(await upstream.text(), {
    status: upstream.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
