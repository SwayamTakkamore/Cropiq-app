'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Plus, RefreshCw, Satellite } from 'lucide-react';
import { FieldCard } from '@/components/farm/FieldCard';
import { useFieldSummaries, useLedgerStatus } from '@/hooks/useFieldData';
import { riskLevel } from '@/lib/types';

const RiskMap = dynamic(() => import('@/components/RiskMap').then((m) => ({ default: m.RiskMap })), {
  ssr: false,
  loading: () => <div className="h-[420px] w-full rounded-2xl shimmer" />,
});

export default function OverviewPage() {
  const t = useTranslations('overview');
  const tn = useTranslations('nav');
  const { data: fields, isLoading, isError, refetch, isFetching } = useFieldSummaries();
  const { data: ledger } = useLedgerStatus();

  const list = fields ?? [];
  const critical = list.filter((f) => riskLevel(f.risk) === 'critical' || riskLevel(f.risk) === 'high');
  const lastPass = list.find((f) => f.last_updated)?.last_updated ?? null;
  const daysAgo = lastPass
    ? Math.floor((Date.now() - new Date(lastPass).getTime()) / 86_400_000)
    : null;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">{t('eyebrow')}</p>
          <h1 className="mt-1 text-3xl font-bold">{t('title')}</h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-soft">
            <Satellite className="h-3.5 w-3.5" aria-hidden />
            {lastPass ? (
              <>
                {t('lastPass', { date: lastPass })}
                {daysAgo !== null && (
                  <> · {daysAgo === 0 ? t('today') : t('daysAgo', { count: daysAgo })}</>
                )}
              </>
            ) : (
              t('waitingFirst')
            )}
            {ledger && (
              <span className="text-ink-faint">
                · ledger block {ledger.blockHeight.toLocaleString()}
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => refetch()} className="btn-ghost" disabled={isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} aria-hidden />
            {t('refresh')}
          </button>
          <Link href="/dashboard/fields/new" className="btn-primary">
            <Plus className="h-4 w-4" aria-hidden />
            {tn('addField')}
          </Link>
        </div>
      </header>

      {critical.length > 0 && (
        <div className="card flex flex-wrap items-center gap-3 border-risk-critical/25 bg-risk-critical/[0.04] p-4">
          <AlertTriangle className="h-4.5 w-4.5 shrink-0 text-risk-critical" aria-hidden />
          <p className="flex-1 text-[14px]">
            <span className="font-semibold text-risk-critical">{t('actionNeeded')} · </span>
            {t('stressed', { names: critical.map((f) => f.name).join(', ') })}
          </p>
          <Link href="/dashboard/alerts" className="btn-ghost !py-2 !text-[13px]">
            {t('seeAlerts')}
          </Link>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <section>
          <RiskMap fields={list} />
        </section>

        <section>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[13px] font-bold uppercase tracking-wider text-ink-faint">
              {t('fieldsByRisk')}
            </h2>
            <span className="text-[12px] text-ink-faint">{t('total', { count: list.length })}</span>
          </div>
          <div className="space-y-3 lg:max-h-[380px] lg:overflow-y-auto lg:pr-1">
            {isLoading &&
              [0, 1, 2].map((i) => <div key={i} className="h-[140px] rounded-2xl shimmer" />)}
            {list.map((f) => (
              <FieldCard key={f.field_id} field={f} />
            ))}
            {isError && (
              <div className="card p-5 text-[13.5px] text-ink-soft">
                We couldn&apos;t reach the monitoring service. Nothing is shown rather than
                something wrong.
                <button onClick={() => refetch()} className="mt-2 block font-semibold text-brand">
                  Try again
                </button>
              </div>
            )}
            {!isLoading && !isError && list.length === 0 && (
              <div className="card p-6 text-center">
                <p className="font-semibold">No fields yet</p>
                <p className="mt-1 text-[13px] text-ink-soft">
                  Add your first field to start monitoring.
                </p>
                <Link href="/dashboard/fields/new" className="btn-primary mt-4">
                  <Plus className="h-4 w-4" aria-hidden />
                  Add a field
                </Link>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
