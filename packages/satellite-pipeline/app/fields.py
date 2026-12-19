"""Seed field registry — five wheat fields near Nagpur (21.12 N, 79.09 E).

FARM-001 (North Plot) carries the drought narrative: NDVI 0.75 → 0.18 across the
final 30 days, with NDMI crossing −0.10 about three satellite passes before NDVI
crosses 0.30. FARM-005 (Canal Edge) is deliberately small so the low-confidence
path is visible.
"""

import math
import os

from app.geometry import polygon_area_ha, polygon_bbox


def _rect(lon: float, lat: float, dlon: float, dlat: float) -> dict:
    ring = [
        [lon, lat],
        [lon + dlon, lat],
        [lon + dlon, lat + dlat],
        [lon, lat + dlat],
        [lon, lat],
    ]
    return {"type": "Polygon", "coordinates": [ring]}


_SEEDS = [
    # field_id, name, geometry, planting_date, scenario
    ("FARM-001", "North Plot", _rect(79.090, 21.140, 0.00175, 0.00165), "2026-03-14", "drought"),
    ("FARM-002", "East Strip", _rect(79.110, 21.120, 0.00200, 0.00082), "2026-03-20", "declining"),
    ("FARM-003", "South Block", _rect(79.085, 21.100, 0.00150, 0.00128), "2026-03-10", "healthy"),
    ("FARM-004", "West Terrace", _rect(79.060, 21.125, 0.00160, 0.00120), "2026-03-18", "healthy"),
    ("FARM-005", "Canal Edge", _rect(79.100, 21.155, 0.00065, 0.00058), "2026-03-25", "healthy"),
]


# Centre of the drought this season.
#
# Umred taluka, whose land record the app registers fields against: 79.20 E,
# 20.85 N is the centroid of its 187 villages, near Surjpur and Piprdol. At a
# 6 km radius across a 42 × 38 km taluka this leaves 22 villages in drought, 98
# declining and 67 healthy — a regional pattern a farmer can recognise, rather
# than every field telling the same story.
#
# The seeded FARM-001…005 near Nagpur city are unaffected: their scenarios are
# literal in _SEEDS, and this function only decides for newly registered fields.
#
# Overridable so the story can be moved to whichever village is being
# demonstrated without a rebuild.
DROUGHT_CENTRE = (
    float(os.getenv("DROUGHT_CENTRE_LON", "79.2017")),
    float(os.getenv("DROUGHT_CENTRE_LAT", "20.8541")),
)
DROUGHT_RADIUS_KM = float(os.getenv("DROUGHT_RADIUS_KM", "6.0"))


def scenario_for(lon: float, lat: float) -> str:
    """Which weather story a newly registered field falls under.

    Drought is regional, not per-plot: a field inside the affected district
    shows the same stress its neighbours do, and a field outside it does not.
    In STUB_MODE this decides which synthetic curve the field follows; with
    STUB_MODE=false real imagery decides and this is ignored.
    """
    dx_km = (lon - DROUGHT_CENTRE[0]) * 111.32 * math.cos(math.radians(lat))
    dy_km = (lat - DROUGHT_CENTRE[1]) * 110.54
    distance_km = math.hypot(dx_km, dy_km)
    if distance_km <= DROUGHT_RADIUS_KM:
        return "drought"
    if distance_km <= DROUGHT_RADIUS_KM * 2.5:
        return "declining"
    return "healthy"


def _cadastral_seeds() -> list[dict] | None:
    """Real Umred parcels to seed the demo fields onto, or None.

    The rectangles below sit over Nagpur city, so the boundary a farmer was
    shown on their first visit was a square drawn across rooftops. Once the
    land record is loaded there is no reason to invent a shape: a real parcel
    gives a real polygon over real farmland, with a gat number the farmer can
    check against their own 7/12.

    Each seed is drawn from the distance band its scenario expects, so the
    drought story still lines up with where the drought is.
    """
    from app import cadastral

    if not cadastral.enabled():
        return None

    try:
        db = cadastral._db()
        picked: list[dict] = []
        used: set[str] = set()
        for _, _, _, _, scenario in _SEEDS:
            plot = _parcel_for_scenario(db, scenario, used)
            if plot is None:
                return None
            used.add(plot["_id"])
            picked.append(plot)
        return picked
    except Exception:
        # Seeding must never be the reason the service will not start.
        return None


