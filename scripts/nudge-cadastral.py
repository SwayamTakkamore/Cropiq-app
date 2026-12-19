#!/usr/bin/env python3
"""Nudges one village's parcels to line up with satellite imagery.

The land record is georeferenced by the government **once per village** —
`getVVVVExtentGeoref` is called per village code — so each village sheet
carries its own registration error. Measured against OpenStreetMap road
centrelines across Umred, parcel boundaries sit 24–55 m from where the roads
are, and the best-fit correction points in a different direction in each
village. There is no single shift that fixes the taluka, which is why this
tool works on one village at a time.

Use it to make the villages you actually demonstrate line up on screen:

    # look at the map, judge the offset, apply it
    python3 scripts/nudge-cadastral.py --village pachgaon --north -20 --east 12

    # what has been nudged so far
    python3 scripts/nudge-cadastral.py --list

    # put a village back exactly as imported
    python3 scripts/nudge-cadastral.py --village pachgaon --reset

Offsets are **absolute, not cumulative**: passing the same values twice is a
no-op, and the village document records what is currently applied, so this can
be run repeatedly while eyeballing the result without drift.

This is calibration against imagery, not a survey correction. It moves the
parcels to where the pictures say the ground is; it does not make the boundary
authoritative. That still comes from the taluka land-records office.
"""

import argparse
import os
import sys
from pathlib import Path

M_PER_DEG_LAT = 110_540.0


def m_per_deg_lon(lat: float) -> float:
    import math

    return 111_320.0 * math.cos(math.radians(lat))


def load_env_uri() -> str:
    env = Path(__file__).resolve().parents[1] / ".env"
    if not env.is_file():
        return ""
    for line in env.read_text().splitlines():
        if line.startswith("MONGODB_URI="):
            return line.split("=", 1)[1].strip()
    return ""


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--village", help="village code, or part of its name (English or Devanagari)")
    p.add_argument("--north", type=float, default=None, help="metres to move north (negative = south)")
    p.add_argument("--east", type=float, default=None, help="metres to move east (negative = west)")
    p.add_argument("--reset", action="store_true", help="return the village to its imported position")
    p.add_argument("--list", action="store_true", help="show every village with a nudge applied")
    p.add_argument("--mongo-uri", default=os.getenv("MONGODB_URI", ""))
    p.add_argument("--db", default=os.getenv("MONGODB_DB", "cropiq"))
    return p.parse_args()


def find_village(db, needle: str):
    doc = db.cadastral_villages.find_one({"_id": needle})
    if doc:
        return doc
    matches = list(
        db.cadastral_villages.find(
            {"$or": [
                {"name_en": {"$regex": needle, "$options": "i"}},
                {"name": {"$regex": needle}},
            ]}
        ).limit(10)
    )
    if not matches:
        return None
    if len(matches) > 1:
        print(f"'{needle}' matches {len(matches)} villages:", file=sys.stderr)
        for m in matches:
            print(f"  {m['_id']}  {m['name_en']}  {m['name']}", file=sys.stderr)
        print("Pass the code to pick one.", file=sys.stderr)
        raise SystemExit(2)
    return matches[0]


def shift_coords(coords, dlon: float, dlat: float):
    """Recursively shifts a GeoJSON coordinate structure."""
    if coords and isinstance(coords[0], (int, float)):
        return [round(coords[0] + dlon, 7), round(coords[1] + dlat, 7)]
    return [shift_coords(c, dlon, dlat) for c in coords]


