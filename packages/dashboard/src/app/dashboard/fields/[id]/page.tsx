'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Landmark, Loader2, ShieldCheck } from 'lucide-react';
import { CheckFieldButton } from '@/components/farm/CheckFieldButton';
import { CropHealth } from '@/components/farm/CropHealth';
import { CropOutlook } from '@/components/farm/CropOutlook';
import { HealthTrend } from '@/components/farm/HealthTrend';
import { RemoveField } from '@/components/farm/RemoveField';
import { CadastralSummary } from '@/components/farm/CadastralSummary';
import { api } from '@/lib/api';
import { useFieldSummaries, usePolicy, useTimeseries } from '@/hooks/useFieldData';
import { riskLevel } from '@/lib/types';
import dynamic from 'next/dynamic';

// Leaflet touches `window` at module scope, so it cannot be server-rendered.
const FieldMap = dynamic(
  () => import('@/components/farm/FieldMap').then((m) => ({ default: m.FieldMap })),
  { ssr: false, loading: () => <div className="h-[300px] rounded-2xl shimmer" /> }
);

const LEVEL_CHIP: Record<string, string> = {
  low: 'bg-risk-low/10 text-risk-low',
  moderate: 'bg-risk-moderate/12 text-[hsl(38_80%_32%)]',
  high: 'bg-risk-high/12 text-[hsl(22_80%_36%)]',
  critical: 'bg-risk-critical/10 text-risk-critical',
};

export default function FieldDetailPage() {
  const t = useTranslations('claim');
  const tn = useTranslations('nav');
  const tt = useTranslations('trend');
  const tc = useTranslations('common');
  const { id } = useParams<{ id: string }>();
  const { data: fields } = useFieldSummaries();
  // Derived before the queries below, which key off the field's crop.
  const field = fields?.find((f) => f.field_id === id) ?? null;
  const level = field ? riskLevel(field.risk) : null;

  const { data: series } = useTimeseries(id);
  const { data: policy } = usePolicy(id);
  const { data: latest } = useQuery({
    queryKey: ['latest', id],
    queryFn: () => api.getLatest(id),
    staleTime: 30_000,
  });
  const { data: preview } = useQuery({
    queryKey: ['claim-preview', id],
    queryFn: () => api.claimPreview(id),
    staleTime: 15_000,
    retry: false,
  });

  return (
    <div className="space-y-6">
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-soft hover:text-ink"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        {tn('allFields')}
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-bold">{field?.name ?? id}</h1>
            {level && <span className={`chip ${LEVEL_CHIP[level]}`}>{level}</span>}
          </div>
          <p className="mt-1 text-[13.5px] capitalize text-ink-soft">
            {field ? (
              <>
                {field.crop} · {field.area_ha} ha
                {field.cadastral?.survey_no && (
                  <>
                    {' · '}
                    <span className="inline-flex items-center gap-1 normal-case">
                      <Landmark className="h-3 w-3" aria-hidden />
                      Gat {field.cadastral.survey_no},{' '}
                      {field.cadastral.village_name_en ?? field.cadastral.village_name}
                    </span>
                  </>
                )}
                {field.planting_date && <> · sown {field.planting_date}</>}
                {latest && <> · observed {latest.date}</>}
              </>
            ) : (
              tc('loading')
            )}
          </p>
        </div>
        <CheckFieldButton fieldId={id} />
      </header>

      {latest ? (
        <CropHealth observation={latest} ndviThreshold={policy?.ndviThreshold ?? 0.3} />
      ) : (
        <div className="h-[190px] rounded-2xl shimmer" />
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section className="card p-5">
          <h2 className="font-semibold">{tt('title')}</h2>
          <div className="mt-2">
            <HealthTrend data={series ?? []} threshold={policy?.ndviThreshold ?? null} />
          </div>
        </section>

        <CropOutlook prediction={field?.prediction ?? null} />
      </div>

      <section className="card overflow-hidden">
        <div className="border-b bg-zk-soft/40 px-5 py-3.5">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-zk-ink">
            <ShieldCheck className="h-4 w-4" aria-hidden />
            {t('canI')}
          </p>
        </div>
        <div className="p-5">
          {!preview ? (
            <p className="flex items-center gap-2 text-[13.5px] text-ink-soft">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              {t('checking')}
            </p>
          ) : (
            <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <div>
                {/* The farmer needs to know whether they can claim and why —
                    not the basis-point threshold the circuit asserts on. */}
                <p className="text-[15px] leading-relaxed">
                  {preview.meetsThreshold
                    ? t('enough', { pct: Math.round(preview.loss.lossPct) })
                    : t('notEnough', {
                        pct: Math.round(preview.loss.lossPct),
                        threshold: Math.round(preview.insuredThresholdBps / 100),
                      })}
                </p>
              </div>
              <div className="md:text-right">
                {preview.alreadyClaimed ? (
                  <>
                    <span className="btn-ghost pointer-events-none">{t('already')}</span>
                    <p className="mt-1.5 text-[12px] text-ink-faint">{t('onePerSeason')}</p>
                  </>
                ) : preview.meetsThreshold ? (
                  <>
                    <Link href={`/dashboard/claims?field=${id}`} className="btn-zk !px-6 !py-3">
                      {t('make')}
                    </Link>
                    <p className="mt-1.5 text-[12px] text-ink-faint">{t('weDoRest')}</p>
                  </>
                ) : (
                  <>
                    <span className="btn-ghost pointer-events-none">{t('cannotYet')}</span>
                    <p className="mt-1.5 max-w-[230px] text-[12px] text-ink-faint md:ml-auto">
                      {t('notDamaged')}
                    </p>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {field && <FieldMap field={field} />}

      {/* Their own land record — survey number, area, khata, pot kharaba.
          Not jargon: this is the document a farmer already owns, and it is
          what tells them we are monitoring the right field. */}
      {field?.cadastral && (
        <CadastralSummary cadastral={field.cadastral} computedAreaHa={field.area_ha} />
      )}

      <section className="border-t pt-5">
        <RemoveField fieldId={id} fieldName={field?.name ?? id} />
      </section>
    </div>
  );
}
