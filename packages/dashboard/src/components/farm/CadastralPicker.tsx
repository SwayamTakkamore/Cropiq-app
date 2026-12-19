'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { GeoJSON, MapContainer, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { Check, Loader2, MapPin, Search, TriangleAlert } from 'lucide-react';

/**
 * Selects a real parcel out of the land record.
 *
 * A farmer does not know their field as a coordinate. They know it as a
 * survey number (गट क्रमांक) in a named village, which is what their 7/12
 * extract and their land deed are written against. This component takes that
 * identifier and returns the actual boundary the revenue department holds,
 * drawn over satellite imagery so they can confirm it is the right ground
 * before they insure it.
 *
 * Two ways in, because farmers arrive with different things to hand: type the
 * survey number off the extract, or find the plot on the map and tap it.
 */

export interface Village {
  village_code: string;
  name: string;
  name_en: string;
  taluka_name_en: string | null;
  district_name: string | null;
  plot_count: number;
  survey_count: number;
  centre: [number, number] | null;
  bbox: [number, number, number, number] | null;
}

export interface PlotProperties {
  plot_id: string;
  kind?: string;
  survey_no: string | null;
  village_code: string;
  village_name: string;
  village_name_en: string;
  taluka_name_en: string | null;
  district_name: string | null;
  area_ha: number;
  area_reported_ha?: number | null;
  pot_kharaba_ha?: number | null;
  owner_names?: string[];
  n_owners?: number;
  khata_no?: string[];
  n_holders?: number;
  centroid: [number, number] | null;
  registered_field_id?: string | null;
}

export interface PlotFeature {
  type: 'Feature';
  id: string;
  geometry: { type: 'Polygon'; coordinates: number[][][] };
  properties: PlotProperties;
}

interface PlotCollection {
  type: 'FeatureCollection';
  features: PlotFeature[];
  truncated: boolean;
}

/** Boundaries need to read against imagery, so they are drawn light on dark. */
const STYLE_PLOT = { color: '#fbbf24', weight: 1, opacity: 0.75, fillOpacity: 0.06, fillColor: '#fbbf24' };
const STYLE_TAKEN = { color: '#f87171', weight: 1, opacity: 0.7, fillOpacity: 0.22, fillColor: '#ef4444' };
const STYLE_SELECTED = { color: '#ffffff', weight: 3, opacity: 1, fillOpacity: 0.35, fillColor: '#22c55e' };

function FitTo({ bounds }: { bounds: L.LatLngBoundsExpression | null }) {
  const map = useMap();
  useEffect(() => {
    if (bounds) map.fitBounds(bounds, { padding: [24, 24] });
  }, [bounds, map]);
  return null;
}

/** Resolves a tap on bare imagery to whatever parcel sits under it. */
function ClickToSelect({ onPoint }: { onPoint: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPoint(e.latlng.lat, e.latlng.lng) });
  return null;
}

