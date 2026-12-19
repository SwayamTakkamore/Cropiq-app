"""Cadastral plot lookup — the survey-number layer.

Indian farmers do not know their land as a latitude and a longitude. They know
it as a **survey number** (गट क्रमांक / Gat No.) in a named village, which is
what their 7/12 extract and their land deed are written against. This module
is what lets the app accept that identifier and return the real boundary.

The data is Umred taluka, Nagpur — 30,149 plots across 187 villages,
vectorised from the Maharashtra Bhunaksha portal by the vidarbha-cadastral
project and loaded by scripts/import-cadastral.py.

**This is a spatial index, not authoritative cadastre.** The source is a
rendered government map traced back into vectors; the portal's own disclaimer
says its maps are for viewing and cannot be used for legal purposes. A
certified boundary comes from the taluka Deputy Superintendent of Land
Records. What it is good for — and what the app uses it for — is letting a
farmer point at their actual parcel instead of typing a coordinate, and
letting an insurer see that two claims are not the same field.

Mongo-only by design. With STORAGE_BACKEND=memory these endpoints report
themselves unavailable rather than failing at query time, which keeps the
default test suite free of a database.
"""

import os
import re

from app.logging_setup import log

# Devanagari digits appear in survey numbers typed off a 7/12 extract.
_DEVANAGARI_DIGITS = {chr(0x0966 + i): str(i) for i in range(10)}

# A whole village at once is the normal request; the largest in Umred has 792
# plots. The cap exists so a dragged-out viewport cannot ask for the taluka.
MAX_PLOTS = 2000


def enabled() -> bool:
    return os.getenv("STORAGE_BACKEND") == "mongo"


def _db():
    from app.mongo import get_db

    return get_db()


def normalise_survey_no(raw: str) -> str:
    """Reduces a typed survey number to the form the portal stores.

    Handles Devanagari digits, stray spaces around the subdivision slash, and
    the several ways people write "84/1".
    """
    s = "".join(_DEVANAGARI_DIGITS.get(ch, ch) for ch in (raw or "").strip())
    s = re.sub(r"\s*[/\-]\s*", "/", s)
    return re.sub(r"\s+", "", s).upper()


def _feature(plot: dict) -> dict:
    """One plot as a GeoJSON Feature, with the geometry the caller came for."""
    return {
        "type": "Feature",
        "id": plot["_id"],
        "geometry": plot["geometry"],
        "properties": _properties(plot),
    }


def _properties(plot: dict) -> dict:
    return {
        "plot_id": plot["_id"],
        "kind": plot.get("kind", "parcel"),
        "survey_no": plot.get("survey_no"),
        "plot_uid": plot.get("plot_uid"),
        "village_code": plot.get("village_code"),
        "village_name": plot.get("village_name"),
        "village_name_en": plot.get("village_name_en"),
        "taluka_name": plot.get("taluka_name"),
        "taluka_name_en": plot.get("taluka_name_en"),
        "district_name": plot.get("district_name"),
        "area_ha": plot.get("area_ha"),
        "area_sqm": plot.get("area_sqm"),
        # The record's own figures. `area_reported_ha` is the *cultivable*
        # area and is 0 where a plot is booked entirely as kharaba, so it is
        # not a substitute for the plot size.
        "area_reported_ha": plot.get("area_reported_ha"),
        "area_sqm_portal": plot.get("area_sqm_portal"),
        # Uncultivable area. Reported per khata rather than per plot, so it
        # can exceed the plot's own area and is never subtracted from one.
        "pot_kharaba_ha": plot.get("pot_kharaba_ha"),
        "owner_names": plot.get("owner_names") or [],
        "n_owners": plot.get("n_owners") or 0,
        "khata_no": plot.get("khata_no") or [],
        "n_holders": plot.get("n_holders") or 0,
        "owner_plots": plot.get("owner_plots") or [],
        "geometry_source": plot.get("geometry_source"),
        "centroid": plot.get("centroid", {}).get("coordinates"),
    }