# A large share of Umred's parcels are held by the state, a department, or a
# company. They are real records but not farmers, and a demo field owned by an
# irrigation board reads as a mistake.
_INSTITUTIONAL = (
    "शासन", "सरकार", "विभाग", "मंडळ", "महामंडळ", "तलाव", "रस्‍ते", "रस्ते", "सडक",
    "ग्रामपंचायत", "कंपनी", "प्रोजेक्ट", "डब्", "सी.एल", "बँक", "संस्था", "देवस्थान",
)


def _held_by_a_person(plot: dict) -> bool:
    names = plot.get("owner_names") or []
    if not names:
        return False
    return not any(marker in name for name in names for marker in _INSTITUTIONAL)


def _parcel_for_scenario(db, scenario: str, used: set[str]) -> dict | None:
    """One single-owner parcel from the distance band this scenario implies."""
    lon, lat = DROUGHT_CENTRE
    if scenario == "drought":
        max_km = DROUGHT_RADIUS_KM
        min_km = 0.0
    elif scenario == "declining":
        max_km = DROUGHT_RADIUS_KM * 2.5
        min_km = DROUGHT_RADIUS_KM
    else:
        max_km = DROUGHT_RADIUS_KM * 6
        min_km = DROUGHT_RADIUS_KM * 2.5

    query = {
        "kind": "parcel",
        "n_owners": 1,
        "survey_no": {"$ne": None},
        "area_ha": {"$gte": 0.8, "$lte": 4.0},
        # Against `geometry`, which carries the 2dsphere index. `centroid` has
        # none, and adding one for a seed path is not worth an index slot.
        "geometry": {
            "$nearSphere": {
                "$geometry": {"type": "Point", "coordinates": [lon, lat]},
                "$minDistance": min_km * 1000,
                "$maxDistance": max_km * 1000,
            }
        },
    }
    for plot in db.cadastral_plots.find(query).limit(120):
        if plot["_id"] not in used and _held_by_a_person(plot):
            return plot
    return None


def seed_fields() -> list[dict]:
    parcels = _cadastral_seeds()

    fields = []
    for index, (field_id, name, geometry, planting_date, scenario) in enumerate(_SEEDS):
        cadastral_ref = None
        if parcels:
            plot = parcels[index]
            geometry = plot["geometry"]
            name = f"Gat {plot.get('survey_no')}, {plot.get('village_name_en') or ''}".strip(", ")
            cadastral_ref = {
                "plot_id": plot["_id"],
                "survey_no": plot.get("survey_no"),
                "plot_uid": plot.get("plot_uid"),
                "village_code": plot.get("village_code"),
                "village_name": plot.get("village_name"),
                "village_name_en": plot.get("village_name_en"),
                "taluka_name": plot.get("taluka_name"),
                "taluka_name_en": plot.get("taluka_name_en"),
                "district_name": plot.get("district_name"),
                "area_ha": plot.get("area_ha"),
                "area_reported_ha": plot.get("area_reported_ha"),
                "pot_kharaba_ha": plot.get("pot_kharaba_ha"),
                "owner_names": plot.get("owner_names") or [],
                "n_owners": plot.get("n_owners") or 0,
                "khata_no": plot.get("khata_no") or [],
                "n_holders": plot.get("n_holders") or 0,
            }

        rings = geometry["coordinates"]
        # A parcel may be a MultiPolygon; area and bbox want the outer rings.
        if geometry["type"] == "MultiPolygon":
            rings = geometry["coordinates"][0]

        fields.append(
            {
                "field_id": field_id,
                "name": name,
                "crop": "wheat",
                "geometry": geometry,
                "bbox": polygon_bbox(rings),
                "area_ha": round(polygon_area_ha(rings), 2),
                "planting_date": planting_date,
                "owner_pk": None,  # bound at farm registration via wallet
                "scenario": scenario,
                "cadastral": cadastral_ref,
            }
        )
    return fields
