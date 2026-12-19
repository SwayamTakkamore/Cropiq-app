/**
 * Plain language for farmer-facing screens.
 *
 * NDVI, EVI and NDMI are how the system measures a crop, not how a farmer
 * talks about one. A number like "NDMI -0.26" tells the person who owns the
 * field nothing they can act on, and a screen full of them reads as a reason
 * to distrust the whole thing.
 *
 * Everything here converts a measurement into something a farmer already
 * knows: is the crop healthy, is it drying out, is it worse than a normal
 * year. The underlying values are unchanged and still drive the proof — this
 * only decides what gets shown.
 *
 * The insurer's screens deliberately do not use this. An assessor needs the
 * actual indices to judge a claim.
 *
 * Every function here returns a message *key*, never a sentence. The wording
 * lives in messages/*.json so the same logic serves Marathi, Hindi and
 * English — and so a translator can change how something is said without
 * touching how it is decided.
 */

export type HealthBand = 'healthy' | 'fair' | 'stressed' | 'critical';

export interface PlainHealth {
  band: HealthBand;
  /** Key under `health` for the headline the farmer reads first. */
  titleKey: HealthBand;
  /** Key under `health` for one sentence on what it means for them. */
  detailKey: string;
  /** 0-100, for a bar. Not a percentage of anything real — a position between
   *  "crop failed" and "as good as this crop gets". */
  score: number;
}

/**
 * Crop health from greenness, judged against the threshold this crop is
 * insured at rather than an absolute scale — 0.35 is a failed wheat crop and a
 * respectable one for a young cotton stand.
 */
export function plainHealth(ndvi: number | null, threshold: number): PlainHealth | null {
  if (ndvi === null || !Number.isFinite(ndvi)) return null;

  const ratio = ndvi / (threshold || 0.35);
  const band: HealthBand =
    ratio >= 1.4 ? 'healthy' : ratio >= 1 ? 'fair' : ratio >= 0.6 ? 'stressed' : 'critical';

  // The claim threshold sits at the middle of the bar, so "above the line" and
  // "below the line" are visible without reading a number.
  const score = Math.max(2, Math.min(100, Math.round((ratio / 2) * 100)));

  return { band, titleKey: band, detailKey: `${band}Detail`, score };
}

/** Leaf moisture, as a farmer would describe the ground. */
export function plainMoisture(ndmi: number | null): { key: string; band: HealthBand } | null {
  if (ndmi === null || !Number.isFinite(ndmi)) return null;
  if (ndmi < -0.1) return { key: 'veryDry', band: 'critical' };
  if (ndmi < 0) return { key: 'dryingOut', band: 'stressed' };
  if (ndmi < 0.15) return { key: 'normal', band: 'fair' };
  return { key: 'good', band: 'healthy' };
}

/**
 * Why the system thinks what it thinks, without naming an index.
 *
 * The codes come from the ML engine. Anything unmapped is dropped rather than
 * shown raw — "low_vegetation_index" on a farmer's screen is worse than
 * saying nothing.
 */
const KNOWN_FACTORS = new Set([
  'ndvi_decline_30d',
  'historical_anomaly',
  'water_stress',
  'rainfall_anomaly',
  'temperature_stress',
  'low_vegetation_index',
  'within_normal_range',
]);

export function plainFactors(codes: string[]): string[] {
  return codes.filter((code) => KNOWN_FACTORS.has(code));
}

/** Hazards we have wording for. Anything else is shown as its raw type
 *  rather than a half-translated guess. */
const KNOWN_HAZARDS = new Set([
  'drought',
  'water_stress',
  'temperature_stress',
  'yield_loss',
  'flood',
  'pest',
  'hail',
]);

export function hazardKey(type: string): string | null {
  return KNOWN_HAZARDS.has(type) ? type : null;
}

/** "in the next two weeks" rather than "next 14 days", as a key plus the
 *  count the message needs. */
export function windowKey(window: string): { key: string; count: number } {
  const match = window.match(/(\d+)\s*days?/i);
  if (match) {
    const days = Number(match[1]);
    if (days <= 7) return { key: 'week', count: 1 };
    if (days <= 16) return { key: 'fortnight', count: 2 };
    return { key: 'months', count: Math.round(days / 30) };
  }
  return { key: 'season', count: 1 };
}

export const BAND_TEXT: Record<HealthBand, string> = {
  healthy: 'text-risk-low',
  fair: 'text-risk-moderate',
  stressed: 'text-risk-high',
  critical: 'text-risk-critical',
};

export const BAND_BG: Record<HealthBand, string> = {
  healthy: 'bg-risk-low',
  fair: 'bg-risk-moderate',
  stressed: 'bg-risk-high',
  critical: 'bg-risk-critical',
};

export const BAND_SOFT: Record<HealthBand, string> = {
  healthy: 'border-risk-low/25 bg-risk-low/[0.06]',
  fair: 'border-risk-moderate/25 bg-risk-moderate/[0.06]',
  stressed: 'border-risk-high/25 bg-risk-high/[0.06]',
  critical: 'border-risk-critical/25 bg-risk-critical/[0.05]',
};
