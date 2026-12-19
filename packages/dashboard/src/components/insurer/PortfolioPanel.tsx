'use client';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FileCheck, Landmark, ShieldCheck, Users } from 'lucide-react';
import { api } from '@/lib/api';

/**
 * The insurer's book at a glance.
 *
 * Counts and rates only. An insurer needs to know their exposure and how it
 * is moving; none of that requires a single farmer's crop measurements, and
 * the moment it does the product stops being zero-knowledge in anything but
 * name.
 */
export function PortfolioPanel({ onSelectClaim }: { onSelectClaim?: (hash: string) => void }) {
  const { data: portfolio, isLoading } = useQuery({
    queryKey: ['portfolio'],
    queryFn: api.portfolio,
    staleTime: 30_000,
  });

  if (isLoading) {
    return (
      <div className="grid gap-4 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[92px] rounded-2xl shimmer" />
        ))}
      </div>
    );
  }

  if (!portfolio || portfolio.claims.total === 0) {
    return (
      <section className="card p-6 text-center">
        <p className="text-[14px] font-medium">No claims on the ledger yet</p>
        <p className="mt-1 text-[13px] text-ink-soft">
          Metrics appear here as claims are filed. Verification below works the moment one is.
        </p>
      </section>
    );
  }

  const { claims } = portfolio;
  const tiles = [
    {
      label: 'Claims filed',
      value: claims.total.toLocaleString(),
      hint: `${portfolio.fields} field${portfolio.fields === 1 ? '' : 's'}`,
      icon: FileCheck,
    },
    {
      label: 'Payout eligible',
      value: `${(portfolio.eligibilityRate * 100).toFixed(0)}%`,
      hint: `${claims.eligible} of ${claims.total}`,
      icon: ShieldCheck,
    },
    {
      label: 'Verified',
      value: `${(portfolio.verificationRate * 100).toFixed(0)}%`,
      hint: `${claims.pending} awaiting`,
      icon: Landmark,
    },
    {
      label: 'Farmers',
      value: portfolio.farmers.toLocaleString(),
      hint: 'distinct signing keys',
      icon: Users,
    },
  ];

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="card p-4">
            <div className="flex items-center gap-2 text-ink-faint">
              <tile.icon className="h-3.5 w-3.5" aria-hidden />
              <span className="text-[11px] font-bold uppercase tracking-wider">{tile.label}</span>
            </div>
            <p className="mt-2 text-3xl font-bold tabular-nums">{tile.value}</p>
            <p className="mt-0.5 text-[12px] text-ink-faint">{tile.hint}</p>
          </div>
        ))}
      </div>

      {portfolio.byMonth.length > 0 && (
        <section className="card p-5">
          <h2 className="font-semibold">Claims by month</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-soft">
            Filed against verified. A gap between them is work waiting on you, not on the farmer.
          </p>
          <div className="mt-4 h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={portfolio.byMonth} margin={{ top: 4, right: 8, bottom: 0, left: -18 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(0 0% 90%)" vertical={false} />
                <XAxis dataKey="month" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip
                  contentStyle={{ fontSize: 12, borderRadius: 12, border: '1px solid hsl(0 0% 88%)' }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="total" name="Filed" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="eligible" name="Eligible" fill="#22c55e" radius={[4, 4, 0, 0]} />
                <Bar dataKey="verified" name="Verified" fill="#6366f1" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      <ClaimTable onSelectClaim={onSelectClaim} />
    </div>
  );
}

function ClaimTable({ onSelectClaim }: { onSelectClaim?: (hash: string) => void }) {
  const { data: claims } = useQuery({
    queryKey: ['claims'],
    queryFn: api.claims,
    staleTime: 30_000,
  });

  if (!claims?.length) return null;

  return (
    <section className="card overflow-hidden">
      <div className="border-b px-5 py-3.5">
        <h2 className="font-semibold">Claims on the ledger</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-soft">
          Select one to see the proof and the verifier key it was checked against.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[13px]">
          <thead>
            <tr className="border-b text-[11px] uppercase tracking-wide text-ink-faint">
              <th className="px-5 py-2 text-left font-medium">Reference</th>
              <th className="px-3 py-2 text-left font-medium">Field</th>
              <th className="px-3 py-2 text-left font-medium">Filed</th>
              <th className="px-3 py-2 text-left font-medium">Eligible</th>
              <th className="px-5 py-2 text-left font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {claims.map((claim) => (
              <tr
                key={claim.claimHash}
                onClick={() => onSelectClaim?.(claim.claimHash)}
                className="cursor-pointer border-b last:border-0 transition-colors hover:bg-sunken"
              >
                <td className="px-5 py-2.5 font-mono text-[11.5px]">
                  {claim.claimHash.slice(0, 16)}…
                </td>
                <td className="px-3 py-2.5">{claim.fieldId}</td>
                <td className="px-3 py-2.5 text-ink-soft">
                  {new Date(claim.timestamp).toISOString().slice(0, 10)}
                </td>
                <td className="px-3 py-2.5">
                  <span
                    className={`chip ${
                      claim.payoutEligible
                        ? 'bg-risk-low/10 text-risk-low'
                        : 'bg-sunken text-ink-soft'
                    }`}
                  >
                    {claim.payoutEligible ? 'yes' : 'no'}
                  </span>
                </td>
                <td className="px-5 py-2.5">
                  <span
                    className={`chip ${
                      claim.verificationStatus === 'VERIFIED'
                        ? 'bg-zk-soft text-zk-ink'
                        : 'bg-risk-moderate/12 text-[hsl(38_80%_32%)]'
                    }`}
                  >
                    {claim.verificationStatus.toLowerCase()}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
