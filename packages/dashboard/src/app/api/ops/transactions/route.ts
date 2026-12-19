import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';

/**
 * The operator's view of what CropIQ did on-chain.
 *
 * Everything stripped out of the farmer and insurer screens lives here:
 * transaction ids, proving times, circuit names, failures. Someone has to be
 * able to answer "did that claim actually get filed", and since the company
 * signs and pays for every transaction, that someone is us.
 *
 * Not public. Requires a signed-in session, and the ZK service is otherwise
 * only reachable inside the compose network.
 */

const ZK_API = process.env.ZK_API ?? 'http://localhost:8003';

export async function GET(request: Request) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const url = new URL(request.url);
  const scope = url.searchParams.get('scope');
  // A farmer may see their own transactions; the full ledger is for insurers,
  // who are the closest thing to an operator this deployment has.
  const path =
    scope === 'mine'
      ? `/api/transactions/account/${encodeURIComponent(session.id)}`
      : session.role === 'insurer'
        ? '/api/transactions'
        : `/api/transactions/account/${encodeURIComponent(session.id)}`;

  const upstream = await fetch(`${ZK_API}${path}`).catch(() => null);
  if (!upstream) {
    return NextResponse.json({ error: 'Could not reach the ledger service' }, { status: 503 });
  }
  return new NextResponse(await upstream.text(), {
    status: upstream.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
