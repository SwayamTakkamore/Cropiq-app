'use client';
import { useTranslations } from 'next-intl';
import { BadgeCheck, Clock, ShieldCheck } from 'lucide-react';
import type { Claim } from '@/lib/types';

/**
 * The farmer's own claim history.
 *
 * This used to be a ledger table: claim hash, field id, VERIFIED, eligible
 * yes/no, and a box to search hashes in. None of that is a farmer's language,
 * and a 64-character hash is not something anyone can check by eye. What they
 * actually want to know is which field, when, and what happened next.
 *
 * The reference is still shown, small and last, because it is what an insurer
 * asks for on the phone — but it is no longer the first column.
 */
const STATUS = {
  APPROVED: { key: 'approved', chip: 'bg-risk-low/12 text-risk-low', icon: BadgeCheck },
  VERIFIED: { key: 'verified', chip: 'bg-zk-soft text-zk-ink', icon: ShieldCheck },
  PENDING: { key: 'pending', chip: 'bg-risk-moderate/12 text-[hsl(38_80%_32%)]', icon: Clock },
} as const;

export function ClaimTable({ claims }: { claims: Claim[] }) {
  const t = useTranslations('history');

  if (claims.length === 0) {
    return (
      <div className="card p-8 text-center">
        <p className="text-[14px] font-medium">{t('none')}</p>
        <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-ink-soft">
          {t('noneHint')}
        </p>
      </div>
    );
  }

  return (
    <ul className="card divide-y overflow-hidden">
      {claims.map((claim) => {
        const status = STATUS[claim.verificationStatus] ?? STATUS.PENDING;
        const StatusIcon = status.icon;
        return (
          <li key={claim.claimHash} className="flex flex-wrap items-center gap-3 px-5 py-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{claim.fieldId}</p>
              <p className="mt-0.5 text-[12.5px] text-ink-soft">
                {t('filed')} {new Date(claim.timestamp).toLocaleDateString()}
              </p>
              {/* Kept, but demoted: the farmer never needs to read it, only to
                  read it out if someone asks. */}
              <p className="mt-1 select-all font-mono text-[11px] text-ink-faint">
                {t('reference')} {claim.claimHash.slice(0, 12)}…
              </p>
            </div>
            <span className={`chip ${status.chip}`}>
              <StatusIcon className="h-3.5 w-3.5" aria-hidden />
              {t(status.key)}
            </span>
            {!claim.payoutEligible && (
              <span className="chip bg-sunken text-ink-soft">{t('notEligible')}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
