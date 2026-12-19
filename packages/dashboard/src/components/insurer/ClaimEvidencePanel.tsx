'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, Download, Eye, EyeOff, KeyRound, Loader2, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { api } from '@/lib/api';

// Leaflet touches `window` at module scope.
const ParcelPanel = dynamic(
  () => import('@/components/insurer/ParcelPanel').then((m) => ({ default: m.ParcelPanel })),
  { ssr: false, loading: () => <div className="h-[220px] rounded-xl shimmer" /> }
);

/**
 * One claim, in full — and an explicit statement of what is not here.
 *
 * An insurer settling a payout needs to be able to check the claim without
 * trusting this application. That means the verifier key fingerprint (compare
 * it against a key obtained independently), the ledger journal (heights and
 * transaction hashes that cannot be edited), and the on-chain eligibility read
 * straight from the contract.
 *
 * The "withheld" list is deliberately as prominent as the disclosed one. A
 * privacy boundary that is only described in a design document erodes one
 * convenient field at a time; showing it in the product is what keeps it
 * honest.
 */
export function ClaimEvidencePanel({
  claimHash,
  onClose,
}: {
  claimHash: string;
  onClose: () => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['claim-evidence', claimHash],
    queryFn: () => api.claimEvidence(claimHash),
    retry: false,
  });

  return (
    <section className="card overflow-hidden">
      <div className="flex items-start justify-between gap-3 border-b bg-zk-soft/40 px-5 py-3.5">
        <div>
          <p className="flex items-center gap-2 text-[13px] font-semibold text-zk-ink">
            <KeyRound className="h-4 w-4" aria-hidden />
            Claim
          </p>
          <p className="mt-0.5 break-all font-mono text-[11px] text-ink-soft">{claimHash}</p>
        </div>
        <button onClick={onClose} className="btn-ghost !px-2 !py-1" aria-label="Close">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div className="p-5">
        {isLoading && (
          <p className="flex items-center gap-2 text-[13.5px] text-ink-soft">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Reading the ledger…
          </p>
        )}

        {error && (
          <p role="alert" className="text-[13.5px] text-risk-critical">
            {(error as Error).message}
          </p>
        )}

        {data && (
          <div className="space-y-6">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-ink-faint">
                  Decision
                </dt>
                <dd
                  className={`text-[15px] font-bold ${
                    data.effectiveEligible ? 'text-risk-low' : 'text-ink-soft'
                  }`}
                >
                  {data.effectiveEligible ? 'Pay this claim' : 'Do not pay'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Field</dt>
                <dd className="text-[14px] font-medium">{data.claim.fieldId}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Status</dt>
                <dd className="text-[14px] font-medium capitalize">
                  {data.claim.verificationStatus.toLowerCase()}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Filed</dt>
                <dd className="text-[14px] font-medium">
                  {new Date(data.claim.timestamp).toISOString().slice(0, 10)}
                </dd>
              </div>
            </dl>

            {data.stateNote && (
              <p className="flex items-start gap-2 rounded-xl border border-risk-moderate/30 bg-risk-moderate/5 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[hsl(38_80%_30%)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                {data.stateNote}
              </p>
            )}

            {/* ── the audit detail, on request ──
                An insurer settling a claim needs the verdict. The material to
                check it independently has to exist, but putting a key
                fingerprint in front of someone approving a payout is our
                homework on their desk. */}
            <details className="group rounded-xl border">
              <summary className="cursor-pointer list-none px-4 py-3 text-[13px] font-medium text-ink-soft hover:text-ink">
                <span className="group-open:hidden">Show how to verify this independently</span>
                <span className="hidden group-open:inline">Hide verification detail</span>
              </summary>
              <div className="border-t p-4">
            <div className="rounded-xl border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[12px] font-bold uppercase tracking-wider text-ink-faint">
                    Verification key
                  </p>
                  <p className="mt-1.5 break-all font-mono text-[11.5px]">
                    {data.circuit.verifierKeySha256 ?? 'not available on this deployment'}
                  </p>
                  {data.circuit.verifierKeyBytes !== null && (
                    <p className="mt-1 text-[11.5px] text-ink-faint">
                      {data.circuit.verifierKeyBytes} bytes
                    </p>
                  )}
                </div>
                {data.circuit.available && (
                  <a
                    href={`/api/zk/circuits/${data.circuit.circuit}/verifier-key`}
                    className="btn-secondary shrink-0 !px-3 !py-1.5 text-[12.5px]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                    Download key
                  </a>
                )}
              </div>
              <p className="mt-3 text-[11.5px] leading-relaxed text-ink-faint">
                Compare this fingerprint against a key you compiled or obtained yourself. If it
                differs, these proofs were checked against a different contract than the one you
                audited — which is the only way this system could mislead you.
              </p>
            </div>

            {/* ── the ground this claim is about ── */}
            {data.parcel?.geometry && (
              <div>
                <p className="mb-2 text-[12px] font-bold uppercase tracking-wider text-ink-faint">
                  The farm
                </p>
                <ParcelPanel parcel={data.parcel} />
              </div>
            )}

            {/* ── journal ── */}
            {data.journal.length > 0 && (
              <div>
                <p className="text-[12px] font-bold uppercase tracking-wider text-ink-faint">
                  Record of what happened
                </p>
                <ol className="mt-2 space-y-2">
                  {data.journal.map((entry) => (
                    <li
                      key={`${entry.height}-${entry.type}`}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border px-3 py-2"
                    >
                      <span className="text-[13px] font-medium">
                        {entry.type.replace(/_/g, ' ').toLowerCase()}
                      </span>
                      <span className="text-[11.5px] text-ink-faint">block {entry.height}</span>
                      <span className="text-[11.5px] text-ink-faint">
                        {new Date(entry.at).toISOString().slice(0, 16).replace('T', ' ')}
                      </span>
                      <span className="ml-auto break-all font-mono text-[11px] text-ink-soft">
                        {entry.txHash.slice(0, 18)}…
                      </span>
                    </li>
                  ))}
                </ol>
                <p className="mt-2 text-[11.5px] leading-relaxed text-ink-faint">
                  This record can only be added to, never edited. Each entry has a fixed position,
                  and the same event cannot be written twice.
                </p>
              </div>
            )}

              </div>
            </details>

            {/* ── the boundary, stated ── */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-risk-low/30 bg-risk-low/5 p-4">
                <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-risk-low">
                  <Eye className="h-3 w-3" aria-hidden />
                  You can see
                </p>
                <ul className="mt-2 space-y-1.5">
                  {data.disclosed.map((item) => (
                    <li key={item} className="flex items-start gap-2 text-[12.5px] text-ink-soft">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-risk-low" aria-hidden />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border bg-sunken/60 p-4">
                <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-faint">
                  <EyeOff className="h-3 w-3" aria-hidden />
                  You cannot, by construction
                </p>
                <ul className="mt-2 space-y-1.5">
                  {data.withheld.map((item) => (
                    <li key={item} className="flex items-start gap-2 text-[12.5px] text-ink-soft">
                      <X className="mt-0.5 h-3 w-3 shrink-0 text-ink-faint" aria-hidden />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
