/**
 * Runs once when the server process starts, before it serves a request.
 *
 * MongoDB has no migrations, but the indexes still have to be declared —
 * without them, two accounts could claim the same field and two signups could
 * share an email. Doing it here rather than in a page render is also what
 * makes the login page prerenderable.
 */

export async function register() {
  // Only the Node runtime has a socket; the edge runtime cannot load the
  // Mongo driver at all.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (!process.env.MONGODB_URI) {
    console.warn('MONGODB_URI is not set — skipping index setup.');
    return;
  }

  const { ensureIndexes } = await import('@/lib/db');
  const { ensureSeedAccounts } = await import('@/lib/auth/store');

  try {
    await ensureIndexes();
    await ensureSeedAccounts();
    console.log('mongo indexes ensured');
  } catch (err) {
    // Fail loudly. A dashboard serving requests without its unique indexes
    // silently permits exactly the things those indexes exist to prevent.
    console.error('database setup failed', err);
    throw err;
  }
}
