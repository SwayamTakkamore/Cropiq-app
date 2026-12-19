import fs from 'fs';
import path from 'path';

// Fallbacks mirror config/thresholds.json — the mounted file wins when present.
const DEFAULTS = {
  ndvi_thresholds: {
    wheat: 0.3,
    rice: 0.35,
    sugarcane: 0.4,
    maize: 0.35,
    cotton: 0.3,
    soybean: 0.35,
  } as Record<string, number>,
  duplicate_claim_window_days: 10,
  max_claims_per_hour: 5,
  claim_min_observations: 2,
  proof_size_bytes: 128,
};

function loadShared(): typeof DEFAULTS {
  const candidates = [
    process.env.CONFIG_PATH ?? '',
    '/config/thresholds.json',
    path.resolve(__dirname, '../../../config/thresholds.json'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(candidate, 'utf8')) };
    }
  }
  return DEFAULTS;
}

export const SHARED = loadShared();

export const CONFIG = {
  network: process.env.MIDNIGHT_NETWORK ?? 'undeployed',
  networkId: process.env.MIDNIGHT_NETWORK_ID ?? 'Undeployed',
  nodeUrl: process.env.NODE_URL ?? 'http://localhost:9944',
  indexerUrl: process.env.INDEXER_URL ?? 'http://localhost:8088',
  proofServerUrl: process.env.PROOF_SERVER_URL ?? 'http://localhost:6300',
  /** Insured loss threshold in basis points — the public input the circuit
   *  compares the farmer's private loss figure against. 3000 bps = 30%. */
  insuredThresholdBps: parseInt(process.env.INSURED_THRESHOLD_BPS ?? '3000', 10),
  satelliteApi: process.env.SATELLITE_API ?? 'http://localhost:8001',
  privateStateDir: process.env.PRIVATE_STATE_DIR ?? path.resolve(process.cwd(), '.private-state'),
  ledgerDir: process.env.LEDGER_DIR ?? path.resolve(process.cwd(), '.ledger'),
  contractAddress: process.env.CONTRACT_ADDRESS ?? '0xCropInsurance_v1',
  duplicateWindowDays: SHARED.duplicate_claim_window_days,
  maxClaimsPerHour: SHARED.max_claims_per_hour,
  minObservations: SHARED.claim_min_observations,
  proofSizeBytes: SHARED.proof_size_bytes,
  ndviThresholds: SHARED.ndvi_thresholds,
};
