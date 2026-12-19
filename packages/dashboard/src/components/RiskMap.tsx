'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { GeoJSON, MapContainer, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { useTranslations } from 'next-intl';
import { Layers, Loader2 } from 'lucide-react';
import { fccColour, RISK_COLORS, riskLevel, type FieldSummary } from '@/lib/types';

type LayerId = 'risk' | 'fcc' | 'terrain' | 'satellite';

interface LayerSpec {
  id: LayerId;
  label: string;
  hint: string;
  url: string;
  attribution: string;
  maxZoom?: number;
  /** Dark basemaps need light polygon outlines. */
  dark?: boolean;
}

const LAYERS: LayerSpec[] = [
  {
    id: 'risk',
    label: 'Risk',
    hint: 'Fields coloured by predicted yield impact, over a street map.',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 19,
  },
  {
    id: 'fcc',
    label: 'FCC',
    hint: 'False-colour composite from the latest pass: NIR→red, red→green, green→blue. Healthy crop glows red; stressed ground turns grey-brown.',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Imagery &copy; Esri · composite from Sentinel-2 bands',
    maxZoom: 19,
    dark: true,
  },
  {
    id: 'terrain',
    label: 'Terrain',
    hint: 'Elevation and contours — useful for reading drainage and where water collects.',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenTopoMap (CC-BY-SA) · SRTM',
    maxZoom: 17,
  },
  {
    id: 'satellite',
    label: 'Satellite',
    hint: 'True-colour aerial imagery — the field as the eye would see it.',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
    maxZoom: 19,
    dark: true,
  },
];

interface FieldFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: {
      field_id: string;
      name: string;
      crop: string;
      risk: number;
      impact: number;
      fcc: string;
      ndvi: number | null;
    };
    geometry: { type: 'Polygon'; coordinates: number[][][] };
  }>;
}

function toGeoJSON(fields: FieldSummary[]): FieldFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: fields.map((f) => ({
      type: 'Feature',
      properties: {
        field_id: f.field_id,
        name: f.name,
        crop: f.crop,
        risk: f.risk,
        impact: f.impact,
        fcc: fccColour(f.latest_bands),
        ndvi: f.latest_ndvi,
      },
      geometry: f.geometry,
    })),
  };
}

/**
 * Frames the fields once, and only again when the set of fields changes.
 *
 * Keyed on the field ids rather than the collection object: `toGeoJSON`
 * returns a fresh object every render, so depending on it directly refits on
 * every render. That is invisible until something else in the map updates
 * state — the parcel overlay does, on every pan — at which point each attempt
 * to zoom in is immediately undone and the map appears stuck.
 */
function FitBounds({ data }: { data: FieldFeatureCollection }) {
  const map = useMap();
  const key = data.features.map((f) => f.properties.field_id).join('|');
  useEffect(() => {
    if (data.features.length > 0) {
      map.fitBounds(L.geoJSON(data as GeoJSON.GeoJsonObject).getBounds(), { padding: [50, 50] });
    }
    // `data` is deliberately not a dependency — see above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
}

/** Hands the Leaflet instance up, so controls outside the map can drive it. */
function CaptureMap({ onMap }: { onMap: (map: L.Map) => void }) {
  const map = useMap();
  useEffect(() => {
    onMap(map);
  }, [map, onMap]);
  return null;
}

/**
 * Cadastral parcel boundaries for whatever the map is currently showing.
 *
 * Fetched by viewport rather than all at once — the taluka is 30,149 plots and
 * only the ones on screen are worth drawing. Below zoom 14 the overlay is off:
 * at that scale the parcels are smaller than the line used to draw them, so it
 * would render as a grey wash that hides the imagery underneath.
 */
const CADASTRAL_MIN_ZOOM = 14;

interface CadastralCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    id: string;
    geometry: { type: 'Polygon'; coordinates: number[][][] };
    properties: { survey_no: string | null; village_name_en: string; area_ha: number };
  }>;
  truncated: boolean;
}

/** What the overlay currently has to say for itself. */
export type CadastralState = 'loading' | 'ok' | 'zoom-in' | 'outside' | 'empty';

