'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react';

/**
 * Removing a field is destructive and partly irreversible, so the second step
 * spells out exactly what goes and what stays rather than asking "are you
 * sure?" over a vague warning.
 */
export function RemoveField({ fieldId, fieldName }: { fieldId: string; fieldName: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/farm/fields/${fieldId}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Could not remove this field');
        setBusy(false);
        return;
      }
      await queryClient.invalidateQueries();
      router.push('/dashboard');
      router.refresh();
    } catch {
      setError('Could not reach the server. Nothing was removed.');
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <button
        onClick={() => setConfirming(true)}
        className="btn-ghost !text-[13px] text-ink-faint hover:!text-risk-critical"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden />
        Remove this field
      </button>
    );
  }

  return (
    <div className="card animate-in-up border-risk-critical/30 p-5">
      <div className="flex gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-risk-critical" aria-hidden />
        <div className="flex-1">
          <h3 className="font-semibold">Remove {fieldName}?</h3>

          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-risk-critical">
                This will be deleted
              </p>
              <ul className="mt-1.5 space-y-1 text-[13px] text-ink-soft">
                <li>· The field boundary</li>
                <li>· Its whole observation history</li>
                <li>· Its deed fingerprint and document record</li>
                <li>· All future monitoring and alerts</li>
              </ul>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">
                This will remain
              </p>
              <ul className="mt-1.5 space-y-1 text-[13px] text-ink-soft">
                <li>· Claims already filed, on the ledger</li>
                <li>· Their references stay verifiable</li>
              </ul>
              <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">
                Ledger records cannot be edited or removed — that permanence is what lets an
                insurer trust a settled claim years later. Nothing personal is on there: a
                commitment, a yes/no and a timestamp.
              </p>
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-3 text-[13px] text-risk-critical">
              {error}
            </p>
          )}

          <div className="mt-4 flex flex-wrap gap-2.5">
            <button
              onClick={remove}
              disabled={busy}
              className="btn !bg-risk-critical !text-white hover:brightness-110"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {busy ? 'Removing…' : 'Yes, remove this field'}
            </button>
            <button onClick={() => setConfirming(false)} disabled={busy} className="btn-ghost">
              Keep it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
