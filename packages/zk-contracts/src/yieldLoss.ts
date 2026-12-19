/**
 * Crop loss derivation — the bridge from vegetation indices to the ZK witness.
 *
 * The farmer's field inputs drive a satellite read, which yields NDVI, EVI and
 * NDMI. Those three become a single yield-loss figure in basis points, and that
 * figure is what the circuit compares against the insured threshold.
 *
 * This derivation lives here, on the verifier's side of the boundary, and is
 * computed from satellite observations rather than accepted from the farmer.
 * That is deliberate: a claimant must not be able to choose the number their
 * own claim is judged against. The ML engine's prediction is shown to the
 * farmer as advice, but never becomes the witness — a model that drifts must
 * not be able to mint a payout.
 *
 * Grounded in FAO crop-water-response relationships:
 *   · NDVI below the crop's threshold indicates canopy failure (primary term)
 *   · NDMI below zero indicates leaf-water loss, the leading stress signal
 *   · EVI corroborates NDVI where canopy is dense and NDVI saturates
 */

export interface IndexTriple {
  ndvi: number;
  evi: number;
  ndmi: number;
}

export interface LossBreakdown {
  lossBps: number;
  lossPct: number;
  components: {
    canopyLossBps: number;
    waterStressBps: number;
    vigourLossBps: number;
  };
  ndviThreshold: number;
  explanation: string[];
}

const NDVI_THRESHOLDS: Record<string, number> = {
  wheat: 0.3,
  rice: 0.35,
  sugarcane: 0.4,
  maize: 0.35,
  cotton: 0.3,
  soybean: 0.35,
};

/** Healthy-canopy reference NDVI per crop — the yield-100% anchor. */
const NDVI_HEALTHY: Record<string, number> = {
  wheat: 0.75,
  rice: 0.78,
  sugarcane: 0.8,
  maize: 0.78,
  cotton: 0.72,
  soybean: 0.76,
};

const clampBps = (v: number) => Math.max(0, Math.min(10_000, Math.round(v)));

export function deriveLoss(indices: IndexTriple, crop = 'wheat'): LossBreakdown {
  const threshold = NDVI_THRESHOLDS[crop] ?? NDVI_THRESHOLDS.wheat;
  const healthy = NDVI_HEALTHY[crop] ?? NDVI_HEALTHY.wheat;
  const explanation: string[] = [];

  // 1. Canopy loss — how far NDVI has fallen from a healthy canopy toward bare
  //    soil, scaled so that reaching the threshold is already a serious loss.
  const canopyRatio = Math.max(0, (healthy - indices.ndvi) / Math.max(0.01, healthy));
  const canopyLossBps = clampBps(canopyRatio * 9_000);
  if (indices.ndvi < threshold) {
    explanation.push(
      `NDVI ${indices.ndvi.toFixed(2)} is below the ${threshold.toFixed(2)} threshold for ${crop}`
    );
  } else {
    explanation.push(`NDVI ${indices.ndvi.toFixed(2)} against a healthy ${healthy.toFixed(2)}`);
  }

  // 2. Water stress — NDMI below zero means leaf water content has collapsed.
  //    This is the leading indicator; it moves days before NDVI does.
  const waterStressBps = indices.ndmi < 0 ? clampBps(Math.min(0.35, -indices.ndmi) * 4_000) : 0;
  if (waterStressBps > 0) {
    explanation.push(`NDMI ${indices.ndmi.toFixed(2)} indicates leaf-water loss`);
  }

  // 3. Vigour corroboration — EVI resists saturation, so a low EVI alongside a
  //    low NDVI confirms the canopy reading rather than a soil artefact.
  const vigourLossBps = indices.evi < 0.25 ? clampBps((0.25 - Math.max(0, indices.evi)) * 3_000) : 0;
  if (vigourLossBps > 0) {
    explanation.push(`EVI ${indices.evi.toFixed(2)} confirms reduced canopy vigour`);
  }

  const lossBps = clampBps(canopyLossBps + waterStressBps + vigourLossBps);
  return {
    lossBps,
    lossPct: Math.round(lossBps / 100),
    components: { canopyLossBps, waterStressBps, vigourLossBps },
    ndviThreshold: threshold,
    explanation,
  };
}
