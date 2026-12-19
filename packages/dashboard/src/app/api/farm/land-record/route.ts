import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';

/**
 * Reads an uploaded 7/12 extract and answers which parcel it describes.
 *
 * The first step of registering a field and of filing a claim: the farmer
 * uploads the document the state issued them rather than hunting for their
 * parcel on a map.
 *
 * The name the document is checked against comes from the session, never from
 * the request. A caller who could name their own claimant could upload any
 * extract and have it accepted — the same mistake as trusting an address in a
 * request body, which is how this codebase learned the lesson.
 *
 * The document itself is not persisted. Its hash comes back as the deed
 * commitment, and that is the only part that travels on to the contract.
 */

const SATELLITE_API = process.env.SATELLITE_API ?? 'http://localhost:8001';

export async function POST(request: Request) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  let incoming: FormData;
  try {
    incoming = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Attach your 7/12 extract as a file' }, { status: 422 });
  }

  const document = incoming.get('document');
  if (!(document instanceof File)) {
    return NextResponse.json({ error: 'Attach your 7/12 extract as a file' }, { status: 422 });
  }

  const outgoing = new FormData();
  outgoing.append('document', document, document.name || 'extract.pdf');
  outgoing.append('claimant_name', session.name ?? '');

  const upstream = await fetch(`${SATELLITE_API}/land-record/verify`, {
    method: 'POST',
    body: outgoing,
  }).catch(() => null);

  if (!upstream) {
    return NextResponse.json({ error: 'Could not reach the land record service' }, { status: 503 });
  }

  const body = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    // The pipeline's messages are written for the farmer — "survey number 94
    // is not in the record for Bela" — so they are passed through rather than
    // replaced with something generic.
    return NextResponse.json(
      { error: body?.detail ?? 'Could not read that document' },
      { status: upstream.status }
    );
  }

  return NextResponse.json(body);
}
