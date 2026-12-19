import crypto from 'crypto';
import { addDocument, addFieldToAccount, findById, updateAccount } from '@/lib/auth/store';

const SATELLITE_API = process.env.SATELLITE_API ?? 'http://localhost:8001';
const ZK_API = process.env.ZK_API ?? 'http://localhost:8003';

export interface FieldInput {
  fieldName: string;
  crop: string;
  /** Set when the farmer picked their parcel out of the land record. The
   *  boundary is then read server-side from the cadastral layer, so these
   *  three are absent. */
  plotId?: string;
  centreLat?: number;
  centreLon?: number;
  areaHa?: number;
  plantingDate?: string | null;
  deedCommitment: string;
  deedFilename?: string;
}

export interface FieldCreationResult {
  fieldId: string;
  registeredOnChain: boolean;
  zk?: unknown;
}

export class FieldInputError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
  }
}

const CROPS = ['wheat', 'rice', 'sugarcane', 'maize', 'cotton', 'soybean'];

export function validateFieldInput(body: Record<string, unknown>): FieldInput {
  const fieldName = String(body.fieldName ?? '').trim();
  if (fieldName.length < 2) throw new FieldInputError('Give your field a name');

  const crop = String(body.crop ?? 'wheat');
  if (!CROPS.includes(crop)) throw new FieldInputError(`We don't yet cover ${crop}`);

  const deedFor = (input: Omit<FieldInput, 'deedCommitment'>): FieldInput => {
    const deedCommitment = String(body.deedCommitment ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(deedCommitment))
      throw new FieldInputError('Upload the land deed for this field');
    return {
      ...input,
      deedCommitment,
      deedFilename: body.deedFilename ? String(body.deedFilename) : undefined,
    };
  };

  // A parcel chosen from the land record carries its own boundary and area,
  // so nothing about the shape is taken from the client. Sending a coordinate
  // alongside it would be ignored, and pretending otherwise would be a lie in
  // the API surface.
  if (body.plotId) {
    const plotId = String(body.plotId).trim();
    if (!/^[\w-]+$/.test(plotId)) throw new FieldInputError('That parcel reference is not valid');
    return deedFor({
      fieldName,
      crop,
      plotId,
      plantingDate: body.plantingDate ? String(body.plantingDate) : null,
    });
  }

  const centreLat = Number(body.centreLat);
  const centreLon = Number(body.centreLon);
  if (!Number.isFinite(centreLat) || Math.abs(centreLat) > 90)
    throw new FieldInputError('Enter a valid latitude between -90 and 90');
  if (!Number.isFinite(centreLon) || Math.abs(centreLon) > 180)
    throw new FieldInputError('Enter a valid longitude between -180 and 180');

  const areaHa = Number(body.areaHa);
  if (!Number.isFinite(areaHa) || areaHa < 0.1)
    throw new FieldInputError('A field must be at least 0.1 hectares to read reliably');
  if (areaHa > 5000) throw new FieldInputError('That area looks too large — check the units');

  return deedFor({
    fieldName,
    crop,
    centreLat,
    centreLon,
    areaHa,
    plantingDate: body.plantingDate ? String(body.plantingDate) : null,
  });
}

/** A square boundary of the requested area, centred on the given point. */
function squareBoundary(lat: number, lon: number, areaHa: number) {
  const sideMetres = Math.sqrt(areaHa * 10_000);
  const dLat = sideMetres / 2 / 110_540;
  const dLon = sideMetres / 2 / (111_320 * Math.cos((lat * Math.PI) / 180));
  return {
    type: 'Polygon',
    coordinates: [
      [
        [lon - dLon, lat - dLat],
        [lon + dLon, lat - dLat],
        [lon + dLon, lat + dLat],
        [lon - dLon, lat + dLat],
        [lon - dLon, lat - dLat],
      ],
    ],
  };
}

/**
 * Registers a field for satellite monitoring, records its deed commitment
 * against the account, and binds it on-chain through the registerFarm circuit.
 *
 * Shared by first-run onboarding and by adding further fields later, so both
 * paths produce identical state.
 */
export async function createFieldForAccount(
  accountId: string,
  input: FieldInput
): Promise<FieldCreationResult> {
  const account = await findById(accountId);
  if (!account) throw new FieldInputError('Account not found', 401);

  // A parcel reference travels instead of a shape: the pipeline reads the
  // boundary from the land record itself, so a client cannot name one parcel
  // and submit the outline of another.
  const boundary = input.plotId
    ? { plot_id: input.plotId }
    : {
        geometry: squareBoundary(input.centreLat!, input.centreLon!, input.areaHa!),
      };

  const fieldRes = await fetch(`${SATELLITE_API}/fields`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: input.fieldName,
      crop: input.crop,
      ...boundary,
      planting_date: input.plantingDate,
    }),
  }).catch(() => null);

  if (!fieldRes) throw new FieldInputError('Could not reach the monitoring service', 503);
  if (!fieldRes.ok) {
    const detail = await fieldRes.json().catch(() => ({}));
    // 409 is "this parcel is already insured" — a real answer the farmer needs
    // to see, not a generic failure.
    throw new FieldInputError(
      detail.detail ?? 'Could not register the field for monitoring',
      fieldRes.status === 409 ? 409 : 422
    );
  }
  const field = (await fieldRes.json()) as { field_id: string };

  await updateAccount(account.id, {
    onboarded: true,
    deedCommitment: account.deedCommitment ?? input.deedCommitment,
  });
  await addFieldToAccount(account.id, field.field_id, input.deedCommitment);
  await addDocument(account.id, {
    kind: 'land_deed',
    filename: input.deedFilename ?? 'land-deed',
    sha256: input.deedCommitment,
    fieldId: field.field_id,
  });

  // Bind the farm on-chain. A failure here is not fatal: the field is still
  // monitored, and registration is retried when the farmer files a claim.
  let zk: unknown;
  let registeredOnChain = false;
  const zkRes = await fetch(`${ZK_API}/api/register-farm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // The account id, not an address. CropIQ holds the wallet and derives the
    // farmer's contract identity from this server-side — there is no address
    // for a caller to supply, and therefore none to spoof.
    body: JSON.stringify({
      fieldId: field.field_id,
      accountId: account.id,
      deedCommitment: input.deedCommitment,
    }),
  }).catch(() => null);

  if (zkRes?.ok) {
    const data = await zkRes.json();
    zk = data.zk;
    registeredOnChain = true;
  }

  return { fieldId: field.field_id, registeredOnChain, zk };
}
