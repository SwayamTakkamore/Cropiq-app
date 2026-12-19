/**
 * Witness source — the anti-fraud control (doc 03 §4).
 *
 * The claim circuit's NDVI values are loaded from the satellite pipeline over
 * the internal network, never from a request body. The farmer selects WHICH
 * field; this module decides WHAT the NDVI is. There is no parameter through
 * which a value can be injected.
 */

export interface WitnessObservation {
  date: string;
  ndviMean: number;
  lowConfidence: boolean;
  stale: boolean;
}

export interface SatelliteField {
  field_id: string;
  name: string;
  crop: string;
  /** The boundary and its land-record identity. Public information: this is
   *  what the state portal publishes for a survey number, and it carries no
   *  crop measurement of any kind. */
  geometry?: { type: string; coordinates: unknown } | null;
  cadastral?: {
    survey_no: string | null;
    village_name: string | null;
    village_name_en: string | null;
    taluka_name_en: string | null;
    district_name: string | null;
    area_ha: number | null;
  } | null;
}

export class SatelliteClient {
  constructor(private baseUrl: string) {}

  async getField(fieldId: string): Promise<SatelliteField | null> {
    const res = await fetch(`${this.baseUrl}/fields`);
    if (!res.ok) throw new Error(`satellite /fields returned ${res.status}`);
    const fields = (await res.json()) as SatelliteField[];
    return fields.find((f) => f.field_id === fieldId) ?? null;
  }

  /** The three indices the loss derivation runs on, read from the pipeline.
   *  This is the witness source — values are never accepted from a claimant. */
  async latestIndices(fieldId: string): Promise<{ ndvi: number; evi: number; ndmi: number } | null> {
    const res = await fetch(`${this.baseUrl}/latest/${fieldId}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`satellite /latest returned ${res.status}`);
    const o = (await res.json()) as {
      ndvi: { mean: number };
      evi: { mean: number };
      ndmi: { mean: number };
    };
    return { ndvi: o.ndvi.mean, evi: o.evi.mean, ndmi: o.ndmi.mean };
  }

  async loadWitnessNdvi(fieldId: string, windowDays = 30): Promise<WitnessObservation[]> {
    const res = await fetch(`${this.baseUrl}/observations/${fieldId}?window_days=${windowDays}`);
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`satellite /observations returned ${res.status}`);
    const observations = (await res.json()) as Array<{
      date: string;
      ndvi: { mean: number };
      low_confidence: boolean;
      stale: boolean;
    }>;
    return observations.map((o) => ({
      date: o.date,
      ndviMean: o.ndvi.mean,
      lowConfidence: o.low_confidence,
      stale: o.stale,
    }));
  }

  /**
   * Does the satellite record support a calamity on this date?
   *
   * Returns null when the pipeline cannot answer — a service failure must not
   * silently become "the farmer is lying", so the caller treats null as "no
   * opinion" rather than a refusal.
   */
  async verifyCalamity(
    fieldId: string,
    date: string,
    crop?: string
  ): Promise<{ confirmed: boolean; reason: string; indeterminate: boolean } | null> {
    try {
      const params = new URLSearchParams({ date, crop: crop ?? 'wheat' });
      const res = await fetch(`${this.baseUrl}/calamity/${fieldId}?${params}`);
      if (!res.ok) return null;
      return (await res.json()) as {
        confirmed: boolean;
        reason: string;
        indeterminate: boolean;
      };
    } catch {
      return null;
    }
  }
}