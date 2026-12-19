import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';
import { findById, publicAccount } from '@/lib/auth/store';
import { createFieldForAccount, FieldInputError, validateFieldInput } from '@/lib/farm/createField';

/**
 * Completes farmer onboarding by creating their first field.
 *
 * The land deed is hashed in the browser; only the commitment arrives here.
 * The field is registered for satellite monitoring and bound on-chain through
 * the registerFarm circuit — the same path later fields take.
 */
export async function POST(request: Request) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (session.role !== 'farmer') {
    return NextResponse.json({ error: 'Only farmer accounts have fields' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  try {
    const input = validateFieldInput(body as Record<string, unknown>);
    const result = await createFieldForAccount(session.id, input);
    return NextResponse.json({
      ...result,
      account: publicAccount((await findById(session.id))!),
    });
  } catch (err) {
    if (err instanceof FieldInputError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: 'Could not complete setup' }, { status: 500 });
  }
}
