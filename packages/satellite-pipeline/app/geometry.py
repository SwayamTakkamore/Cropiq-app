import math

EARTH_M_PER_DEG_LAT = 110_540.0
EARTH_M_PER_DEG_LON_EQ = 111_320.0


def validate_polygon(geometry: dict) -> list[list[list[float]]]:
    """Validates a GeoJSON Polygon: closed rings of ≥ 4 points, exterior first.

    Returns every ring. Interior rings are accepted because real parcels have
    them — a well, a farm building, a neighbour's enclave inside the boundary.
    Cadastral plots imported from the land-records map carry them for 0.4% of
    Umred, and dropping them would inflate the insured area by whatever the
    hole covers.

    Raises ValueError with a farmer-readable reason.
    """
    if not isinstance(geometry, dict):
        raise ValueError("geometry must be a GeoJSON Polygon")

    if geometry.get("type") == "MultiPolygon":
        # A handful of parcels are genuinely in two pieces — land split by a
        # road or a watercourse. Validate every part, and return the largest
        # one's rings so area and bbox describe the main body rather than
        # silently averaging two separated places.
        parts = geometry.get("coordinates")
        if not isinstance(parts, list) or not parts:
            raise ValueError("geometry must contain at least one polygon")
        validated = [validate_polygon({"type": "Polygon", "coordinates": p}) for p in parts]
        return max(validated, key=lambda rings: _ring_area_ha(rings[0]))

    if geometry.get("type") != "Polygon":
        raise ValueError("geometry must be a GeoJSON Polygon")
    rings = geometry.get("coordinates")
    if not isinstance(rings, list) or not rings:
        raise ValueError("geometry must contain at least one ring")
    for ring in rings:
        if not isinstance(ring, list) or len(ring) < 4:
            raise ValueError("polygon ring needs at least 4 points")
        if ring[0] != ring[-1]:
            raise ValueError("polygon ring must be closed (first point == last point)")
        for pt in ring:
            if (
                not isinstance(pt, list)
                or len(pt) != 2
                or not (-180 <= pt[0] <= 180)
                or not (-90 <= pt[1] <= 90)
            ):
                raise ValueError(f"invalid coordinate: {pt}")
    return rings


def _ring_area_ha(ring: list[list[float]]) -> float:
    """Equirectangular-projected shoelace area. Accurate to <0.5% at field scale."""
    lat0 = math.radians(sum(p[1] for p in ring) / len(ring))
    m_per_deg_lon = EARTH_M_PER_DEG_LON_EQ * math.cos(lat0)
    pts = [(p[0] * m_per_deg_lon, p[1] * EARTH_M_PER_DEG_LAT) for p in ring]
    area = 0.0
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        area += x1 * y2 - x2 * y1
    return abs(area) / 2.0 / 10_000.0


def polygon_area_ha(rings: list[list[list[float]]]) -> float:
    """Area of the exterior ring less any holes — the ground actually insured."""
    if not rings:
        return 0.0
    return max(0.0, _ring_area_ha(rings[0]) - sum(_ring_area_ha(r) for r in rings[1:]))


def polygon_bbox(rings: list[list[list[float]]]) -> list[float]:
    """Bounding box of the exterior ring; holes are inside it by definition."""
    ring = rings[0]
    lons = [p[0] for p in ring]
    lats = [p[1] for p in ring]
    return [min(lons), min(lats), max(lons), max(lats)]
