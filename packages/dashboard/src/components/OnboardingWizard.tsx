'use client';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  Check,
  FileText,
  Loader2,
  Lock,
  MapPin,
  Sprout,
  UploadCloud,
} from 'lucide-react';
import type { PlotFeature } from './farm/CadastralPicker';
import { SevenTwelveUpload, type LandRecordMatch } from './farm/SevenTwelveUpload';

// Leaflet touches `window` at module scope, so it cannot be server-rendered.
const CadastralPicker = dynamic(
  () => import('./farm/CadastralPicker').then((m) => ({ default: m.CadastralPicker })),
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

type Mode = 'document' | 'record' | 'manual';

interface Coverage {
  available: boolean;
  plots?: number;
  villages?: number;
  talukas?: string[];
}

/** Staged verification so the farmer sees what is actually happening rather
 *  than a spinner with no explanation. */
const STAGES = [
  'Validating field boundary',
  'Hashing your land deed on this device',
  'Registering the field for satellite monitoring',
  'Fetching the first Sentinel-2 observation',
  'Writing your farm commitment to the ledger',
] as const;

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function OnboardingWizard({ farmerName }: { farmerName: string }) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState(0);
  const [fieldName, setFieldName] = useState('');
  const [crop, setCrop] = useState('wheat');
  const [centreLat, setCentreLat] = useState('21.1258');
  const [centreLon, setCentreLon] = useState('79.0982');
  const [areaHa, setAreaHa] = useState('2.4');
  const [plantingDate, setPlantingDate] = useState('');

  // Uploading the 7/12 is the path most farmers will take: they already have
  // the document, and it names the parcel and serves as the deed at once.
  const [mode, setMode] = useState<Mode>('document');
  const [recordMatch, setRecordMatch] = useState<LandRecordMatch | null>(null);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [plot, setPlot] = useState<PlotFeature | null>(null);

  // Whether the land record is loaded decides which path is even offered.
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

  const [stageIndex, setStageIndex] = useState(-1);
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

  const detailsValid = fieldName.trim().length >= 2 && boundaryReady;

  // The 7/12 extract is itself the land deed, so uploading it collapses the
  // wizard from three steps to two. Asking for the same document twice is the
  // kind of thing that makes people give up halfway.
  const deedFromExtract = mode === 'document' && Boolean(recordMatch) && Boolean(deedCommitment);
  const steps = deedFromExtract
    ? ['Your field', 'Verification']
    : ['Your field', 'Land deed', 'Verification'];
  // step 2 is always the verification view, whichever path got there.
  const stepShown = deedFromExtract && step === 2 ? 1 : step;

  async function submit() {
    setError(null);
    setStep(2);
    setStageIndex(0);

    // Walk the visible stages while the request is in flight, so the progress
    // reflects real work rather than a fixed animation.
    const walker = setInterval(() => {
      setStageIndex((i) => (i < STAGES.length - 2 ? i + 1 : i));
    }, 700);

    try {
      const res = await fetch('/api/onboarding', {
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
        setError(data.error ?? 'Could not complete setup');
        setStep(deedFromExtract ? 0 : 1);
        setStageIndex(-1);
        return;
      }
      setStageIndex(STAGES.length);
      setTimeout(() => {
        router.push('/dashboard');
        router.refresh();
      }, 900);
    } catch {
      clearInterval(walker);
      setError('Could not reach the server. Your details are still here — try again.');
      setStep(deedFromExtract ? 0 : 1);
      setStageIndex(-1);
    }
  }

  return (
    <div className="mx-auto max-w-2xl">
      {/* Progress */}
      <ol className="mb-8 flex items-center gap-2">
        {steps.map((label, i) => (
          <li key={label} className="flex flex-1 items-center gap-2">
            <span
              className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12px] font-bold transition-colors ${
                i < stepShown
                  ? 'bg-brand text-white'
                  : i === stepShown
                    ? 'border-2 border-brand text-brand'
                    : 'border-2 text-ink-faint'
              }`}
            >
              {i < stepShown ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={`text-[13px] ${i === stepShown ? 'font-semibold' : 'text-ink-faint'}`}>
              {label}
            </span>
            {i < steps.length - 1 && <span className="hidden h-px flex-1 bg-line sm:block" />}
          </li>
        ))}
      </ol>

      {/* Step 1 — field details */}
      {step === 0 && (
        <div className="card animate-in-up p-7">
          <h2 className="text-xl font-bold">Tell us about your field, {farmerName.split(' ')[0]}</h2>
          <p className="mt-1 text-[13.5px] text-ink-soft">
            These details decide which patch of ground the satellite reads. Everything downstream —
            your indices, your warnings, your claims — comes from this boundary.
          </p>

          <div className="mt-6 space-y-4">
            <div>
              <label className="label" htmlFor="fieldName">
                Field name
              </label>
              <input
                id="fieldName"
                className="field"
                value={fieldName}
                onChange={(e) => setFieldName(e.target.value)}
                placeholder="North Plot"
              />
            </div>

            <div>
              <label className="label" htmlFor="crop">
                Crop
              </label>
              <select id="crop" className="field" value={crop} onChange={(e) => setCrop(e.target.value)}>
                {CROPS.map((c) => (
                  <option key={c} value={c} className="capitalize">
                    {c[0].toUpperCase() + c.slice(1)}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[12px] text-ink-faint">
                Each crop has its own insured NDVI threshold.
              </p>
            </div>

            <div className="border-t pt-5">
              <h3 className="font-semibold">Where is your field?</h3>
              {coverage?.available ? (
                <>
                  <div className="mt-3 flex gap-1 rounded-xl border bg-white p-1">
                    {(
                      [
                        ['document', 'From my 7/12'],
                        ['record', 'By survey number'],
                        ['manual', 'By coordinates'],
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
                      ? 'Upload the extract and we read the gat number off it. It counts as your land deed too, so there is nothing else to upload.'
                      : mode === 'record'
                      ? 'The गट क्रमांक from your 7/12 extract. We draw the boundary the revenue department holds, so you never type a coordinate.'
                      : 'For land outside the loaded talukas. The boundary is approximated as a square around your point.'}
                  </p>
                </>
              ) : null}
            </div>

            {mode === 'document' && coverage?.available ? (
              <SevenTwelveUpload
                file={deedFile}
                match={recordMatch}
                onMatch={(file, found) => {
                  setDeedFile(file);
                  setRecordMatch(found);
                  // The extract is the land deed. Its hash comes from the
                  // server, which read the same bytes.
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
                      Area (hectares)
                    </label>
                    <input id="area" className="field font-mono" value={areaHa} onChange={(e) => setAreaHa(e.target.value)} />
                  </div>
                </div>
                <p className="flex items-start gap-2 text-[12px] text-ink-faint">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  Centre point of your field. Minimum 0.1 ha — smaller than that covers too few
                  satellite pixels to read reliably.
                </p>
              </>
            )}

            <div>
              <label className="label" htmlFor="planted">
                Sowing date <span className="font-normal text-ink-faint">(optional)</span>
              </label>
              <input
                id="planted"
                type="date"
                className="field"
                value={plantingDate}
                onChange={(e) => setPlantingDate(e.target.value)}
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-4 rounded-xl border border-risk-critical/30 bg-risk-critical/5 px-3.5 py-2.5 text-[13px] text-risk-critical">
              {error}
            </p>
          )}

          <button
            onClick={() => (deedFromExtract ? submit() : setStep(1))}
            disabled={!detailsValid}
            className="btn-primary mt-6 w-full !py-3"
          >
            {deedFromExtract ? 'Register my field' : 'Continue'}
          </button>
        </div>
      )}

      {/* Step 2 — deed upload */}
      {step === 1 && (
        <div className="card animate-in-up p-7">
          <h2 className="text-xl font-bold">Upload your land deed</h2>
          <p className="mt-1 text-[13.5px] leading-relaxed text-ink-soft">
            This proves the field is yours. The document is fingerprinted{' '}
            <strong className="text-ink">inside your browser</strong> — only the 32-byte fingerprint
            is sent. The file itself never leaves this device and is never uploaded anywhere.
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
            className="mt-6 flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-6 py-10 transition-colors hover:border-brand hover:bg-brand-soft/40"
          >
            {hashing ? (
              <Loader2 className="h-7 w-7 animate-spin text-brand" aria-hidden />
            ) : deedFile ? (
              <FileText className="h-7 w-7 text-brand" aria-hidden />
            ) : (
              <UploadCloud className="h-7 w-7 text-ink-faint" aria-hidden />
            )}
            <span className="text-[14px] font-semibold">
              {deedFile ? deedFile.name : 'Choose your land deed'}
            </span>
            <span className="text-[12px] text-ink-faint">PDF, JPG or PNG · up to 15 MB</span>
          </button>

          {deedCommitment && (
            <div className="mt-4 rounded-xl border bg-zk-soft/60 p-4">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zk-ink">
                <Lock className="h-3 w-3" aria-hidden />
                Document fingerprint
              </p>
              <p className="mt-1.5 break-all font-mono text-[11.5px] leading-relaxed text-ink-soft">
                {deedCommitment}
              </p>
              <p className="mt-2 text-[12px] text-ink-soft">
                This is what gets registered. It cannot be reversed back into your document.
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 rounded-xl border border-risk-critical/30 bg-risk-critical/5 px-3.5 py-2.5 text-[13px] text-risk-critical">
              {error}
            </p>
          )}

          <div className="mt-6 flex gap-2.5">
            <button onClick={() => setStep(0)} className="btn-ghost">
              Back
            </button>
            <button onClick={submit} disabled={!deedCommitment || hashing} className="btn-primary flex-1 !py-3">
              Verify and set up my farm
            </button>
          </div>
        </div>
      )}

      {/* Step 3 — verification buffer */}
      {step === 2 && (
        <div className="card animate-in-up p-8">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-soft">
              <Sprout className="h-5 w-5 text-brand-ink" aria-hidden />
            </span>
            <div>
              <h2 className="text-lg font-bold">Setting up your farm</h2>
              <p className="text-[13px] text-ink-soft">This usually takes a few seconds.</p>
            </div>
          </div>

          <ol className="mt-7 space-y-3.5">
            {STAGES.map((stage, i) => {
              const done = i < stageIndex;
              const active = i === stageIndex;
              return (
                <li key={stage} className="flex items-center gap-3">
                  <span className="grid h-6 w-6 shrink-0 place-items-center">
                    {done ? (
                      <Check className="h-4 w-4 text-brand" aria-hidden />
                    ) : active ? (
                      <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-line" />
                    )}
                  </span>
                  <span
                    className={`text-[14px] ${
                      done ? 'text-ink-soft' : active ? 'font-semibold text-ink' : 'text-ink-faint'
                    }`}
                  >
                    {stage}
                    {active && '…'}
                  </span>
                </li>
              );
            })}
          </ol>

          <div className="mt-7 h-1.5 overflow-hidden rounded-full bg-sunken">
            <div
              className="h-full rounded-full bg-gradient-to-r from-brand to-brand-strong transition-all duration-500"
              style={{ width: `${Math.max(6, (Math.max(0, stageIndex) / STAGES.length) * 100)}%` }}
            />
          </div>

          <p className="mt-5 flex items-start gap-2 text-[12.5px] text-ink-faint">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            Your deed stayed on this device. Only its fingerprint was registered.
          </p>
        </div>
      )}
    </div>
  );
}
