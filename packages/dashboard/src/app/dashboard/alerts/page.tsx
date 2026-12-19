'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Droplets, Sun, ThermometerSun, TrendingDown } from 'lucide-react';
import { useFieldSummaries } from '@/hooks/useFieldData';
import type { Hazard } from '@/lib/types';

interface AlertItem extends Hazard {
  id: string;
  fieldId: string;
  fieldName: string;
  impact: number;
  timestamp: string;
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, moderate: 2, low: 3 };

const TONE: Record<string, { border: string; chip: string; icon: string }> = {
  low: { border: 'border-l-risk-low', chip: 'bg-risk-low/10 text-risk-low', icon: 'text-risk-low' },
  moderate: {
    border: 'border-l-risk-moderate',
    chip: 'bg-risk-moderate/12 text-[hsl(38_80%_32%)]',
    icon: 'text-risk-moderate',
  },
  high: {
    border: 'border-l-risk-high',
    chip: 'bg-risk-high/12 text-[hsl(22_80%_36%)]',
    icon: 'text-risk-high',
  },
  critical: {
    border: 'border-l-risk-critical',
    chip: 'bg-risk-critical/10 text-risk-critical',
    icon: 'text-risk-critical',
  },
};

const ICONS: Record<string, typeof Droplets> = {
  drought: Sun,
  water_stress: Droplets,
  temperature_stress: ThermometerSun,
  yield_loss: TrendingDown,
};

const COPY: Record<string, string> = {
  drought:
    'Greenness has fallen below the healthy range for this crop. Consider irrigation if you can.',
  water_stress:
    'The crop is holding less water than it should. This is the earliest warning there is — it shows up a week or two before you can see damage in the field.',
  temperature_stress: 'It has been too hot for this crop for a sustained stretch.',
  yield_loss: 'Taken together, conditions point to a noticeably smaller harvest.',
};

const FILTERS = ['all', 'critical', 'high', 'moderate'] as const;

export default function AlertsPage() {
  const { data: fields, isLoading } = useFieldSummaries();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');

  const alerts = useMemo((): AlertItem[] => {
    const items: AlertItem[] = [];
    for (const f of fields ?? []) {
      for (const h of f.prediction?.hazards ?? []) {
        items.push({
          ...h,
          id: `${f.field_id}-${h.type}`,
          fieldId: f.field_id,
          fieldName: f.name,
          impact: f.impact,
          timestamp: f.prediction?.timestamp ?? new Date().toISOString(),
        });
      }
    }
    return items.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 4) - (SEVERITY_ORDER[b.severity] ?? 4));
  }, [fields]);

  const visible = alerts.filter((a) => filter === 'all' || a.severity === filter);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Early warning</p>
          <h1 className="mt-1 text-3xl font-bold">
            Alerts {alerts.length > 0 && <span className="text-ink-faint">({alerts.length})</span>}
          </h1>
          <p className="mt-1.5 text-[13.5px] text-ink-soft">
            Raised automatically from every satellite pass. Nobody has to ask for them.
          </p>
        </div>
        <div className="flex gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`rounded-lg px-3 py-1.5 text-[12.5px] font-medium capitalize transition-colors ${
                filter === f ? 'bg-ink text-white' : 'border bg-white text-ink-soft hover:bg-sunken'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </header>

      {isLoading && [0, 1].map((i) => <div key={i} className="h-28 rounded-2xl shimmer" />)}

      {!isLoading && visible.length === 0 && (
        <div className="card p-8 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-risk-low/10">
            <Sun className="h-5 w-5 text-risk-low" aria-hidden />
          </span>
          <p className="mt-3 font-semibold">All fields within normal range</p>
          <p className="mt-1 text-[13px] text-ink-soft">
            Monitoring continues automatically with every pass — you don&apos;t need to check back.
          </p>
        </div>
      )}

      <div className="space-y-3">
        {visible.map((alert) => {
          const tone = TONE[alert.severity] ?? TONE.moderate;
          const Icon = ICONS[alert.type] ?? Sun;
          return (
            <article key={alert.id} className={`card border-l-4 p-5 ${tone.border}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex gap-3">
                  <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${tone.icon}`} aria-hidden />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-semibold capitalize">{alert.type.replace(/_/g, ' ')}</h2>
                      <span className={`chip ${tone.chip}`}>{alert.severity}</span>
                      <span className="text-[13px] text-ink-soft">{alert.fieldName}</span>
                    </div>
                    <p className="mt-1.5 max-w-2xl text-[13.5px] leading-relaxed text-ink-soft">
                      {COPY[alert.type] ?? 'Conditions outside the normal range for this crop.'}
                    </p>
                    <p className="mt-2 text-[12.5px] text-ink-faint">
                      Predicted yield impact {alert.impact.toFixed(1)}% · confidence{' '}
                      {Math.round(alert.probability * 100)}% · window {alert.expected_window}
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Link href={`/dashboard/fields/${alert.fieldId}`} className="btn-ghost !py-2 !text-[13px]">
                    View field
                  </Link>
                  {(alert.severity === 'critical' || alert.severity === 'high') && (
                    <Link
                      href={`/dashboard/claims?field=${alert.fieldId}`}
                      className="btn-primary !py-2 !text-[13px]"
                    >
                      File claim
                    </Link>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
