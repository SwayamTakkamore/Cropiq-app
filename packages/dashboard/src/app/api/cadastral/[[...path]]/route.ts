import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';

/**
 * Read-only proxy to the satellite pipeline's cadastral endpoints.
 *
 * The pipeline binds to localhost only — the dashboard is the single public
 * surface — so the browser cannot reach it directly.
 *
 * Signed-in only. The land record is public information in the sense that
 * anyone can look a village up on the government portal, but this is a
 * pre-joined copy of a whole taluka: leaving it open would make the app a
 * convenient bulk-download endpoint for data we are not the custodian of.
 */

const SATELLITE_API = process.env.SATELLITE_API ?? 'http://localhost:8001';

/** Only these subpaths are forwarded, so the catch-all cannot reach /fields. */
const ALLOWED = [
  /^$/,
  /^villages$/,
  /^villages\/[\w-]+$/,
  /^villages\/[\w-]+\/survey-numbers$/,
  /^plots$/,
  /^lookup$/,
  /^at$/,
];

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path?: string[] }> }
) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const { path } = await params;
  const subpath = (path ?? []).join('/');
  if (!ALLOWED.some((pattern) => pattern.test(subpath))) {
    return NextResponse.json({ error: 'Unknown cadastral endpoint' }, { status: 404 });
  }

  const query = new URL(request.url).search;
  // No trailing slash on the bare coverage endpoint: FastAPI answers /cadastral
  // and would 307 a /cadastral/ to it.
  const target = subpath ? `/cadastral/${subpath}` : '/cadastral';
  const upstream = await fetch(`${SATELLITE_API}${target}${query}`, {
    // A village of 800 plots is a few hundred kilobytes of geometry that
    // never changes; letting Next cache it keeps panning the map cheap.
    next: { revalidate: 3600 },
  }).catch(() => null);

  if (!upstream) {
    return NextResponse.json(
      { error: 'Could not reach the land-records service' },
      { status: 503 }
    );
  }

  const body = await upstream.text();
  return new NextResponse(body, {
    status: upstream.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