def coverage() -> dict:
    """What cadastral data is loaded, for the health endpoint and the UI.

    The UI needs this to decide whether to offer survey-number entry at all —
    outside a loaded taluka the only honest option is manual coordinates.
    """
    if not enabled():
        return {"available": False, "reason": "STORAGE_BACKEND is not mongo"}
    try:
        db = _db()
        # Only numbered parcels count as coverage. Roads and streams are drawn
        # for context and can never be registered as a field.
        plots = db.cadastral_plots.count_documents({"kind": {"$ne": "context"}})
        if plots == 0:
            return {
                "available": False,
                "reason": "no cadastral data imported — run scripts/import-cadastral.py",
            }
        talukas = sorted(
            {
                (doc.get("taluka_name_en") or doc.get("taluka_name") or "").strip()
                for doc in db.cadastral_villages.find({}, {"taluka_name_en": 1, "taluka_name": 1})
            }
        )
        # The extent of what is loaded. The map needs this to tell "zoom in
        # further" apart from "there are no land records here at all" — two
        # very different answers that both otherwise render as an empty
        # overlay.
        extent = list(
            db.cadastral_villages.aggregate(
                [
                    {
                        "$group": {
                            "_id": None,
                            "w": {"$min": {"$arrayElemAt": ["$bbox", 0]}},
                            "s": {"$min": {"$arrayElemAt": ["$bbox", 1]}},
                            "e": {"$max": {"$arrayElemAt": ["$bbox", 2]}},
                            "n": {"$max": {"$arrayElemAt": ["$bbox", 3]}},
                        }
                    }
                ]
            )
        )
        bbox = None
        if extent and all(extent[0].get(k) is not None for k in "wsen"):
            e = extent[0]
            bbox = [e["w"], e["s"], e["e"], e["n"]]

        return {
            "available": True,
            "plots": plots,
            "villages": db.cadastral_villages.estimated_document_count(),
            "talukas": [t for t in talukas if t],
            "bbox": bbox,
        }
    except Exception as exc:  # a missing database must not take the app down
        log.warning("cadastral coverage check failed", extra={"reason": str(exc)})
        return {"available": False, "reason": "cadastral collections unreachable"}


def search_villages(query: str = "", limit: int = 25) -> list[dict]:
    """Villages matching a typed query, in Devanagari, Latin or by code.

    Matching is two-way on the search keys: a key may contain the query
    ("umr" finds Umred) or the query may contain a key ("umredtaluka" still
    finds it). Names are romanised with schwa deletion at import time, which
    is what makes "umred" match उमरेड rather than only "umared".
    """
    db = _db()
    q = (query or "").strip()
    if not q:
        cursor = db.cadastral_villages.find({}, {"search_keys": 0}).sort("name_en", 1).limit(limit)
        return [_village(v) for v in cursor]

    key = re.sub(r"[^a-z0-9]", "", q.lower())
    for long_form, short in (("aa", "a"), ("ee", "i"), ("oo", "u"), ("ii", "i"), ("uu", "u")):
        key = key.replace(long_form, short)

    clauses: list[dict] = [{"name": {"$regex": re.escape(q)}}]
    if key:
        clauses.append({"search_keys": {"$regex": f"^{re.escape(key)}"}})
        clauses.append({"search_keys": {"$regex": re.escape(key)}})
        # The typed form can be longer than the stored key when someone spells
        # out a schwa we deleted, so match that direction too.
        clauses.append({"search_keys": {"$in": [key[:i] for i in range(3, len(key) + 1)]}})

    cursor = db.cadastral_villages.find({"$or": clauses}, {"search_keys": 0}).limit(limit)
    villages = [_village(v) for v in cursor]
    villages.sort(key=lambda v: (not v["name_en"].lower().startswith(q.lower()), v["name_en"]))
    return villages


def _village(doc: dict) -> dict:
    return {
        "village_code": doc["_id"],
        "name": doc.get("name"),
        "name_en": doc.get("name_en"),
        "taluka_name": doc.get("taluka_name"),
        "taluka_name_en": doc.get("taluka_name_en"),
        "district_name": doc.get("district_name"),
        "plot_count": doc.get("plot_count", 0),
        "survey_count": doc.get("survey_count", 0),
        "area_ha": doc.get("area_ha", 0),
        "centre": doc.get("centroid", {}).get("coordinates"),
        "bbox": doc.get("bbox"),
    }


def get_village(village_code: str) -> dict | None:
    doc = _db().cadastral_villages.find_one({"_id": village_code})
    return _village(doc) if doc else None


