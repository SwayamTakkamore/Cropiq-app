import { Landmark, TriangleAlert, Users } from 'lucide-react';
import type { CadastralRef } from '@/lib/types';

/**
 * The land-record identity of a field, shown on its detail page.
 *
 * This is what makes a claim checkable by someone who has never seen the app:
 * an insurer, a patwari or a judge can take "Gat 84/1, Pachgaon" to the
 * government portal and look at the same parcel.
 */
export function CadastralSummary({
  cadastral,
  computedAreaHa,
}: {
  cadastral: CadastralRef;
  computedAreaHa: number;
}) {
  const recorded = cadastral.area_ha;
  // The two areas come from the same polygon by different routes — one
  // measured in a projected CRS at import, one from the equirectangular
  // approximation the pipeline uses. A few percent is expected; more than
  // that means something is wrong and hiding it would be worse than showing it.
  const drift =
    recorded && recorded > 0 ? Math.abs(computedAreaHa - recorded) / recorded : 0;

  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Landmark className="h-4 w-4 text-ink-faint" aria-hidden />
        Land record
      </h2>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Survey no.</dt>
          <dd className="font-mono text-[15px] font-semibold">{cadastral.survey_no ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Village</dt>
          <dd className="text-[14px] font-medium">
            {cadastral.village_name_en ?? '—'}
            {cadastral.village_name && (
              <span className="ml-1 text-[12.5px] text-ink-soft">{cadastral.village_name}</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Taluka</dt>
          <dd className="text-[14px] font-medium">{cadastral.taluka_name_en ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Recorded area</dt>
          <dd className="font-mono text-[15px] font-semibold">
            {recorded !== null ? `${recorded.toFixed(2)} ha` : '—'}
          </dd>
        </div>
      </dl>

      {drift > 0.05 && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-risk-moderate/30 bg-risk-moderate/5 px-3.5 py-2.5 text-[12.5px] text-[hsl(38_80%_30%)]">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          The monitored area ({computedAreaHa.toFixed(2)} ha) differs from the recorded area by{' '}
          {(drift * 100).toFixed(0)}%. Worth checking before a claim is filed.
        </p>
      )}

      {(cadastral.area_reported_ha !== null && cadastral.area_reported_ha !== undefined) ||
      (cadastral.pot_kharaba_ha !== null && cadastral.pot_kharaba_ha !== undefined) ? (
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-4 sm:grid-cols-4">
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Cultivable</dt>
            <dd className="font-mono text-[15px] font-semibold">
              {cadastral.area_reported_ha != null
                ? `${cadastral.area_reported_ha.toFixed(2)} ha`
                : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Pot kharaba</dt>
            <dd className="font-mono text-[15px] font-semibold">
              {cadastral.pot_kharaba_ha != null
                ? `${cadastral.pot_kharaba_ha.toFixed(2)} ha`
                : '—'}
            </dd>
          </div>
          {cadastral.khata_no && cadastral.khata_no.length > 0 && (
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Khata no.</dt>
              <dd className="font-mono text-[14px] font-semibold">
                {cadastral.khata_no.join(', ')}
              </dd>
            </div>
          )}
          {cadastral.n_owners ? (
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Holders</dt>
              <dd className="text-[15px] font-semibold">
                {cadastral.n_owners}
                {cadastral.n_holders ? (
                  <span className="ml-1 text-[12px] font-normal text-ink-soft">
                    across {cadastral.n_holders} khata
                  </span>
                ) : null}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {cadastral.owner_names && cadastral.owner_names.length > 0 && (
        <div className="mt-4 border-t pt-4">
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-faint">
            <Users className="h-3 w-3" aria-hidden />
            Recorded holders
          </p>
          <ul className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {cadastral.owner_names.map((name, i) => (
              <li key={`${name}-${i}`} className="text-[13.5px] text-ink-soft">
                {name}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-4 text-[11.5px] leading-relaxed text-ink-faint">
        From the Maharashtra Bhunaksha land record. Pot kharaba is reported per khata rather than
        per plot, so it can exceed this parcel&apos;s own area and is never subtracted from the
        insured area. This is a spatial index, not a legal boundary — a certified copy comes from
        the taluka Deputy Superintendent of Land Records.
      </p>
    </section>
  );
}
