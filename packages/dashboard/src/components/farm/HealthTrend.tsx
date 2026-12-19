'use client';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import type { TimeSeriesPoint } from '@/lib/types';

/**
 * How the crop has changed over the season, as one line.
 *
 * The farmer's version of the index chart. Three overlaid series with a
 * -0.4 to 1 axis is a chart for someone who already knows what the series
 * are; this is the same greenness data rescaled so that the axis reads
 * "failed / cover starts / healthy" and the only question it answers is the
 * one a farmer has — is my crop getting better or worse, and am I below the
 * line where I can claim.
 */
export function HealthTrend({
  data,
  threshold,
}: {
  data: TimeSeriesPoint[];
  threshold: number | null;
}) {
  const t = useTranslations('trend');
  const line = threshold || 0.35;

  const points = useMemo(() => {
    const cutoff = Date.now() - 120 * 86_400_000;
    return data
      .filter((p) => new Date(p.date).getTime() >= cutoff && Number.isFinite(p.ndvi_mean))
      .map((p) => ({
        date: p.date,
        // Rescaled so the claim line is always the midpoint, whatever the
        // crop's threshold happens to be.
        health: Math.max(0, Math.min(100, (p.ndvi_mean / line / 2) * 100)),
        label: new Date(p.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      }));
  }, [data, line]);

  if (points.length < 2) {
    return (
      <p className="py-10 text-center text-[13.5px] text-ink-soft">{t('notEnough')}</p>
    );
  }

  const first = points[0].health;
  const last = points[points.length - 1].health;
  const direction =
    last > first + 6 ? t('improving') : last < first - 6 ? t('worse') : t('steady');

  return (
    <div>
      <p className="text-[13.5px] text-ink-soft">{t('summary', { direction })}</p>
      <div className="mt-3 h-[220px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: 4 }}>
            <defs>
              <linearGradient id="healthFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#22c55e" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#22c55e" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <XAxis
              dataKey="label"
              tick={{ fontSize: 11, fill: '#6b7280' }}
              tickLine={false}
              axisLine={false}
              minTickGap={40}
            />
            <YAxis
              domain={[0, 100]}
              ticks={[0, 50, 100]}
              tickFormatter={(v) =>
                v === 0 ? t('axisFailed') : v === 50 ? t('axisCover') : t('axisHealthy')
              }
              tick={{ fontSize: 11, fill: '#6b7280' }}
              tickLine={false}
              axisLine={false}
              width={52}
            />
            <ReferenceLine y={50} stroke="#ef4444" strokeDasharray="4 4" />
            <Area
              type="monotone"
              dataKey="health"
              stroke="#16a34a"
              strokeWidth={2.5}
              fill="url(#healthFill)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[12px] text-ink-faint">{t('coverLine')}</p>
    </div>
  );
}
