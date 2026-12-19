import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';
import { findById, publicAccount } from '@/lib/auth/store';
import { createFieldForAccount, FieldInputError, validateFieldInput } from '@/lib/farm/createField';

const SATELLITE_API = process.env.SATELLITE_API ?? 'http://localhost:8001';

/**
 * The signed-in farmer's own fields.
 *
 * The dashboard used to fetch the pipeline's whole registry through the
 * unauthenticated /api/satellite/fields rewrite and filter it in the browser.
 * The filtering was cosmetic: every farmer's browser had already received
 * every other farmer's field ids, boundaries, crops and latest readings, and
 * anyone could read them straight out of the network tab.
 *
 * Filtering happens here instead, against the field ids the account actually
 * holds, so what is not theirs never leaves the server.
 */
export async function GET() {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (session.role !== 'farmer') {
    return NextResponse.json({ error: 'Only farmers have fields' }, { status: 403 });
  }

  const account = await findById(session.id);
  const owned = new Set(account?.fieldIds ?? []);

  const upstream = await fetch(`${SATELLITE_API}/fields`).catch(() => null);
  if (!upstream || !upstream.ok) {
    return NextResponse.json({ error: 'Could not reach the monitoring service' }, { status: 503 });
  }

  const all = (await upstream.json()) as Array<{ field_id: string }>;
  return NextResponse.json(all.filter((field) => owned.has(field.field_id)));
}

/** Adds another field to the signed-in farmer's holding. */
export async function POST(request: Request) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (session.role !== 'farmer') {
    return NextResponse.json({ error: 'Only farmers have fields' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  try {
    const input = validateFieldInput(body as Record<string, unknown>);
    const result = await createFieldForAccount(session.id, input);
    return NextResponse.json(
      { ...result, account: publicAccount((await findById(session.id))!) },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof FieldInputError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: 'Could not add the field' }, { status: 500 });
  }
}