export function CadastralPicker({
  onSelect,
  selected,
}: {
  onSelect: (plot: PlotFeature | null) => void;
  selected: PlotFeature | null;
}) {
  const [query, setQuery] = useState('');
  const [villages, setVillages] = useState<Village[]>([]);
  const [village, setVillage] = useState<Village | null>(null);
  const [openList, setOpenList] = useState(false);

  const [plots, setPlots] = useState<PlotCollection | null>(null);
  const [loadingPlots, setLoadingPlots] = useState(false);

  const [surveyNo, setSurveyNo] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);

  const boxRef = useRef<HTMLDivElement>(null);

  // ── village search ───────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      const res = await fetch(`/api/cadastral/villages?q=${encodeURIComponent(query)}&limit=40`)
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);
      if (!cancelled) setVillages(res);
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  // Close the dropdown on an outside click, the behaviour a combobox owes you.
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpenList(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // ── plots for the chosen village ─────────────────────────────────────────
  useEffect(() => {
    if (!village) {
      setPlots(null);
      return;
    }
    let cancelled = false;
    setLoadingPlots(true);
    fetch(`/api/cadastral/plots?village_code=${village.village_code}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((data) => {
        if (!cancelled) {
          setPlots(data);
          setLoadingPlots(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [village]);

  const pickVillage = (v: Village) => {
    setVillage(v);
    setQuery(`${v.name_en} · ${v.name}`);
    setOpenList(false);
    setSurveyNo('');
    setLookupError(null);
    onSelect(null);
  };

  const lookupSurveyNo = useCallback(
    async (raw: string) => {
      if (!village || !raw.trim()) return;
      setLooking(true);
      setLookupError(null);
      const res = await fetch(
        `/api/cadastral/lookup?village_code=${village.village_code}&survey_no=${encodeURIComponent(raw)}`
      ).catch(() => null);
      setLooking(false);

      if (!res || !res.ok) {
        const detail = res ? await res.json().catch(() => ({})) : {};
        setLookupError(
          detail.detail ??
            `Survey number ${raw} is not in ${village.name_en}'s land record. Check the number on your 7/12 extract, or tap the plot on the map.`
        );
        onSelect(null);
        return;
      }
      const plot: PlotFeature = await res.json();
      if (plot.properties.registered_field_id) {
        setLookupError(
          `Survey number ${plot.properties.survey_no} is already registered on CropIQ. One parcel can only be insured once.`
        );
        onSelect(null);
        return;
      }
      onSelect(plot);
    },
    [village, onSelect]
  );

  const selectFromMap = useCallback(
    (plot: PlotFeature) => {
      setSurveyNo(plot.properties.survey_no ?? '');
      if (plot.properties.registered_field_id) {
        setLookupError(
          `Survey number ${plot.properties.survey_no ?? '—'} is already registered on CropIQ.`
        );
        onSelect(null);
        return;
      }
      if (!plot.properties.survey_no) {
        // Roads, streams, gairan and the village site are real polygons in the
        // record with no survey number to carry. They are not insurable land.
        setLookupError(
          'That polygon carries no survey number — it is a road, watercourse or common land, not a parcel.'
        );
        onSelect(null);
        return;
      }
      setLookupError(null);
      onSelect(plot);
    },
    [onSelect]
  );

  const pointLookup = useCallback(
    async (lat: number, lng: number) => {
      const res = await fetch(`/api/cadastral/at?lat=${lat}&lon=${lng}`).catch(() => null);
      if (!res || !res.ok) return;
      selectFromMap(await res.json());
    },
    [selectFromMap]
  );

  const villageBounds = useMemo<L.LatLngBoundsExpression | null>(() => {
    if (selected) {
      return L.geoJSON(selected as GeoJSON.GeoJsonObject).getBounds().pad(3);
    }
    if (village?.bbox) {
      const [w, s, e, n] = village.bbox;
      return [
        [s, w],
        [n, e],
      ];
    }
    return null;
  }, [village, selected]);

  const selectedId = selected?.properties.plot_id;

  return (
    <div className="space-y-4">
      {/* ── village ── */}
      <div ref={boxRef} className="relative">
        <label className="label" htmlFor="village">
          Village
        </label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint"
            aria-hidden
          />
          <input
            id="village"
            className="field !pl-9"
            value={query}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value);
              setOpenList(true);
              if (village) {
                setVillage(null);
                onSelect(null);
              }
            }}
            onFocus={() => setOpenList(true)}
            placeholder="Type in English or Marathi — Umred, उमरेड, Pachgaon…"
          />
        </div>

        {openList && villages.length > 0 && (
          <ul className="absolute z-[600] mt-1 max-h-64 w-full overflow-auto rounded-xl border bg-white py-1 shadow-lg">
            {villages.map((v) => (
              <li key={v.village_code}>
                <button
                  type="button"
                  onClick={() => pickVillage(v)}
                  className="flex w-full items-baseline justify-between gap-3 px-3.5 py-2 text-left hover:bg-sunken"
                >
                  <span>
                    <span className="text-[14px] font-medium">{v.name_en}</span>{' '}
                    <span className="text-[13px] text-ink-soft">{v.name}</span>
                  </span>
                  <span className="shrink-0 text-[11.5px] text-ink-faint">
                    {v.survey_count} plots
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1.5 text-[12px] text-ink-faint">
          187 villages of Umred taluka, Nagpur — from the Maharashtra land-records map.
        </p>
      </div>

      {/* ── survey number ── */}
      {village && (
        <div>
          <label className="label" htmlFor="survey">
            Survey / Gat number
          </label>
          <div className="flex gap-2">
            <input
              id="survey"
              className="field font-mono"
              value={surveyNo}
              inputMode="numeric"
              autoComplete="off"
              onChange={(e) => {
                setSurveyNo(e.target.value);
                setLookupError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  lookupSurveyNo(surveyNo);
                }
              }}
              placeholder="e.g. 33 or 84/1"
            />
            <button
              type="button"
              onClick={() => lookupSurveyNo(surveyNo)}
              disabled={!surveyNo.trim() || looking}
              className="btn-secondary shrink-0 !px-4"
            >
              {looking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : 'Find'}
            </button>
          </div>
          <p className="mt-1.5 text-[12px] text-ink-faint">
            The number on your 7/12 extract. Or tap your plot on the map below.
          </p>
        </div>
      )}

      {/* ── map ── */}
      {village && (
        <div className="relative h-[380px] w-full overflow-hidden rounded-2xl border">
          <MapContainer
            center={village.centre ? [village.centre[1], village.centre[0]] : [20.85, 79.32]}
            zoom={14}
            className="h-full w-full"
          >
            <TileLayer
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              attribution="Imagery &copy; Esri, Maxar · Boundaries: Maharashtra Bhunaksha"
              maxZoom={19}
            />
            <FitTo bounds={villageBounds} />
            <ClickToSelect onPoint={pointLookup} />
            {plots && (
              <GeoJSON
                // Restyling on selection needs a remount; react-leaflet will
                // not re-run `style` for an unchanged data reference.
                key={`${village.village_code}-${selectedId ?? 'none'}`}
                data={plots as unknown as GeoJSON.GeoJsonObject}
                style={(feature) => {
                  const p = feature?.properties as PlotProperties;
                  if (p.plot_id === selectedId) return STYLE_SELECTED;
                  if (p.registered_field_id) return STYLE_TAKEN;
                  return STYLE_PLOT;
                }}
                onEachFeature={(feature, layer) => {
                  const p = feature.properties as PlotProperties;
                  layer.bindTooltip(
                    p.survey_no
                      ? `<strong>Gat ${p.survey_no}</strong><br/>${p.area_ha.toFixed(2)} ha`
                      : 'No survey number — road or common land',
                    { sticky: true }
                  );
                  layer.on('click', () => selectFromMap(feature as unknown as PlotFeature));
                }}
              />
            )}
          </MapContainer>

          {loadingPlots && (
            <div className="absolute inset-0 z-[500] grid place-items-center bg-white/70 backdrop-blur-sm">
              <span className="flex items-center gap-2 text-[13px] font-medium">
                <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden />
                Loading {village.plot_count} plots…
              </span>
            </div>
          )}

          <div className="pointer-events-none absolute bottom-3 left-3 z-[500] rounded-xl border bg-white/92 px-3 py-2 backdrop-blur">
            <div className="space-y-1">
              {[
                ['#fbbf24', 'Available'],
                ['#ef4444', 'Already registered'],
                ['#22c55e', 'Your selection'],
              ].map(([colour, label]) => (
                <div key={label} className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded" style={{ background: colour }} />
                  <span className="text-[11px] text-ink-soft">{label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {lookupError && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-risk-high/30 bg-risk-high/5 px-3.5 py-2.5 text-[13px] text-risk-high"
        >
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {lookupError}
        </p>
      )}

      {/* ── what was chosen ── */}
      {selected && (
        <div className="rounded-xl border border-brand/30 bg-brand-soft/40 p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-brand-strong">
            <Check className="h-3 w-3" aria-hidden />
            Parcel selected from the land record
          </p>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-4">
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Survey no.</dt>
              <dd className="font-mono font-semibold">{selected.properties.survey_no}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Village</dt>
              <dd className="font-medium">{selected.properties.village_name_en}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Area</dt>
              <dd className="font-mono font-semibold">
                {selected.properties.area_ha.toFixed(2)} ha
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Taluka</dt>
              <dd className="font-medium">{selected.properties.taluka_name_en}</dd>
            </div>
          </dl>
          {(selected.properties.owner_names?.length ||
            selected.properties.khata_no?.length) && (
            <div className="mt-3 border-t border-brand/20 pt-3">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] sm:grid-cols-4">
                {selected.properties.area_reported_ha != null && (
                  <div>
                    <dt className="text-[11px] uppercase tracking-wide text-ink-faint">
                      Cultivable
                    </dt>
                    <dd className="font-mono font-semibold">
                      {selected.properties.area_reported_ha.toFixed(2)} ha
                    </dd>
                  </div>
                )}
                {selected.properties.pot_kharaba_ha != null && (
                  <div>
                    <dt className="text-[11px] uppercase tracking-wide text-ink-faint">
                      Pot kharaba
                    </dt>
                    <dd className="font-mono font-semibold">
                      {selected.properties.pot_kharaba_ha.toFixed(2)} ha
                    </dd>
                  </div>
                )}
                {selected.properties.khata_no?.length ? (
                  <div>
                    <dt className="text-[11px] uppercase tracking-wide text-ink-faint">
                      Khata no.
                    </dt>
                    <dd className="font-mono font-semibold">
                      {selected.properties.khata_no.join(', ')}
                    </dd>
                  </div>
                ) : null}
                {selected.properties.n_owners ? (
                  <div>
                    <dt className="text-[11px] uppercase tracking-wide text-ink-faint">Holders</dt>
                    <dd className="font-semibold">{selected.properties.n_owners}</dd>
                  </div>
                ) : null}
              </dl>

              {selected.properties.owner_names?.length ? (
                <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-soft">
                  <span className="font-medium text-ink">Recorded holders: </span>
                  {selected.properties.owner_names.join(' · ')}
                </p>
              ) : null}
            </div>
          )}

          <p className="mt-3 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-soft">
            <MapPin className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
            Boundary, area and holder details come from the land record, not from anything typed
            here. Treat it as a spatial index — a certified boundary comes from the taluka
            land-records office.
          </p>
        </div>
      )}
    </div>
  );
}
