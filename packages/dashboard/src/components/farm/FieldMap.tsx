'use client';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import L from 'leaflet';
import { GeoJSON, MapContainer, TileLayer, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import type { Field } from '@/lib/types';

/**
 * The registered boundary, over the ground it actually covers.
 *
 * This is the shape the satellite is read for — every index, every warning and
 * every claim derives from these pixels and no others. A farmer should be able
 * to look at it and recognise their own field, which is the only check anyone
 * can make that we are monitoring the right land.
 */
function Fit({ geometry }: { geometry: Field['geometry'] }) {
  const map = useMap();
  useEffect(() => {
    const layer = L.geoJSON({ type: 'Feature', geometry, properties: {} } as GeoJSON.GeoJsonObject);
    map.fitBounds(layer.getBounds(), { padding: [28, 28], maxZoom: 17 });
    // Keyed on the geometry's own coordinates rather than the object, which is
    // rebuilt on every render and would refit continuously.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(geometry), map]);
  return null;
}

export function FieldMap({ field }: { field: Field }) {
  const t = useTranslations('map');
  const feature = {
    type: 'Feature' as const,
    geometry: field.geometry,
    properties: { name: field.name },
  };
  const centre: [number, number] = [
    (field.bbox[1] + field.bbox[3]) / 2,
    (field.bbox[0] + field.bbox[2]) / 2,
  ];

  return (
    <section className="card overflow-hidden">
      <div className="border-b px-5 py-3.5">
        <h2 className="font-semibold">{t('title')}</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-soft">
          {field.cadastral?.survey_no
            ? t('fromRecord', {
                survey: field.cadastral.survey_no,
                village: field.cadastral.village_name_en ?? field.cadastral.village_name ?? '',
              })
            : t('approximated')}{' '}
          {t('everyClaim')}
        </p>
      </div>
      <div className="h-[300px] w-full">
        <MapContainer center={centre} zoom={16} className="h-full w-full">
          <TileLayer
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            attribution="Imagery &copy; Esri, Maxar"
            maxZoom={19}
          />
          <Fit geometry={field.geometry} />
          <GeoJSON
            data={feature as GeoJSON.GeoJsonObject}
            style={{ color: '#22c55e', weight: 3, opacity: 1, fillOpacity: 0.18 }}
          />
        </MapContainer>
      </div>
      <p className="px-5 py-3 text-[11.5px] leading-relaxed text-ink-faint">
        {t('monitored', { area: field.area_ha })}{' '}
        {field.cadastral?.area_ha != null &&
          `${t('recordStates', { area: field.cadastral.area_ha.toFixed(2) })} `}
        {t('caveat')}
      </p>
    </section>
  );
}
