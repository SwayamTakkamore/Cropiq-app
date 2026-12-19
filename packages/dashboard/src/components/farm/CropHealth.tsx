'use client';
import { useTranslations } from 'next-intl';
import { Droplets, Leaf } from 'lucide-react';
import type { Observation } from '@/lib/types';
import { BAND_BG, BAND_SOFT, BAND_TEXT, plainHealth, plainMoisture } from '@/lib/plain';

/**
 * How the crop is doing, in one card.
 *
 * Replaces the three index tiles on the farmer's screen. Same measurements
 * underneath — the farmer gets the conclusion instead of the arithmetic.
 */
export function CropHealth({
  observation,
  ndviThreshold,
}: {
  observation: Observation;
  ndviThreshold: number;
}) {
  const t = useTranslations('health');
  const tm = useTranslations('moisture');
  const health = plainHealth(observation.ndvi.mean, ndviThreshold);
  const moisture = plainMoisture(observation.ndmi.mean);
  if (!health) return null;

  return (
    <section className={`card border p-6 ${BAND_SOFT[health.band]}`}>
      <div className="flex items-start gap-4">
        <span className={`mt-0.5 shrink-0 ${BAND_TEXT[health.band]}`}>
          <Leaf className="h-7 w-7" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className={`text-2xl font-bold leading-tight ${BAND_TEXT[health.band]}`}>
            {t(health.titleKey)}
          </h2>
          <p className="mt-1.5 text-[14px] leading-relaxed text-ink-soft">{t(health.detailKey)}</p>

          {/* A bar with the claim line marked, so "below the line" is a
              position rather than a number to compare. */}
          <div className="relative mt-4 h-2.5 overflow-hidden rounded-full bg-white/70">
            <div
              className={`h-full rounded-full ${BAND_BG[health.band]}`}
              style={{ width: `${health.score}%` }}
            />
            <span
              className="absolute top-0 h-full w-px bg-ink/35"
              style={{ left: '50%' }}
              aria-hidden
            />
          </div>
          <div className="mt-1.5 flex justify-between text-[11.5px] text-ink-faint">
            <span>{t('scaleFailed')}</span>
            <span>{t('scaleCover')}</span>
            <span>{t('scaleHealthy')}</span>
          </div>

          {moisture && (
            <p className="mt-4 flex items-center gap-2 border-t border-white/60 pt-3 text-[13.5px]">
              <Droplets className={`h-4 w-4 shrink-0 ${BAND_TEXT[moisture.band]}`} aria-hidden />
              {tm(moisture.key)}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
