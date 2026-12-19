'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, ShieldCheck, Wallet } from 'lucide-react';
import { api } from '@/lib/api';
import { useAccount } from '@/hooks/useFieldData';

/**
 * The farmer's Midnight identity.
 *
 * Created at onboarding and used ever since — every farm registration and
 * every claim is signed against it — but until now it was never shown. A
 * farmer whose payout depends on an address they have never seen has been
 * asked to trust something invisible.
 *
 * The address is a shielded Midnight address, not a bank account: it is what
 * the circuit checks ownership against, so a claim signed by any other key is
 * rejected regardless of who files it.
 */
export function WalletPanel() {
  const { data: account } = useAccount();
  const [copied, setCopied] = useState(false);

  const { data: ledger } = useQuery({
    queryKey: ['ledger-status'],
    queryFn: api.getLedgerStatus,
    staleTime: 60_000,
    retry: false,
  });

  const address = account?.walletAddress;
  if (!address) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard blocked — the address is on screen either way */
    }
  };

  return (
    <section className="card overflow-hidden">
      <div className="border-b bg-zk-soft/40 px-5 py-3.5">
        <p className="flex items-center gap-2 text-[13px] font-semibold text-zk-ink">
          <Wallet className="h-4 w-4" aria-hidden />
          Your wallet
        </p>
      </div>

      <div className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">
              Midnight address
            </p>
            <p className="mt-1.5 break-all font-mono text-[12.5px]">{address}</p>
          </div>
          <button onClick={copy} className="btn-secondary shrink-0 !px-3 !py-1.5 text-[12.5px]">
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" aria-hidden />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden />
                Copy
              </>
            )}
          </button>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Fields bound</dt>
            <dd className="text-[15px] font-semibold tabular-nums">
              {account?.fieldIds?.length ?? 0}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Network</dt>
            <dd className="text-[15px] font-semibold">{ledger?.network ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Ledger block</dt>
            <dd className="text-[15px] font-semibold tabular-nums">
              {ledger?.blockHeight?.toLocaleString() ?? '—'}
            </dd>
          </div>
        </dl>

        <p className="mt-5 flex items-start gap-2 text-[11.5px] leading-relaxed text-ink-faint">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          This address signs every farm registration and every claim you file. The circuit checks
          ownership against it, so a claim signed by any other key is rejected — including one
          filed by us. Your secret key never leaves your device and is not stored on our servers.
        </p>
      </div>
    </section>
  );
}
