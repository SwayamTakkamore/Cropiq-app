'use client';
import { useState } from 'react';
import { VerifyPanel } from '@/components/insurer/VerifyPanel';
import { PortfolioPanel } from '@/components/insurer/PortfolioPanel';
import { ClaimEvidencePanel } from '@/components/insurer/ClaimEvidencePanel';
import { ClaimQueue } from '@/components/insurer/ClaimQueue';

/**
 * The insurer's three jobs, in the order they do them.
 *
 * Work the queue of claims that have arrived, check a reference someone has
 * handed them, and understand the book. The queue is first because it is the
 * one with a farmer waiting on the other end — claims land there by
 * themselves as they are filed, so nothing has to be forwarded by hand.
 */
export function InsurerWorkspace() {
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <div className="space-y-8">
      <section>
        <div className="mb-4">
          <p className="eyebrow">Needs your decision</p>
          <h2 className="mt-1 text-2xl font-bold">Claims</h2>
          <p className="mt-1.5 text-[14px] leading-relaxed text-ink-soft">
            Every claim on the ledger, newest first. Approving one runs the acknowledgeClaim
            circuit, which will not settle a claim the contract never found eligible and will not
            settle the same claim twice.
          </p>
        </div>
        <ClaimQueue onSelectClaim={setSelected} />
      </section>

      <section>
        <VerifyPanel />
      </section>

      {selected && (
        <ClaimEvidencePanel claimHash={selected} onClose={() => setSelected(null)} />
      )}

      <section>
        <div className="mb-4">
          <p className="eyebrow">Your book</p>
          <h2 className="mt-1 text-2xl font-bold">Portfolio</h2>
          <p className="mt-1 text-[14px] leading-relaxed text-ink-soft">
            Aggregate across every claim on the ledger. Counts and rates only — knowing your
            exposure never requires one farmer&apos;s crop measurements, and the moment it does
            this stops being zero-knowledge in anything but name.
          </p>
        </div>
        <PortfolioPanel onSelectClaim={setSelected} />
      </section>
    </div>
  );
}
