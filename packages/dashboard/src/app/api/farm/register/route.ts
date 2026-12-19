import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';
import { addFieldToAccount, FieldOwnedByAnotherAccountError, findById } from '@/lib/auth/store';

const ZK_API = process.env.ZK_API ?? 'http://localhost:8003';

/**
 * Binds one of the signed-in farmer's fields on-chain, before a claim can
 * reference it.
 *
 * This route used to derive a `mn_shield-addr_…` from the account id and
 * compare it against whatever the ZK service had recorded for the field. That
 * comparison stopped being meaningful when identities moved to custody:
 * registrations now carry a derived handle, not that address, so the two could
 * never be equal and *every* already-registered field came back "registered to
 * a different account" — including the farmer's own. A farmer could not claim
 * on their own land.
 *
 * The fix is to stop reconstructing identity here. The ZK service derives it
 * from the account id and is the only thing that can compare them, so this
 * sends the account id and believes the answer.
 *
 * Ownership is not enforced here either. submit-claim checks it against the
 * session's account id immediately afterwards, which is the right place: one
 * check, in the service that holds the registration.
 */
export async function POST(request: Request) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (session.role !== 'farmer') {
    return NextResponse.json({ error: 'Only farmers register fields' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const fieldId = String((body as { fieldId?: string })?.fieldId ?? '');
  if (!/^[A-Z0-9-]{3,32}$/.test(fieldId)) {
    return NextResponse.json({ error: 'Invalid field' }, { status: 422 });
  }

  const account = (await findById(session.id))!;

  // Each field has its own deed; fall back to the account-level one for
  // accounts created before per-field deeds, and derive a stable commitment
  // for seeded accounts that never uploaded a document.
  const deedCommitment =
    account.fieldDeeds?.[fieldId] ??
    account.deedCommitment ??
    crypto.createHash('sha256').update(`cropiq:deed:${account.id}`).digest('hex');

  const res = await fetch(`${ZK_API}/api/register-farm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // The account id, never an address. CropIQ holds the wallet and derives
    // the contract identity server-side, so there is nothing here to spoof.
    body: JSON.stringify({ fieldId, accountId: account.id, deedCommitment }),
  }).catch(() => null);

  if (!res) {
    return NextResponse.json({ error: 'Could not reach the proving service' }, { status: 503 });
  }

  const data = await res.json().catch(() => ({}));

  // 409 is "this field is already on-chain", which is the state we wanted. It
  // is not a statement about who owns it — that question belongs to
  // submit-claim, which answers it from the account id.
  const alreadyRegistered = res.status === 409;
  if (!res.ok && !alreadyRegistered) {
    return NextResponse.json({ error: data.error ?? 'Registration failed' }, { status: res.status });
  }

  try {
    await addFieldToAccount(account.id, fieldId, deedCommitment);
  } catch (err) {
    if (err instanceof FieldOwnedByAnotherAccountError) {
      return NextResponse.json(
        {
          error:
            'This field is registered to someone else, so you cannot claim on it. ' +
            'If this land is yours, contact us and we will check the records.',
        },
        { status: 409 }
      );
    }
    throw err;
  }

  return NextResponse.json({ registered: true, alreadyRegistered, zk: data.zk });
}
