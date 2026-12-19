'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, Landmark } from 'lucide-react';
import { cadastralLabel, riskLevel, type FieldSummary } from '@/lib/types';
import { plainHealth } from '@/lib/plain';

const TONE: Record<string, { dot: string; chip: string }> = {
  low: { dot: 'bg-risk-low', chip: 'bg-risk-low/10 text-risk-low' },
  moderate: { dot: 'bg-risk-moderate', chip: 'bg-risk-moderate/12 text-[hsl(38_80%_32%)]' },
  high: { dot: 'bg-risk-high', chip: 'bg-risk-high/12 text-[hsl(22_80%_36%)]' },
  critical: { dot: 'bg-risk-critical', chip: 'bg-risk-critical/10 text-risk-critical' },
};

export function FieldCard({ field }: { field: FieldSummary }) {
  const t = useTranslations('health');
  const tc = useTranslations('common');
  const tn = useTranslations('nav');
  const level = riskLevel(field.risk);
  const tone = TONE[level];
  const parcel = cadastralLabel(field.cadastral);
  // The card has no policy loaded, so the crop's own threshold is not to hand.
  // 0.35 is the mid-range insured level and only decides wording here.
  const health = plainHealth(field.latest_ndvi, 0.35);

  return (
    <Link
      href={`/dashboard/fields/${field.field_id}`}
      className="card group block p-5 transition-all hover:-translate-y-0.5 hover:shadow-lg"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold leading-tight">{field.name}</h3>
          <p className="mt-0.5 text-[12.5px] capitalize text-ink-soft">
            {field.crop} · {field.area_ha} ha
          </p>
          {parcel && (
            <p className="mt-1 flex items-center gap-1 text-[11.5px] text-ink-faint">
              <Landmark className="h-3 w-3 shrink-0" aria-hidden />
              {parcel}
            </p>
          )}
        </div>
        <span className={`chip ${tone.chip}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} />
          {level}
        </span>
      </div>

      {/* One sentence, not a row of figures. "NDVI 0.16" told the farmer
          nothing; the state of the crop is the whole point of the card. */}
      <p className="mt-4 text-[13.5px] leading-snug text-ink-soft">
        {health
          ? t(`crop${health.band.charAt(0).toUpperCase()}${health.band.slice(1)}`)
          : t('waiting')}
        {field.alerts > 0 && (
          <span className="text-ink-faint">
            {' · '}
            {tc('alerts', { count: field.alerts })}
          </span>
        )}
      </p>

      <p className="mt-3.5 flex items-center gap-1 text-[12px] font-medium text-brand opacity-0 transition-opacity group-hover:opacity-100">
        {tn('viewField')}
        <ArrowUpRight className="h-3 w-3" aria-hidden />
      </p>
    </Link>
  );
}
