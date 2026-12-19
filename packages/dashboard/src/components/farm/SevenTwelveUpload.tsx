'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, FileText, Loader2, TriangleAlert } from 'lucide-react';
import type { PlotFeature } from './CadastralPicker';

/**
 * Identify a parcel by uploading the 7/12 extract.
 *
 * The farmer already has this document — the state issued it — and it names
 * the village, the gat number and the holder. Reading it beats asking someone
 * to find their own land on a map, and it is the same document that serves as
 * the deed, so one upload does both jobs.
 *
 * The file is read server-side and not stored. What comes back is the parcel
 * from the land record plus the document's hash.
 */

export interface LandRecordMatch {
  document: {
    survey_no: string;
    village_name: string | null;
    owner_name: string | null;
    warnings: string[];
  };
  village: { village_code: string; name: string; name_en: string };
  plot: PlotFeature;
  name_match: { score: number; accepted: boolean; document_name: string } | null;
  deed_commitment: string;
}

export function SevenTwelveUpload({
  file,
  match,
  onMatch,
}: {
  file: File | null;
  match: LandRecordMatch | null;
  onMatch: (file: File | null, match: LandRecordMatch | null) => void;
}) {
  const t = useTranslations('upload');
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(chosen: File) {
    setError(null);
    setReading(true);
    onMatch(chosen, null);

    const body = new FormData();
    body.append('document', chosen);

    try {
      const res = await fetch('/api/farm/land-record', { method: 'POST', body });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? t('unreadable'));
        onMatch(chosen, null);
        return;
      }
      onMatch(chosen, data as LandRecordMatch);
    } catch {
      setError(t('unreachable'));
      onMatch(chosen, null);
    } finally {
      setReading(false);
    }
  }

  const plot = match?.plot.properties;

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept="application/pdf"
        className="sr-only"
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          if (chosen) void upload(chosen);
        }}
      />

      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex w-full items-center gap-3 rounded-xl border border-dashed px-4 py-4 text-left transition-colors hover:bg-sunken"
      >
        {reading ? (
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-brand" aria-hidden />
        ) : match ? (
          <Check className="h-5 w-5 shrink-0 text-brand" aria-hidden />
        ) : (
          <FileText className="h-5 w-5 shrink-0 text-ink-faint" aria-hidden />
        )}
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] font-medium">
            {file ? file.name : t('prompt')}
          </span>
          <span className="block text-[12px] text-ink-faint">
            {reading ? t('reading') : match ? t('read') : t('hint')}
          </span>
        </span>
      </button>

      {error && (
        <p
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl border border-risk-critical/30 bg-risk-critical/5 px-3.5 py-2.5 text-[13px] text-risk-critical"
        >
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}

      {match && plot && (
        <div className="mt-3 rounded-xl border bg-white p-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
            <div>
              <dt className="text-[11.5px] uppercase tracking-wide text-ink-faint">{t('village')}</dt>
              <dd className="font-medium">{match.village.name_en}</dd>
            </div>
            <div>
              <dt className="text-[11.5px] uppercase tracking-wide text-ink-faint">{t('gat')}</dt>
              <dd className="font-mono font-medium">{match.document.survey_no}</dd>
            </div>
            <div>
              <dt className="text-[11.5px] uppercase tracking-wide text-ink-faint">{t('area')}</dt>
              <dd className="font-medium">{plot.area_ha?.toFixed(2)} ha</dd>
            </div>
            <div>
              <dt className="text-[11.5px] uppercase tracking-wide text-ink-faint">{t('holder')}</dt>
              <dd className="truncate font-medium">{match.document.owner_name ?? '—'}</dd>
            </div>
          </dl>

          {/* The boundary is the land record's, so say so — the farmer is
              accepting a shape they did not draw. */}
          <p className="mt-3 border-t pt-3 text-[12px] text-ink-faint">
            {t('boundaryNote')}
          </p>

          {match.name_match && !match.name_match.accepted && (
            <p
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2.5 text-[12.5px]"
            >
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden />
              <span>{t('nameMismatch')}</span>
            </p>
          )}

          {plot.registered_field_id && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-risk-critical/30 bg-risk-critical/5 px-3 py-2.5 text-[12.5px] text-risk-critical"
            >
              {t('alreadyInsured')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
