import type {
  CircuitKey,
  Claim,
  ClaimEvidence,
  Field,
  ForecastResult,
  Observation,
  Policy,
  Portfolio,
  PredictionResult,
  Registration,
  TimeSeriesPoint,
} from './types';

class ApiError extends Error {
  /** True only when a Compact circuit assert rejected the inputs — as opposed
   *  to a request that never reached the circuit. The distinction matters:
   *  one means "no honest proof exists", the other means "we sent it wrong". */
  readonly constraintFailure: boolean;

  /** Seconds until the request would be accepted, from Retry-After. Lets a
   *  rate-limited action count down rather than just refuse. */
  readonly retryAfter: number | null;

  constructor(
    public status: number,
    message: string,
    body?: Record<string, unknown>,
    retryAfter?: number | null
  ) {
    super(message);
    this.constraintFailure = body?.constraintFailure === true;
    this.retryAfter = retryAfter ?? null;
  }
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let detail = res.statusText;
    let body: Record<string, unknown> | undefined;
    try {
      body = (await res.json()) as Record<string, unknown>;
      detail = (body.error as string) ?? (body.detail as string) ?? detail;
    } catch {
      /* non-JSON error body */
    }
    const retryAfter = Number(res.headers.get('Retry-After'));
    throw new ApiError(
      res.status,
      detail,
      body,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
    );
  }
  return res.json();
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  // ── satellite ────────────────────────────────────────────────────────────
  /** Only the signed-in farmer's fields. Goes through the dashboard so the
   *  filtering happens on the server — /api/satellite/* is an unauthenticated
   *  rewrite, and filtering someone else's fields out in the browser means
   *  they were sent to the browser first. */
  getFields: () => http<Field[]>('/api/farm/fields'),
  getTimeseries: (fieldId: string) => http<TimeSeriesPoint[]>(`/api/satellite/timeseries/${fieldId}`),
  getLatest: (fieldId: string) => http<Observation>(`/api/satellite/latest/${fieldId}`),
  refreshField: (fieldId: string) => http<Observation>('/api/satellite/ingest', json({ field_id: fieldId })),

  // ── ml (advisory only — never gates a payout) ────────────────────────────
  predict: (field: Field, latest: Observation) =>
    http<PredictionResult>(
      '/api/ml/predict',
      json({
        field_id: field.field_id,
        crop: field.crop,
        low_confidence: latest.low_confidence,
        indices: {
          ndvi: latest.ndvi,
          evi: latest.evi,
          ndmi: latest.ndmi,
          ndvi_anomaly: latest.anomaly_z,
          doy: dayOfYear(latest.date),
        },
      })
    ),

  /** Where the indices are heading. Advisory, like every ML output here —
   *  a payout is decided by the circuit against measured values, never by a
   *  forecast. */
  forecast: (fieldId: string, crop: string) =>
    http<ForecastResult>('/api/ml/forecast', json({ field_id: fieldId, crop })),

  forecastInfo: () =>
    http<{ available: boolean; skill_vs_persistence: number | null; history_required: number }>(
      '/api/ml/forecast/info'
    ),

  // ── zk / ledger ──────────────────────────────────────────────────────────
  /** Aggregate book. Nothing per-farmer beyond what the ledger already
   *  publishes. */
  portfolio: () => http<Portfolio>('/api/zk/portfolio'),
  /** The whole ledger — insurer-facing. */
  claims: () => http<Claim[]>('/api/zk/claims'),

  /** Only the signed-in farmer's own claims. Goes through the dashboard so a
   *  session decides whose they are; /api/zk/* is an unauthenticated rewrite. */
  myClaims: () => http<Claim[]>('/api/farm/claims'),

  /** Settle a claim. Runs the acknowledgeClaim circuit, which refuses a claim
   *  the contract never found eligible and refuses a second approval of one
   *  already settled — so this cannot pay the same claim twice. */
  approveClaim: (claimHash: string) =>
    http<{ claimHash: string; approved: boolean; txHash: string; zk: { circuit: string; provingMs: number } }>(
      `/api/zk/claim/${claimHash}/approve`,
      { method: 'POST' }
    ),
  circuits: () => http<{ circuits: CircuitKey[] }>('/api/zk/circuits'),
  claimEvidence: (claimHash: string) =>
    http<ClaimEvidence>(`/api/zk/claim/${claimHash}/evidence`),

  /** What the circuit will be shown, before anything is proved or written. */
  claimPreview: (fieldId: string) =>
    http<{
      fieldId: string;
      crop: string;
      season: string;
      claimHash: string;
      indices: { ndvi: number; evi: number; ndmi: number };
      loss: { lossBps: number; lossPct: number; explanation: string[] };
      insuredThresholdBps: number;
      meetsThreshold: boolean;
      registered: boolean;
      alreadyClaimed: boolean;
    }>(`/api/zk/claim-preview/${fieldId}`),

  zkStatus: () =>
    http<{
      contract: string;
      compiler: string;
      circuits: string[];
      proverKeyBytes: number;
      verifierKeyBytes: number;
      proofServerReachable: boolean;
      insuredThresholdBps: number;
      ledger: { totalFarms: string; totalClaims: string; nullifiersSpent: string };
    }>('/api/zk/zk/status'),

  getPolicy: (fieldId: string) => http<Policy>(`/api/zk/policies/${fieldId}`),
  getRegistration: (fieldId: string) => http<Registration>(`/api/zk/registration/${fieldId}`),
  registerFarm: (body: { fieldId: string; accountId: string; deedCommitment: string }) =>
    http<{ fieldId: string; deedCommitment: string; txHash: string; registeredAt: string }>(
      '/api/zk/register-farm',
      json(body)
    ),
  submitClaim: (body: {
    fieldId: string;
    policyId: string;
    accountId: string;
    /** When the farmer says the crop failed. Verified against the satellite
     *  record before anything is proved. */
    calamityDate: string;
  }) =>
    http<{
      claimHash: string;
      payoutEligible: boolean;
      season: string;
      timestamp: string;
      txHash: string;
      processingMs: number;
      privateLossPct: number;
      zk: {
        circuit: string;
        publicTranscriptHash: string;
        verifierKeyBytes: number;
        proverKeyBytes: number;
        provingMs: number;
        ledgerSummary: { totalClaims: string; nullifiersSpent: string; claimEligible: boolean };
      };
    }>('/api/zk/submit-claim', json(body)),
  verifyClaim: (claimHash: string) =>
    http<{ verified: boolean; payout_eligible: boolean; timestamp: number }>(`/api/zk/verify/${claimHash}`),
  getLedgerStatus: () =>
    http<{ network: string; blockHeight: number; syncStatus: string; contractAddress: string }>(
      '/api/zk/ledger/status'
    ),
};

export { ApiError };

export function dayOfYear(date: string): number {
  const d = new Date(date);
  return Math.ceil((d.getTime() - new Date(d.getFullYear(), 0, 0).getTime()) / 86_400_000);
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
