'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BadgeCheck, Clock, Inbox, Loader2, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import type { Claim } from '@/lib/types';

/**
 * Every claim on the ledger, newest first, with what the insurer can do about
 * it.
 *
 * The verify panel answers "is this reference real" for a claim someone has
 * handed you. This is the other direction: claims arrive here by themselves as
 * farmers file them, so an assessor has a queue to work rather than a box to
 * paste into.
 *
 * Approving runs the acknowledgeClaim circuit. That matters more than it
 * looks: the circuit asserts the claim is eligible on the contract's own
 * ledger and that it has not been acknowledged before, so this button cannot
 * pay a claim the contract never found eligible, and cannot pay one twice —
 * regardless of what this dashboard is asked to do.
 */
const STATUS: Record<
  Claim['verificationStatus'],
  { label: string; chip: string; icon: typeof Clock }
> = {
  PENDING: { label: 'Awaiting review', chip: 'bg-risk-moderate/12 text-[hsl(38_80%_32%)]', icon: Clock },
  VERIFIED: { label: 'Proof checked', chip: 'bg-zk-soft text-zk-ink', icon: ShieldCheck },
  APPROVED: { label: 'Approved', chip: 'bg-risk-low/12 text-risk-low', icon: BadgeCheck },
};

export function ClaimQueue({ onSelectClaim }: { onSelectClaim: (hash: string) => void }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: claims, isLoading } = useQuery({
    queryKey: ['claims'],
    queryFn: () => api.claims(),
    // Claims arrive while an assessor is looking at the screen; this is the
    // difference between a queue and a report.
    refetchInterval: 15_000,
  });

  async function approve(hash: string) {
    setBusy(hash);
    setError(null);
    try {
      await api.approveClaim(hash);
      await queryClient.invalidateQueries();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not approve that claim.');
    } finally {
      setBusy(null);
    }
  }

  if (isLoading) {
    return <div className="h-[220px] rounded-2xl shimmer" />;
  }

  if (!claims?.length) {
    return (
      <div className="card flex flex-col items-center gap-2 p-10 text-center">
        <Inbox className="h-6 w-6 text-ink-faint" aria-hidden />
        <p className="text-[14px] font-medium">No claims yet</p>
        <p className="max-w-sm text-[13px] text-ink-soft">
          Claims appear here the moment a farmer files one. Nothing needs to be forwarded to you.
        </p>
      </div>
    );
  }

  return (
    <div className="card overflow-hidden">
      {error && (
        <p role="alert" className="border-b bg-risk-critical/5 px-5 py-2.5 text-[13px] text-risk-critical">
          {error}
        </p>
      )}
      <ul className="divide-y">
        {claims.map((claim) => {
          const status = STATUS[claim.verificationStatus] ?? STATUS.PENDING;
          const StatusIcon = status.icon;
          const settled = claim.verificationStatus === 'APPROVED';
          return (
            <li key={claim.claimHash} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => onSelectClaim(claim.claimHash)}
                    className="truncate font-mono text-[12.5px] font-medium text-zk-ink hover:underline"
                    title="Open the full evidence for this claim"
                  >
                    {claim.claimHash.slice(0, 20)}…
                  </button>
                  <span className={`chip ${status.chip}`}>
                    <StatusIcon className="h-3 w-3" aria-hidden />
                    {status.label}
                  </span>
                  {!claim.payoutEligible && (
                    <span className="chip bg-sunken text-ink-soft">Not eligible</span>
                  )}
                </div>
                <p className="mt-0.5 text-[12px] text-ink-faint">
                  {claim.fieldId} · filed {new Date(claim.timestamp).toLocaleString('en-IN')}
                </p>
              </div>

              <div className="flex gap-2">
                <button onClick={() => onSelectClaim(claim.claimHash)} className="btn-ghost !py-1.5 !text-[12.5px]">
                  Evidence
                </button>
                <button
                  onClick={() => approve(claim.claimHash)}
                  disabled={settled || busy === claim.claimHash || !claim.payoutEligible}
                  className="btn-zk !px-4 !py-1.5 !text-[12.5px] disabled:opacity-50"
                  title={
                    settled
                      ? 'Already settled — the circuit will not acknowledge a claim twice.'
                      : !claim.payoutEligible
                        ? 'The contract did not find this claim eligible.'
                        : 'Acknowledge this claim on-chain and release the payout'
                  }
                >
                  {busy === claim.claimHash ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : null}
                  {settled ? 'Approved' : 'Approve'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
