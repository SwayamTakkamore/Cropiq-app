export interface IndexStats {
  mean: number;
  std: number;
  min: number;
  max: number;
  median: number;
}

export interface BandMeans {
  red: number;
  green: number;
  blue: number;
  nir: number;
  swir: number;
}

export interface Observation {
  field_id: string;
  date: string;
  ndvi: IndexStats;
  evi: IndexStats;
  ndmi: IndexStats;
  bands: BandMeans | null;
  cloud_cover_pct: number;
  pixel_count: number;
  scene_id: string;
  source: string;
  anomaly_z: number;
  stale: boolean;
  low_confidence: boolean;
}

export interface TimeSeriesPoint {
  date: string;
  ndvi_mean: number;
  ndvi_median: number;
  evi_mean: number;
  ndmi_mean: number;
  stale: boolean;
  low_confidence: boolean;
}

/**
 * Where a field sits in the land-records system.
 *
 * Present when the farmer selected their parcel by survey number rather than
 * typing a coordinate. `plot_id` is unique across the taluka, which is what
 * lets the registry refuse a second field on the same parcel.
 */
export interface CadastralRef {
  plot_id: string;
  survey_no: string | null;
  /** The portal's own stable key for this parcel. */
  plot_uid?: string | null;
  village_code: string;
  village_name: string | null;
  village_name_en: string | null;
  taluka_name: string | null;
  taluka_name_en: string | null;
  district_name: string | null;
  /** The area the land record states, which may differ slightly from the area
   *  computed from the geometry. Both are kept so a mismatch stays visible. */
  area_ha: number | null;
  /** The record's *cultivable* area, hectares. Zero where a plot is booked
   *  entirely as kharaba, so it is not a plot size. */
  area_reported_ha?: number | null;
  /** Uncultivable area, hectares. Reported per khata rather than per plot, so
   *  it can exceed the plot's own area and is never subtracted from one. */
  pot_kharaba_ha?: number | null;
  owner_names?: string[];
  n_owners?: number;
  khata_no?: string[];
  n_holders?: number;
}

export interface Field {
  field_id: string;
  name: string;
  crop: string;
  geometry: { type: 'Polygon'; coordinates: number[][][] };
  bbox: number[];
  area_ha: number;
  planting_date: string | null;
  owner_pk: string | null;
  last_updated: string | null;
  latest_ndvi: number | null;
  latest_bands: BandMeans | null;
  cadastral?: CadastralRef | null;
}

/** "Gat 84/1 · Pachgaon" — how a farmer and a patwari both refer to the land. */
export function cadastralLabel(cadastral?: CadastralRef | null): string | null {
  if (!cadastral?.survey_no) return null;
  const village = cadastral.village_name_en ?? cadastral.village_name;
  return village ? `Gat ${cadastral.survey_no} · ${village}` : `Gat ${cadastral.survey_no}`;
}

/**
 * Standard false-colour composite: near-infrared drives the red channel, the
 * red band drives green, and green drives blue. Healthy vegetation reflects
 * strongly in NIR and so appears vivid red; bare or stressed ground appears
 * grey-brown. This is the rendering agronomists actually read.
 */
export function fccColour(bands: BandMeans | null): string {
  if (!bands) return '#3f3f46';
  // Reflectance runs roughly 0–0.5 over land; stretch that to the byte range.
  const stretch = (v: number) => Math.round(Math.max(0, Math.min(1, v / 0.45)) * 255);
  return `rgb(${stretch(bands.nir)}, ${stretch(bands.red)}, ${stretch(bands.green)})`;
}

export interface Hazard {
  type: string;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  probability: number;
  expected_window: string;
}

export interface PredictionResult {
  field_id: string;
  yield_impact_pct: number;
  confidence_interval: [number, number];
  contributing_factors: string[];
  hazards: Hazard[];
  model_version: string;
  training_data_source: string;
  low_confidence: boolean;
  warnings: string[];
  timestamp: string;
}

export interface ForecastPoint {
  horizon_days: number;
  date: string;
  ndvi: number;
  evi: number;
  ndmi: number;
}

