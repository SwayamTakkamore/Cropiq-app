'use client';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Check, FileText, Loader2, Lock, MapPin, UploadCloud } from 'lucide-react';
import type { PlotFeature } from './CadastralPicker';
import { SevenTwelveUpload, type LandRecordMatch } from './SevenTwelveUpload';

// Leaflet touches `window` at module scope, so it cannot be server-rendered.
const CadastralPicker = dynamic(
  () => import('./CadastralPicker').then((m) => ({ default: m.CadastralPicker })),
  {
    ssr: false,
    loading: () => (
      <div className="grid h-[380px] place-items-center rounded-2xl border bg-sunken">
        <Loader2 className="h-5 w-5 animate-spin text-brand" aria-hidden />
      </div>
    ),
  }
);

const CROPS = ['wheat', 'rice', 'sugarcane', 'maize', 'cotton', 'soybean'];

const STAGES = [
  'Validating the boundary',
  'Hashing the deed on this device',
  'Registering for satellite monitoring',
  'Backfilling the season',
  'Binding the farm on-chain',
] as const;

type Mode = 'document' | 'record' | 'manual';

interface Coverage {
  available: boolean;
  plots?: number;
  villages?: number;
  talukas?: string[];
}

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function AddFieldForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);

  const [fieldName, setFieldName] = useState('');
  const [crop, setCrop] = useState('wheat');
  const [centreLat, setCentreLat] = useState('21.1258');
  const [centreLon, setCentreLon] = useState('79.0982');
  const [areaHa, setAreaHa] = useState('2.0');
  const [plantingDate, setPlantingDate] = useState('');

  // Same default as onboarding: the document the farmer already holds.
  const [mode, setMode] = useState<Mode>('document');
  const [recordMatch, setRecordMatch] = useState<LandRecordMatch | null>(null);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [plot, setPlot] = useState<PlotFeature | null>(null);

  // Whether the land record is loaded decides which path is even offered.
  // Outside a covered taluka the only honest option is manual coordinates.
  useEffect(() => {
    fetch('/api/cadastral')
      .then((r) => (r.ok ? r.json() : { available: false }))
      .catch(() => ({ available: false }))
      .then((data: Coverage) => {
        setCoverage(data);
        if (!data.available) setMode('manual');
      });
  }, []);

  const [deedFile, setDeedFile] = useState<File | null>(null);
  const [deedCommitment, setDeedCommitment] = useState<string | null>(null);
  const [hashing, setHashing] = useState(false);

  const [stage, setStage] = useState(-1);
  const [error, setError] = useState<string | null>(null);

  async function pickDeed(file: File) {
    if (file.size > 15 * 1024 * 1024) {
      setError('That file is larger than 15 MB. Please upload a smaller scan.');
      return;
    }
    setError(null);
    setHashing(true);
    setDeedFile(file);
    setDeedCommitment(await sha256Hex(file));
    setHashing(false);
  }

  const boundaryReady =
    mode === 'document'
      ? Boolean(recordMatch) && !recordMatch!.plot.properties.registered_field_id
      : mode === 'record'
      ? Boolean(plot)
      : Number(areaHa) >= 0.1 &&
        Number.isFinite(Number(centreLat)) &&
        Number.isFinite(Number(centreLon));

  const valid = fieldName.trim().length >= 2 && boundaryReady && Boolean(deedCommitment);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setStage(0);

    const walker = setInterval(() => {
      setStage((s) => (s < STAGES.length - 2 ? s + 1 : s));
    }, 700);

    try {
      const res = await fetch('/api/farm/fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldName,
          crop,
          // A parcel reference replaces the coordinates entirely — the
          // boundary is read from the land record server-side.
          ...(mode !== 'manual'
            ? { plotId: plot!.properties.plot_id }
            : { centreLat, centreLon, areaHa }),
          plantingDate: plantingDate || null,
          deedCommitment,
          deedFilename: deedFile?.name,
        }),
      });
      clearInterval(walker);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Could not add the field');
        setStage(-1);
        return;
      }
      setStage(STAGES.length);
      // The account's field list changed, so every field-scoped query is stale.
      await queryClient.invalidateQueries();
      setTimeout(() => {
        router.push(`/dashboard/fields/${data.fieldId}`);
        router.refresh();
      }, 800);
    } catch {
      clearInterval(walker);
      setError('Could not reach the server. Your details are still here — try again.');
      setStage(-1);
    }
  }

  if (stage >= 0) {
    return (
      <div className="card animate-in-up p-7">
        <h2 className="text-lg font-bold">Adding {fieldName}</h2>
        <p className="mt-0.5 text-[13px] text-ink-soft">
          Registering the boundary and pulling its satellite history.
        </p>
        <ol className="mt-6 space-y-3">
          {STAGES.map((s, i) => (
            <li key={s} className="flex items-center gap-3">
              <span className="grid h-5 w-5 shrink-0 place-items-center">
                {i < stage ? (
                  <Check className="h-4 w-4 text-brand" aria-hidden />
                ) : i === stage ? (
                  <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-line" />
                )}
              </span>
              <span
                className={`text-[14px] ${
                  i < stage ? 'text-ink-soft' : i === stage ? 'font-semibold' : 'text-ink-faint'
                }`}
              >
                {s}
                {i === stage && '…'}
              </span>
            </li>
          ))}
        </ol>
        <div className="mt-6 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div
            className="h-full rounded-full bg-gradient-to-r from-brand to-brand-strong transition-all duration-500"
            style={{ width: `${Math.max(8, (Math.max(0, stage) / STAGES.length) * 100)}%` }}
          />
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card p-7">
      <h2 className="text-lg font-bold">Field details</h2>
      <p className="mt-0.5 text-[13.5px] text-ink-soft">
        The boundary decides which ground the satellite reads, so it drives everything that
        follows.
      </p>

      <div className="mt-6 space-y-4">
        <div>
          <label className="label" htmlFor="name">
            Field name
          </label>
          <input
            id="name"
            className="field"
            value={fieldName}
            onChange={(e) => setFieldName(e.target.value)}
            placeholder="South Paddock"
          />
        </div>

        <div>
          <label className="label" htmlFor="crop">
            Crop
          </label>
          <select id="crop" className="field" value={crop} onChange={(e) => setCrop(e.target.value)}>
            {CROPS.map((c) => (
              <option key={c} value={c}>
                {c[0].toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-[12px] text-ink-faint">
            Each crop is covered from a different level of damage.
          </p>
        </div>

        {/* ── where the boundary comes from ── */}
        <div className="border-t pt-5">
          <h3 className="font-semibold">Field boundary</h3>
          {coverage?.available ? (
            <>
              <div className="mt-3 flex gap-1 rounded-xl border bg-white p-1">
                {(
                  [
                    ['document', 'From my 7/12'],
                    ['record', 'From the land record'],
                    ['manual', 'Enter coordinates'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setMode(id)}
                    aria-pressed={mode === id}
                    className={`flex-1 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                      mode === id ? 'bg-ink text-white' : 'text-ink-soft hover:bg-sunken'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
                {mode === 'document'
                  ? 'Upload the extract for this field and we read the gat number off it. It counts as the land deed too.'
                  : mode === 'record'
                  ? `Find your parcel by survey number. ${coverage.plots?.toLocaleString()} plots across ${coverage.villages} villages of ${coverage.talukas?.join(', ')} taluka are loaded from the Maharashtra land-records map.`
                  : 'For land outside the loaded talukas. The boundary is approximated as a square around the point you give, so it is less precise than a land record.'}
              </p>
            </>
          ) : (
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
              The boundary decides which ground the satellite reads.
            </p>
          )}
        </div>

        {mode === 'document' && coverage?.available ? (
          <SevenTwelveUpload
            file={deedFile}
            match={recordMatch}
            onMatch={(file, found) => {
              setDeedFile(file);
              setRecordMatch(found);
              setDeedCommitment(found?.deed_commitment ?? null);
              setPlot(found?.plot ?? null);
              if (found && !fieldName.trim()) {
                setFieldName(`${found.village.name_en} ${found.document.survey_no}`);
              }
            }}
          />
        ) : mode === 'record' && coverage?.available ? (
          <CadastralPicker selected={plot} onSelect={setPlot} />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="label" htmlFor="lat">
                  Latitude
                </label>
                <input id="lat" className="field font-mono" value={centreLat} onChange={(e) => setCentreLat(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="lon">
                  Longitude
                </label>
                <input id="lon" className="field font-mono" value={centreLon} onChange={(e) => setCentreLon(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="area">
                  Area (ha)
                </label>
                <input id="area" className="field font-mono" value={areaHa} onChange={(e) => setAreaHa(e.target.value)} />
              </div>
            </div>
            <p className="flex items-start gap-2 text-[12px] text-ink-faint">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              Centre point of the field. Minimum 0.1 ha — below that it covers too few satellite
              pixels to read reliably.
            </p>
          </>
        )}

        <div>
          <label className="label" htmlFor="sown">
            Sowing date <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <input
            id="sown"
            type="date"
            className="field"
            value={plantingDate}
            onChange={(e) => setPlantingDate(e.target.value)}
          />
        </div>
      </div>

      <div className="mt-7 border-t pt-6">
        <h3 className="font-semibold">Land deed for this field</h3>
        <p className="mt-0.5 text-[13px] leading-relaxed text-ink-soft">
          Each parcel has its own title, so each needs its own document. It is fingerprinted{' '}
          <strong className="text-ink">in your browser</strong> — the file never leaves this device.
        </p>

        <input
          ref={fileInput}
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,.webp"
          className="sr-only"
          onChange={(e) => e.target.files?.[0] && pickDeed(e.target.files[0])}
        />
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          className="mt-4 flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-6 py-8 transition-colors hover:border-brand hover:bg-brand-soft/40"
        >
          {hashing ? (
            <Loader2 className="h-6 w-6 animate-spin text-brand" aria-hidden />
          ) : deedFile ? (
            <FileText className="h-6 w-6 text-brand" aria-hidden />
          ) : (
            <UploadCloud className="h-6 w-6 text-ink-faint" aria-hidden />
          )}
          <span className="text-[14px] font-semibold">
            {deedFile ? deedFile.name : 'Choose the land deed'}
          </span>
          <span className="text-[12px] text-ink-faint">PDF, JPG or PNG · up to 15 MB</span>
        </button>

        {deedCommitment && (
          <div className="mt-3 rounded-xl border bg-zk-soft/60 p-3.5">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zk-ink">
              <Lock className="h-3 w-3" aria-hidden />
              Fingerprint registered on-chain
            </p>
            <p className="mt-1.5 break-all font-mono text-[11px] leading-relaxed text-ink-soft">
              {deedCommitment}
            </p>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-5 rounded-xl border border-risk-critical/30 bg-risk-critical/5 px-3.5 py-2.5 text-[13px] text-risk-critical">
          {error}
        </p>
      )}

      <button type="submit" disabled={!valid || hashing} className="btn-primary mt-6 w-full !py-3">
        Add this field
      </button>
    </form>
  );
}