def resolve_village(name: str | None, code: str | None = None) -> dict | None:
    """The village a 7/12 extract names, or None if it is not in the record.

    Exact name first, because that is what the extract prints and what the
    import stored. The code on an extract is not usable on its own: the portal
    prints a short local code ("२६००००") while the record keys on the full
    census code ("270900120112260000"), so it is only ever a suffix check, and
    only as a fallback — six digits are not unique across a district, so a
    suffix match is accepted only when it is the only one.
    """
    db = _db()
    if name:
        doc = db.cadastral_villages.find_one({"name": name.strip()})
        if doc:
            return _village(doc)

    if code:
        # The code is printed in Devanagari numerals. Those count as digits to
        # a Unicode-aware \d, so stripping non-digits leaves them intact and
        # they then match nothing — they have to be transliterated first.
        digits = re.sub(r"\D", "", code.translate(str.maketrans(_DEVANAGARI_DIGITS)))
        if digits:
            matches = list(
                db.cadastral_villages.find({"_id": {"$regex": f"{re.escape(digits)}$"}}).limit(2)
            )
            if len(matches) == 1:
                return _village(matches[0])
    return None


def plots_in_village(village_code: str, limit: int = MAX_PLOTS) -> dict:
    """Every plot in one village as a FeatureCollection.

    This is the normal map payload: a village is the unit a farmer thinks in,
    and at ~14 vertices per plot even the largest is a few hundred kilobytes.
    """
    cursor = _db().cadastral_plots.find({"village_code": village_code}).limit(limit + 1)
    return _collection(cursor, limit)


def plots_in_bbox(west: float, south: float, east: float, north: float, limit: int = MAX_PLOTS) -> dict:
    """Plots intersecting a viewport, for the map overlay while panning."""
    box = {
        "type": "Polygon",
        "coordinates": [
            [[west, south], [east, south], [east, north], [west, north], [west, south]]
        ],
    }
    cursor = _db().cadastral_plots.find(
        {"geometry": {"$geoIntersects": {"$geometry": box}}}
    ).limit(limit + 1)
    return _collection(cursor, limit)


def _collection(cursor, limit: int) -> dict:
    plots = list(cursor)
    # One over the limit was fetched so truncation can be reported rather than
    # silently handing back a partial map that looks complete.
    truncated = len(plots) > limit
    if truncated:
        plots = plots[:limit]
    return {
        "type": "FeatureCollection",
        "features": [_feature(p) for p in plots],
        "truncated": truncated,
    }


def lookup_plot(village_code: str, survey_no: str) -> dict | None:
    """The plot a farmer names: village plus survey number."""
    normalised = normalise_survey_no(survey_no)
    if not normalised:
        return None
    doc = _db().cadastral_plots.find_one(
        {"village_code": village_code, "survey_no": normalised, "kind": {"$ne": "context"}}
    )
    return _feature(doc) if doc else None


def plots_by_khata(village_code: str, khata_no: str) -> dict:
    """Every parcel held under one khata number in a village.

    A khata is the holding, not the plot — one khata usually covers several
    survey numbers. This is how a farmer finds the rest of their land once
    they have identified any one parcel of it.
    """
    cursor = _db().cadastral_plots.find(
        {"village_code": village_code, "khata_no": khata_no, "kind": {"$ne": "context"}}
    ).limit(MAX_PLOTS)
    return _collection(cursor, MAX_PLOTS)


def survey_numbers(village_code: str) -> list[str]:
    """Every survey number in a village, for autocomplete and for telling a
    farmer their number does not exist here rather than silently finding
    nothing."""
    numbers = _db().cadastral_plots.distinct(
        "survey_no", {"village_code": village_code, "survey_no": {"$ne": None}}
    )
    # Sort numerically where possible: "9" belongs before "10", and "84/2"
    # after "84/1".
    def sort_key(value: str):
        parts = re.split(r"/", value)
        return tuple(int(p) if p.isdigit() else 10**9 for p in parts), value

    return sorted(numbers, key=sort_key)


def plot_at_point(lon: float, lat: float) -> dict | None:
    """The plot containing a clicked point — the map's select gesture."""
    doc = _db().cadastral_plots.find_one(
        {
            "geometry": {
                "$geoIntersects": {"$geometry": {"type": "Point", "coordinates": [lon, lat]}}
            }
        }
    )
    return _feature(doc) if doc else None


def get_plot(plot_id: str) -> dict | None:
    doc = _db().cadastral_plots.find_one({"_id": plot_id})
    return _feature(doc) if doc else None
