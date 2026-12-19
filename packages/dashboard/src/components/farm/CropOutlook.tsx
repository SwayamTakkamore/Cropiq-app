'use client';
import { AlertTriangle } from 'lucide-react';
import type { PredictionResult } from '@/lib/types';
import { useTranslations } from 'next-intl';
import { BAND_SOFT, BAND_TEXT, hazardKey, plainFactors, windowKey } from '@/lib/plain';

const SEVERITY_BAND: Record<string, 'healthy' | 'fair' | 'stressed' | 'critical'> = {
  low: 'healthy',
  moderate: 'fair',
  high: 'stressed',
  critical: 'critical',
};

/**
 * What is likely to happen to this crop, for the farmer.
 *
 * The prediction panel used to lead with "43%" and explain it with
 * "NDVI declining over 30 days" and "Water stress detected (NDMI)". The
 * percentage is a modelled harvest loss and it does not decide anything —
 * claims are settled on the measured indices, not on this — so it is stated
 * as a sentence rather than a headline figure, and the reasons are given in
 * words a farmer can check against what they see in the field.
 */
export function CropOutlook({ prediction }: { prediction: PredictionResult | null }) {
  const t = useTranslations('outlook');
  const tf = useTranslations('factors');
  const th = useTranslations('hazards');
  const tw = useTranslations('window');
  if (!prediction) return null;

  const reasons = plainFactors(prediction.contributing_factors);
  const impact = Math.round(prediction.yield_impact_pct);
  const hazards = prediction.hazards.filter((h) => h.severity !== 'low');

  return (
    <section className="card p-5">
      <h2 className="font-semibold">{t('title')}</h2>

      <p className="mt-2 text-[14px] leading-relaxed">
        {impact >= 10 ? t('loss', { pct: impact }) : t('normal')}
      </p>
      {prediction.low_confidence && (
        <p className="mt-1 text-[12.5px] text-ink-faint">{t('rough')}</p>
      )}

      {reasons.length > 0 && (
        <ul className="mt-4 space-y-1.5">
          {reasons.map((reason) => (
            <li key={reason} className="flex gap-2 text-[13.5px] text-ink-soft">
              <span className="text-ink-faint" aria-hidden>
                ·
              </span>
              {tf(reason)}
            </li>
          ))}
        </ul>
      )}

      {hazards.length > 0 && (
        <div className="mt-4 space-y-2 border-t pt-4">
          <h3 className="text-[12px] font-bold uppercase tracking-wider text-ink-faint">
            {t('watch')}
          </h3>
          {hazards.map((hazard, i) => {
            const band = SEVERITY_BAND[hazard.severity] ?? 'fair';
            const key = hazardKey(hazard.type);
            const when = windowKey(hazard.expected_window);
            return (
              <div
                key={`${hazard.type}-${i}`}
                className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 ${BAND_SOFT[band]}`}
              >
                <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${BAND_TEXT[band]}`} aria-hidden />
                <p className="text-[13.5px]">
                  <span className="font-semibold">
                    {key ? th(key) : hazard.type.replace(/_/g, ' ')}
                  </span>{' '}
                  {tw(when.key, { count: when.count })}
                  {hazard.probability >= 0.7 && ` — ${t('likely')}`}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <p className="mt-4 border-t pt-3 text-[11.5px] leading-relaxed text-ink-faint">
        {t('disclaimer')}
      </p>
    </section>
  );
}
