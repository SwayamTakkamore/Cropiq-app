import { NextResponse } from 'next/server';
import { currentAccount } from '@/lib/auth/session';
import {
  findById,
  publicAccount,
  removeDocumentsForField,
  removeFieldFromAccount,
} from '@/lib/auth/store';

const SATELLITE_API = process.env.SATELLITE_API ?? 'http://localhost:8001';
const ZK_API = process.env.ZK_API ?? 'http://localhost:8003';

/**
 * Removes a field from the signed-in farmer's holding.
 *
 * What this deletes: the field's boundary, its observation history, its deed
 * fingerprint and its document record — everything CropIQ holds off-chain.
 *
 * What it cannot delete: the farm's on-chain registration and any claims
 * already filed. Those are immutable by construction, which is what makes a
 * settled claim verifiable years later. Nothing personal lives there — a
 * commitment, a boolean and a timestamp — so removing the farmer's data does
 * not require removing them.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ fieldId: string }> }
) {
  const session = await currentAccount();
  if (!session) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (session.role !== 'farmer') {
    return NextResponse.json({ error: 'Only farmers have fields' }, { status: 403 });
  }

  const { fieldId } = await params;
  const account = (await findById(session.id))!;

  if (!account.fieldIds.includes(fieldId)) {
    // Never confirm or deny the existence of someone else's field.
    return NextResponse.json({ error: 'That field is not on your account' }, { status: 404 });
  }

  // Count what will survive on the ledger, so the response can be honest.
  const claims = await fetch(`${ZK_API}/api/claims`)
    .then((r) => r.json() as Promise<Array<{ fieldId: string }>>)
    .catch(() => []);
  const retainedClaims = claims.filter((c) => c.fieldId === fieldId).length;

  const res = await fetch(`${SATELLITE_API}/fields/${fieldId}`, { method: 'DELETE' }).catch(
    () => null
  );
  if (!res) {
    return NextResponse.json({ error: 'Could not reach the monitoring service' }, { status: 503 });
  }
  if (!res.ok && res.status !== 404) {
    return NextResponse.json({ error: 'Could not stop monitoring that field' }, { status: 502 });
  }

  // Unbinding the field takes its deed commitment with it (same row); the
  // document records are a separate table and go explicitly.
  await removeFieldFromAccount(account.id, fieldId);
  await removeDocumentsForField(account.id, fieldId);
  const updated = (await findById(account.id))!;

  return NextResponse.json({
    removed: fieldId,
    retainedClaims,
    account: publicAccount(updated),
  });
}