def main() -> int:
    from pymongo import MongoClient, UpdateOne

    args = parse_args()
    uri = args.mongo_uri or load_env_uri()
    if not uri:
        print("No MONGODB_URI. Pass --mongo-uri or set it in .env.", file=sys.stderr)
        return 1
    db = MongoClient(uri, serverSelectionTimeoutMS=20_000)[args.db]

    if args.list:
        rows = list(db.cadastral_villages.find({"nudge_m": {"$exists": True}}))
        if not rows:
            print("No village has been nudged. Everything sits where it was imported.")
            return 0
        print(f"{'village':22} {'code':20} {'north':>8} {'east':>8}")
        for v in rows:
            n = v["nudge_m"]
            print(f"{v['name_en']:22} {v['_id']:20} {n['north']:+8.1f} {n['east']:+8.1f}")
        return 0

    if not args.village:
        print("Pass --village (or --list).", file=sys.stderr)
        return 2
    if not args.reset and args.north is None and args.east is None:
        print("Pass --north and/or --east, or --reset.", file=sys.stderr)
        return 2

    village = find_village(db, args.village)
    if not village:
        print(f"No village matching '{args.village}'.", file=sys.stderr)
        return 1

    code = village["_id"]
    current = village.get("nudge_m") or {"north": 0.0, "east": 0.0}
    if args.reset:
        target = {"north": 0.0, "east": 0.0}
    else:
        target = {
            "north": current["north"] if args.north is None else args.north,
            "east": current["east"] if args.east is None else args.east,
        }

    delta_north = target["north"] - current["north"]
    delta_east = target["east"] - current["east"]
    if abs(delta_north) < 1e-9 and abs(delta_east) < 1e-9:
        print(f"{village['name_en']} is already at {target['north']:+.1f} N, {target['east']:+.1f} E — nothing to do.")
        return 0

    lat0 = village["centroid"]["coordinates"][1]
    dlat = delta_north / M_PER_DEG_LAT
    dlon = delta_east / m_per_deg_lon(lat0)

    print(f"→ {village['name_en']} ({village['name']}), {code}")
    print(f"  currently {current['north']:+.1f} N, {current['east']:+.1f} E")
    print(f"  target    {target['north']:+.1f} N, {target['east']:+.1f} E")
    print(f"  moving    {delta_north:+.1f} m N, {delta_east:+.1f} m E")

    ops = []
    for plot in db.cadastral_plots.find({"village_code": code}, {"geometry": 1, "centroid": 1}):
        ops.append(UpdateOne({"_id": plot["_id"]}, {"$set": {
            "geometry": {
                "type": plot["geometry"]["type"],
                "coordinates": shift_coords(plot["geometry"]["coordinates"], dlon, dlat),
            },
            "centroid": {
                "type": "Point",
                "coordinates": shift_coords(plot["centroid"]["coordinates"], dlon, dlat),
            },
        }}))
    if ops:
        db.cadastral_plots.bulk_write(ops, ordered=False)
    print(f"  {len(ops)} parcels moved")

    # Fields already registered from this village have a *copy* of the boundary.
    # Leaving them behind would put a farm and its own parcel in two different
    # places, which is worse than the offset being corrected.
    field_ops = []
    for field in db.fields.find({"cadastral.village_code": code}, {"geometry": 1, "bbox": 1}):
        geom = field["geometry"]
        moved = shift_coords(geom["coordinates"], dlon, dlat)
        bbox = field.get("bbox")
        new_bbox = (
            [round(bbox[0] + dlon, 7), round(bbox[1] + dlat, 7),
             round(bbox[2] + dlon, 7), round(bbox[3] + dlat, 7)]
            if bbox else None
        )
        update: dict = {"geometry": {"type": geom["type"], "coordinates": moved}}
        if new_bbox:
            update["bbox"] = new_bbox
        field_ops.append(UpdateOne({"_id": field["_id"]}, {"$set": update}))
    if field_ops:
        db.fields.bulk_write(field_ops, ordered=False)
        print(f"  {len(field_ops)} registered field(s) moved with it")

    centre = shift_coords(village["centroid"]["coordinates"], dlon, dlat)
    bbox = village.get("bbox")
    village_update = {
        "centroid": {"type": "Point", "coordinates": centre},
        "nudge_m": target,
    }
    if bbox:
        village_update["bbox"] = [
            round(bbox[0] + dlon, 7), round(bbox[1] + dlat, 7),
            round(bbox[2] + dlon, 7), round(bbox[3] + dlat, 7),
        ]
    if target["north"] == 0.0 and target["east"] == 0.0:
        db.cadastral_villages.update_one(
            {"_id": code},
            {"$set": {k: v for k, v in village_update.items() if k != "nudge_m"},
             "$unset": {"nudge_m": ""}},
        )
        print("  reset — this village is back where it was imported")
    else:
        db.cadastral_villages.update_one({"_id": code}, {"$set": village_update})

    print("\nReload the map to see it. Re-running with different numbers is safe —")
    print("offsets are absolute, so they do not accumulate.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