/**
 * Where the indices are heading, as opposed to where they are.
 *
 * `persistence` is carried alongside deliberately: vegetation changes slowly,
 * so "the same as today" is a strong baseline, and a forecast should be read
 * against it rather than on its own.
 */
export interface ForecastResult {
  field_id: string;
  from_date: string;
  observations_used: number;
  latest: { ndvi: number; evi: number; ndmi: number };
  persistence: { ndvi: number; evi: number; ndmi: number };
  forecast: ForecastPoint[];
  ndvi_threshold: number;
  /** Forecast days until NDVI crosses the insured threshold, if it does. */
  days_until_threshold: number | null;
  /** NDMI falling faster than NDVI — leaf water goes before chlorophyll does,
   *  which is the whole basis of the early warning. */
  moisture_leading: boolean;
  model_version: string;
  skill_vs_persistence: number | null;
  /** Per index, whether the trained model or plain persistence is served.
   *  Decided during training on a validation period: where the model did not
   *  beat "no change", persistence is the honest answer. */
  served_by?: Record<string, 'model' | 'persistence'>;
  /** Observed change per 10 days across the history window. The early warning
   *  reads these rather than the forecast — the claim is that moisture has
   *  already turned, which is a measurement. */
  recent_slope?: Record<string, number>;
}

export interface Claim {
  claimHash: string;
  fieldId: string;
  farmerPublicKey: string;
  payoutEligible: boolean;
  timestamp: string;
  txHash: string;
  verificationStatus: 'PENDING' | 'VERIFIED' | 'APPROVED';
}

/** Aggregate over the insurer's whole book. Counts only — an insurer needs
 *  their exposure, which never requires one farmer's crop measurements. */
export interface Portfolio {
  claims: { total: number; eligible: number; declined: number; verified: number; pending: number };
  eligibilityRate: number;
  verificationRate: number;
  farmers: number;
  fields: number;
  byMonth: Array<{ month: string; total: number; eligible: number; verified: number }>;
  latestClaim: string | null;
}

export interface CircuitKey {
  circuit: string;
  /** What an insurer compares against a key obtained independently. A
   *  mismatch means the proofs were checked against a different contract. */
  verifierKeySha256: string | null;
  verifierKeyBytes: number | null;
  available: boolean;
}

export interface ClaimEvidence {
  claim: Claim;
  /** Live read from the contract's ledger ADT. */
  onChainEligible: boolean;
  /** From the persisted journal projection. */
  ledgerEligible: boolean;
  /** What to act on. The two above can disagree when the prover process has
   *  restarted since the proof was made — a deployment property, not a
   *  verdict, so it is stated rather than hidden behind an `||`. */
  effectiveEligible: boolean;
  stateNote: string | null;
  circuit: CircuitKey;
  journal: Array<{ type: string; height: number; txHash: string; at: string }>;
  disclosed: string[];
  withheld: string[];
  /** The parcel this claim is against, from the land record. Public
   *  information — never crop measurements. */
  parcel?: {
    survey_no: string | null;
    village_name_en: string | null;
    village_name: string | null;
    taluka_name_en: string | null;
    district_name: string | null;
    area_ha: number | null;
    geometry: { type: string; coordinates: number[][][] };
  } | null;
}

export interface Policy {
  policyId: string;
  fieldId: string;
  active: boolean;
  ndviThreshold: number;
  coverageStart: string;
  coverageEnd: string;
}

export interface Registration {
  registered: boolean;
  farmerPublicKey?: string;
}

export interface FieldSummary extends Field {
  risk: number;
  impact: number;
  alerts: number;
  prediction: PredictionResult | null;
}

export type RiskLevel = 'low' | 'moderate' | 'high' | 'critical';

export function riskLevel(risk: number): RiskLevel {
  if (risk < 0.15) return 'low';
  if (risk < 0.3) return 'moderate';
  if (risk < 0.5) return 'high';
  return 'critical';
}

export const RISK_COLORS: Record<RiskLevel, string> = {
  low: '#22c55e',
  moderate: '#eab308',
  high: '#f97316',
  critical: '#ef4444',
};
