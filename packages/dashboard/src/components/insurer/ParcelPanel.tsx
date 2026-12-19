'use client';
import { useEffect } from 'react';
import L from 'leaflet';
import { GeoJSON, MapContainer, TileLayer, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { Landmark } from 'lucide-react';
import type { ClaimEvidence } from '@/lib/types';

/**
 * The ground one claim is about.
 *
 * An assessor settling a payout is otherwise looking at a 64-character hash.
 * This is the parcel behind it: the boundary the revenue department holds, its
 * gat number, and the village — all of it public record, none of it a crop
 * measurement.
 *
 * What is deliberately absent is as important as what is here. The indices,
 * the loss figure and the farmer's identity stay withheld; the claim is
 * settled on the proof, and showing the evidence here would make the proof
 * pointless.
 */
function Fit({ geometry }: { geometry: object }) {
  const map = useMap();
  useEffect(() => {
    const layer = L.geoJSON({ type: 'Feature', geometry, properties: {} } as GeoJSON.GeoJsonObject);
    map.fitBounds(layer.getBounds(), { padding: [24, 24], maxZoom: 17 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(geometry), map]);
  return null;
}

export function ParcelPanel({ parcel }: { parcel: NonNullable<ClaimEvidence['parcel']> }) {
  const village = parcel.village_name_en ?? parcel.village_name ?? '—';

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold">
          <Landmark className="h-3.5 w-3.5 text-ink-faint" aria-hidden />
          {parcel.survey_no ? `Gat ${parcel.survey_no}` : 'Parcel'}, {village}
        </p>
        <p className="text-[12px] text-ink-faint">
          {parcel.area_ha != null && `${parcel.area_ha.toFixed(2)} ha · `}
          {parcel.taluka_name_en ?? ''} {parcel.district_name ?? ''}
        </p>
      </div>
      <div className="h-[220px] w-full">
        <MapContainer center={[20.85, 79.2]} zoom={15} className="h-full w-full">
          <TileLayer
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            attribution="Imagery &copy; Esri, Maxar"
            maxZoom={19}
          />
          <Fit geometry={parcel.geometry} />
          <GeoJSON
            data={{ type: 'Feature', geometry: parcel.geometry, properties: {} } as GeoJSON.GeoJsonObject}
            style={{ color: '#6366f1', weight: 3, opacity: 1, fillOpacity: 0.15 }}
          />
        </MapContainer>
      </div>
      <p className="px-4 py-2.5 text-[11.5px] leading-relaxed text-ink-faint">
        Boundary from the Maharashtra land record — public information, and the only thing about
        this farm disclosed to you. The crop measurements behind the claim stay with the farmer;
        the proof is what tells you they were below the insured level.
      </p>
    </div>
  );
}
