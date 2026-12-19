import Link from 'next/link';
import { riskLevel, type FieldSummary } from '@/lib/types';

const SURFACES = {
  low: 'bg-green-50 border-green-200',
  moderate: 'bg-yellow-50 border-yellow-200',
  high: 'bg-orange-50 border-orange-200',
  critical: 'bg-red-50 border-red-200',
};

const BADGES = {
  low: 'bg-green-100 text-green-800',
  moderate: 'bg-yellow-100 text-yellow-800',
  high: 'bg-orange-100 text-orange-800',
  critical: 'bg-red-100 text-red-800',
};

export function RiskCard({ field, trend }: { field: FieldSummary; trend?: number }) {
  const level = riskLevel(field.risk);
  const arrow = trend === undefined ? '' : trend < -0.005 ? ' ↓' : trend > 0.005 ? ' ↑' : ' →';

  return (
    <Link
      href={`/fields/${field.field_id}`}
      className={`block p-4 rounded-lg border transition-shadow hover:shadow-md ${SURFACES[level]}`}
    >
      <div className="flex justify-between items-start">
        <div>
          <h3 className="font-semibold">{field.name}</h3>
          <p className="text-sm text-gray-600 capitalize">
            {field.crop} · {field.area_ha} ha
          </p>
        </div>
        {/* Colour is never the only signal — the level is always written out. */}
        <span className={`px-2 py-1 text-xs font-semibold rounded-full uppercase ${BADGES[level]}`}>
          {level}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
        <div>
          <span className="text-gray-500 block text-xs">Impact</span>
          <span className="font-medium">{field.impact.toFixed(1)}%</span>
        </div>
        <div>
          <span className="text-gray-500 block text-xs">NDVI</span>
          <span className="font-medium">
            {field.latest_ndvi !== null ? field.latest_ndvi.toFixed(2) : '—'}
            {arrow}
          </span>
        </div>
        <div>
          <span className="text-gray-500 block text-xs">Alerts</span>
          <span className="font-medium">{field.alerts}</span>
        </div>
      </div>
    </Link>
  );
}