function CadastralOverlay({
  onState,
  coverage,
  ownPlotIds,
}: {
  onState: (state: CadastralState) => void;
  coverage: [number, number, number, number] | null;
  /** The parcels this farmer has registered. Everything else on the sheet is
   *  somebody else's land and is drawn as context, not as a highlight. */
  ownPlotIds: Set<string>;
}) {
  const [data, setData] = useState<CadastralCollection | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(
    async (map: L.Map) => {
      const b = map.getBounds();

      // Outside the loaded taluka entirely. Distinguishing this from "not
      // zoomed in far enough" matters: both look like an empty overlay, but
      // only one of them is fixed by zooming.
      if (
        coverage &&
        (b.getWest() > coverage[2] ||
          b.getEast() < coverage[0] ||
          b.getSouth() > coverage[3] ||
          b.getNorth() < coverage[1])
      ) {
        setData(null);
        onState('outside');
        return;
      }

      if (map.getZoom() < CADASTRAL_MIN_ZOOM) {
        setData(null);
        onState('zoom-in');
        return;
      }

      const token = ++requestRef.current;
      onState('loading');
      const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(',');
      const res = await fetch(`/api/cadastral/plots?bbox=${bbox}&limit=1200`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      // A slow response for a viewport the user has already left must not
      // replace the one they are looking at now.
      if (token !== requestRef.current) return;
      setData(res);
      onState(res?.features.length ? 'ok' : 'empty');
    },
    [onState, coverage]
  );

  const map = useMapEvents({
    moveend: () => load(map),
    zoomend: () => load(map),
  });

  useEffect(() => {
    load(map);
  }, [map, load]);

  if (!data?.features.length) return null;

  return (
    <GeoJSON
      // Identity of the fetch, not of the contents: two viewports can share a
      // long id prefix, and a stale key would keep the old layer on screen.
      key={`cadastral-${requestRef.current}`}
      data={data as unknown as GeoJSON.GeoJsonObject}
      // Only the farmer's own parcels are highlighted. Drawing every parcel
      // in the viewport the same weight made a farmer's own field impossible
      // to find on a sheet of 700, which is the one thing the overlay is for.
      style={(feature) =>
        ownPlotIds.has(String(feature?.id ?? ''))
          ? { color: '#22c55e', weight: 3, opacity: 1, fillColor: '#22c55e', fillOpacity: 0.3 }
          : { color: '#9ca3af', weight: 0.7, opacity: 0.35, fillOpacity: 0 }
      }
      onEachFeature={(feature, layer) => {
        const p = feature.properties;
        const mine = ownPlotIds.has(String(feature.id ?? ''));
        if (p.survey_no) {
          layer.bindTooltip(
            `${mine ? '<strong>Your field</strong><br/>' : ''}` +
              `<strong>Gat ${p.survey_no}</strong> · ${p.village_name_en}<br/>${p.area_ha.toFixed(2)} ha`,
            { sticky: true }
          );
        }
      }}
    />
  );
}

function Legend({ layer }: { layer: LayerSpec }) {
  if (layer.id === 'fcc') {
    return (
      <div className="pointer-events-none absolute bottom-3 left-3 z-[500] rounded-xl border bg-white/92 px-3 py-2 backdrop-blur">
        <p className="text-[10px] font-bold uppercase tracking-wider text-ink-faint">
          False colour
        </p>
        <div className="mt-1.5 space-y-1">
          {[
            ['rgb(220,60,55)', 'Dense healthy canopy'],
            ['rgb(150,90,80)', 'Thinning / stressed'],
            ['rgb(110,105,100)', 'Bare or failed'],
          ].map(([colour, label]) => (
            <div key={label} className="flex items-center gap-2">
              <span className="h-3 w-3 rounded" style={{ background: colour }} />
              <span className="text-[11px] text-ink-soft">{label}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (layer.id !== 'risk') return null;

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-[500] rounded-xl border bg-white/92 px-3 py-2 backdrop-blur">
      <p className="text-[10px] font-bold uppercase tracking-wider text-ink-faint">Risk</p>
      <div className="mt-1.5 space-y-1">
        {(['low', 'moderate', 'high', 'critical'] as const).map((level) => (
          <div key={level} className="flex items-center gap-2">
            <span className="h-3 w-3 rounded" style={{ background: RISK_COLORS[level] }} />
            <span className="text-[11px] capitalize text-ink-soft">{level}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

interface Coverage {
  available: boolean;
  talukas?: string[];
  bbox?: [number, number, number, number] | null;
}

export function RiskMap({ fields }: { fields: FieldSummary[] }) {
  const t = useTranslations('map');
  const [layerId, setLayerId] = useState<LayerId>('risk');
  const [cadastral, setCadastral] = useState(false);
  const [cadastralState, setCadastralState] = useState<CadastralState>('loading');
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layer = LAYERS.find((l) => l.id === layerId)!;
  const geojson = fields.length > 0 ? toGeoJSON(fields) : null;

  // Which parcels belong to this farmer, for the overlay to pick out. Built
  // from the registered fields rather than fetched, so it costs nothing.
  const ownPlotIds = useMemo(
    () => new Set(fields.map((f) => f.cadastral?.plot_id).filter(Boolean) as string[]),
    [fields]
  );

  const onCadastralState = useCallback((state: CadastralState) => {
    setCadastralState(state);
  }, []);

  const onMap = useCallback((map: L.Map) => {
    mapRef.current = map;
  }, []);

  useEffect(() => {
    fetch('/api/cadastral')
      .then((r) => (r.ok ? r.json() : { available: false }))
      .catch(() => ({ available: false }))
      .then(setCoverage);
  }, []);

  const coverageBbox = coverage?.bbox ?? null;
  const talukaName = coverage?.talukas?.join(', ') ?? 'the loaded taluka';

  /** Frames the land-records area, since no field currently sits inside it. */
  const goToCoverage = useCallback(() => {
    if (!mapRef.current || !coverageBbox) return;
    const [w, s, e, n] = coverageBbox;
    mapRef.current.fitBounds(
      [
        [s, w],
        [n, e],
      ],
      { padding: [20, 20] }
    );
  }, [coverageBbox]);

  return (
    <div className="space-y-2">
      {/* Layer switcher */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex gap-1 rounded-xl border bg-white p-1">
          {LAYERS.map((l) => (
            <button
              key={l.id}
              onClick={() => setLayerId(l.id)}
              aria-pressed={layerId === l.id}
              title={l.hint}
              className={`rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                layerId === l.id ? 'bg-ink text-white' : 'text-ink-soft hover:bg-sunken'
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>

        {/* Cadastral is an overlay, not a basemap: it composes with whichever
            of the four is selected, which is the point of a hybrid view. */}
        <button
          onClick={() => setCadastral((on) => !on)}
          aria-pressed={cadastral}
          title={t('parcelHint')}
          className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[12.5px] font-medium transition-colors ${
            cadastral ? 'border-ink bg-ink text-white' : 'bg-white text-ink-soft hover:bg-sunken'
          }`}
        >
          {cadastralState === 'loading' && cadastral ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Layers className="h-3.5 w-3.5" aria-hidden />
          )}
          {t('myParcel')}
        </button>

        {cadastral && cadastralState === 'zoom-in' && (
          <span className="text-[12px] text-ink-faint">{t('zoomIn')}</span>
        )}

        {/* An empty overlay has two very different causes, and saying which
            one saves the guessing. None of the seeded fields sit inside the
            loaded taluka, so this is the common case on a fresh install. */}
        {cadastral && cadastralState === 'outside' && (
          <span className="flex items-center gap-2 text-[12px] text-ink-faint">
            No land records here — {talukaName} taluka is further south.
            {coverageBbox && (
              <button
                onClick={goToCoverage}
                className="rounded-lg border bg-white px-2 py-1 text-[12px] font-medium text-ink-soft hover:bg-sunken"
              >
                Take me there
              </button>
            )}
          </span>
        )}

        {cadastral && cadastralState === 'empty' && (
          <span className="text-[12px] text-ink-faint">
            No parcels in this view — try panning within {talukaName}.
          </span>
        )}
      </div>

      <div className="relative h-[420px] w-full overflow-hidden rounded-2xl border">
        <MapContainer center={[21.13, 79.09]} zoom={13} className="h-full w-full">
          <TileLayer
            key={layer.id}
            url={layer.url}
            attribution={layer.attribution}
            maxZoom={layer.maxZoom ?? 19}
          />
          <CaptureMap onMap={onMap} />
          {cadastral && (
            <CadastralOverlay
              onState={onCadastralState}
              coverage={coverageBbox}
              ownPlotIds={ownPlotIds}
            />
          )}
          {geojson && (
            <>
              <FitBounds data={geojson} />
              <GeoJSON
                key={`${layer.id}-${geojson.features.map((f) => f.properties.field_id).join()}`}
                data={geojson as GeoJSON.GeoJsonObject}
                style={(feature) => {
                  const p = feature?.properties;
                  if (layer.id === 'fcc') {
                    return {
                      fillColor: p?.fcc ?? '#3f3f46',
                      fillOpacity: 0.92,
                      weight: 2,
                      color: '#ffffff',
                      opacity: 0.9,
                    };
                  }
                  if (layer.id === 'risk') {
                    return {
                      fillColor: RISK_COLORS[riskLevel(p?.risk ?? 0)],
                      fillOpacity: 0.55,
                      weight: 2,
                      color: '#374151',
                      opacity: 1,
                    };
                  }
                  // Over imagery and terrain, outline the boundary without
                  // hiding what is underneath.
                  return {
                    fillColor: RISK_COLORS[riskLevel(p?.risk ?? 0)],
                    fillOpacity: 0.18,
                    weight: 2.5,
                    color: layer.dark ? '#ffffff' : '#1f2937',
                    opacity: 0.95,
                  };
                }}
                onEachFeature={(feature, mapLayer) => {
                  const p = feature.properties;
                  const ndvi = p.ndvi !== null ? p.ndvi.toFixed(2) : '—';
                  mapLayer.bindTooltip(
                    `<strong>${p.name}</strong><br/>${p.crop} · NDVI ${ndvi} · ${riskLevel(
                      p.risk
                    ).toUpperCase()} · impact ${p.impact.toFixed(0)}%`
                  );
                  mapLayer.on('click', () => {
                    window.location.href = `/dashboard/fields/${p.field_id}`;
                  });
                }}
              />
            </>
          )}
        </MapContainer>
        <Legend layer={layer} />
      </div>

      <p className="text-[12px] leading-relaxed text-ink-faint">
        {layer.hint}
        {cadastral && (
          <>
            {' '}
            Your fields are outlined in green; the faint outlines are neighbouring parcels, shown
            for context. Boundaries come from the Maharashtra land-records map. Each village sheet
            is georeferenced separately by the portal, so a parcel can sit tens of metres from where
            the imagery puts it — the shape is reliable, the absolute position is not
            survey-grade.
          </>
        )}
      </p>
    </div>
  );
}
