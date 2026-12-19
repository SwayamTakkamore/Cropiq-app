#!/usr/bin/env python3
"""Imports the per-farm land records into MongoDB.

Source is `data/farms/` from the vidarbha-cadastral project: one JSON file per
survey number, carrying the portal's **own vector geometry** plus the record
detail that the earlier raster import could not reach — official area, pot
kharaba, khata numbers and owner names.

    python3 scripts/import-farms.py

This replaces the raster-traced parcels. Two measured facts drove how:

* The two sources put the same parcel in the same place — median centroid gap
  **0.2 m** across four sample areas. So this is not a fix for the offset
  against satellite imagery; that offset is the portal's own georeferencing,
  and `scripts/nudge-cadastral.py` is still how you deal with it.

* What it does bring is the record itself. `area_reported` was null in the
  raster export because it only exists behind the endpoint that also returns
  owner details.

The unnumbered polygons from the raster import — roads, streams, gairan, the
village site — are **kept**, re-keyed under a `ctx:` prefix. The farm export
omits them (`included_unnumbered: false`), and without them the map shows
parcels floating with no roads between them.

Personal data: owner names and khata numbers are imported. They are served
only through the signed-in cadastral endpoints. See docs/cadastral.md.
"""

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from devanagari import display_name, search_keys  # noqa: E402

FARMS_DEFAULT = "data collection/vidarbha-cadastral/data/farms"
BATCH = 500


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--farms", default=FARMS_DEFAULT, help="directory of per-farm JSON files")
    p.add_argument("--mongo-uri", default=os.getenv("MONGODB_URI", ""))
    p.add_argument("--db", default=os.getenv("MONGODB_DB", "cropiq"))
    p.add_argument("--limit", type=int, help="import at most N farms (smoke test)")
    p.add_argument(
        "--no-context",
        action="store_true",
        help="drop the traced road/stream polygons instead of keeping them",
    )
    p.add_argument("--dry-run", action="store_true")
    return p.parse_args()


def load_env_uri() -> str:
    env = Path(__file__).resolve().parents[1] / ".env"
    if not env.is_file():
        return ""
    for line in env.read_text().splitlines():
        if line.startswith("MONGODB_URI="):
            return line.split("=", 1)[1].strip()
    return ""


def ring_is_ccw(ring) -> bool:
    """Shoelace sign. Mongo rejects a 2dsphere polygon wound the wrong way."""
    total = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        total += (x2 - x1) * (y2 + y1)
    return total < 0


def orient_polygon(rings):
    """Exterior counter-clockwise, interiors clockwise, every ring closed."""
    out = []
    for i, ring in enumerate(rings):
        r = [list(pt) for pt in ring]
        if r[0] != r[-1]:
            r.append(list(r[0]))
        want_ccw = i == 0
        if ring_is_ccw(r) != want_ccw:
            r.reverse()
        out.append(r)
    return out


def normalise_geometry(geom: dict) -> dict | None:
    """MultiPolygon -> Polygon where there is only one part.

    29,133 of 29,138 parcels are single-part, and a Polygon is what the rest
    of the pipeline and the map already understand. The 5 that are genuinely
    multi-part stay MultiPolygon.
    """
    if geom["type"] == "Polygon":
        return {"type": "Polygon", "coordinates": orient_polygon(geom["coordinates"])}
    if geom["type"] != "MultiPolygon":
        return None
    parts = geom["coordinates"]
    if not parts:
        return None
    if len(parts) == 1:
        return {"type": "Polygon", "coordinates": orient_polygon(parts[0])}
    return {"type": "MultiPolygon", "coordinates": [orient_polygon(p) for p in parts]}


def centroid_of(geom: dict) -> list:
    """Area-weighted centroid of the exterior ring(s), for map centring."""
    parts = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    best, best_area = None, -1.0
    for rings in parts:
        ring = rings[0]
        a = cx = cy = 0.0
        for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
            cross = x1 * y2 - x2 * y1
            a += cross
            cx += (x1 + x2) * cross
            cy += (y1 + y2) * cross
        a *= 0.5
        if abs(a) < 1e-14:
            continue
        pt = [round(cx / (6 * a), 7), round(cy / (6 * a), 7)]
        if abs(a) > best_area:
            best, best_area = pt, abs(a)
    if best is None:
        ring = parts[0][0]
        best = [round(sum(p[0] for p in ring) / len(ring), 7),
                round(sum(p[1] for p in ring) / len(ring), 7)]
    return best


def ensure_indexes(db) -> None:
    from pymongo import ASCENDING

    plots = db.cadastral_plots
    plots.create_index([("village_code", ASCENDING), ("survey_no", ASCENDING)],
                       name="village_survey")
    plots.create_index([("geometry", "2dsphere")], name="geometry_2dsphere")
    plots.create_index([("taluka_code", ASCENDING)], name="taluka")
    plots.create_index([("kind", ASCENDING)], name="kind")
    # Record lookups: "which parcels sit under khata 817".
    plots.create_index([("khata_no", ASCENDING)], name="khata")
    plots.create_index([("plot_uid", ASCENDING)], sparse=True, name="plot_uid")

    villages = db.cadastral_villages
    villages.create_index([("search_keys", ASCENDING)], name="search_keys")
    villages.create_index([("centroid", "2dsphere")], name="centroid_2dsphere")


def as_float(value):
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return f


def main() -> int:
    from pymongo import MongoClient, ReplaceOne

    args = parse_args()
    uri = args.mongo_uri or load_env_uri()
    if not uri and not args.dry_run:
        print("No MONGODB_URI. Pass --mongo-uri or set it in .env.", file=sys.stderr)
        return 1

    farms_dir = Path(args.farms)
    index_path = farms_dir / "_index.json"
    if not index_path.is_file():
        print(f"No _index.json in {farms_dir}", file=sys.stderr)
        return 1

    index = json.loads(index_path.read_text())
    entries = index["farms"]
    if args.limit:
        entries = entries[: args.limit]
    print(f"→ {farms_dir}")
    print(f"  index reports {index['summary']['farms']:,} farms across "
          f"{index['summary']['villages']} villages "
          f"({index['summary']['exact_geometry']:,} exact vector, "
          f"{index['summary']['with_owner']:,} with owner detail)")

    if args.dry_run:
        print(f"  dry run — would import {len(entries):,} farms")
        return 0

    client = MongoClient(uri, serverSelectionTimeoutMS=20_000, retryWrites=True)
    db = client[args.db]

    # Preserve the traced roads/streams before dropping. They are the only
    # thing the farm export does not cover, and re-deriving them needs the
    # 519 MB GeoPackage.
    context: list[dict] = []
    if not args.no_context:
        for doc in db.cadastral_plots.find({"survey_no": None}):
            old_id = doc.pop("_id")
            # `ctx:` prefix because a traced id is village_regionindex while a
            # farm id is village_surveynumber — the same string means two
            # different parcels, so they must not share a key space.
            doc["_id"] = f"ctx:{old_id}"
            doc["kind"] = "context"
            doc.pop("nudge_m", None)
            context.append(doc)
        print(f"  keeping {len(context):,} traced road/stream/gairan polygons for map context")

    print("  replacing cadastral_plots")
    db.cadastral_plots.drop()
    db.cadastral_villages.drop()
    ensure_indexes(db)

    village_acc: dict[str, dict] = {}
    ops: list = []
    written = 0
    skipped = 0
    mismatched: list[tuple[str, str, str]] = []

    for i, entry in enumerate(entries, 1):
        payload = json.loads((farms_dir / entry["file"]).read_text())
        p = payload["properties"]
        geom = normalise_geometry(payload["geometry"])
        if geom is None:
            skipped += 1
            continue

        village_code = p["village_code"]
        survey_no = (p.get("survey_no") or entry.get("survey_no") or "").strip()
        if not survey_no:
            skipped += 1
            continue
        # Derive the key rather than trusting properties.plot_id. Seven files
        # in village 270900120111130000 carry another survey number's plot_id
        # — all of them ones where the plot-info lookup failed and left a
        # stale value behind. Keying on it silently loses those parcels to a
        # duplicate-id overwrite. village + survey number is collision-free by
        # the export's own check.
        plot_id = f"{village_code}_{survey_no}"
        if p.get("plot_id") and p["plot_id"] != plot_id:
            mismatched.append((entry["file"], p["plot_id"], plot_id))

        village_name = (p.get("village_name") or village_code).strip()
        taluka_name = (p.get("taluka_name") or "").strip()
        area_sqm = as_float(p.get("area_sqm")) or 0.0
        # The record's own planimetric area is the size to trust. area_reported
        # is the *cultivable* figure and is 0 for plots booked entirely as
        # kharaba, so it is not a plot size.
        area_portal = as_float(p.get("area_sqm_portal"))
        centroid = centroid_of(geom)

        doc = {
            "_id": plot_id,
            "kind": "parcel",
            "survey_no": survey_no,
            "plot_uid": p.get("plot_uid"),
            "village_code": village_code,
            "village_name": village_name,
            "village_name_en": display_name(village_name),
            "taluka_code": p.get("taluka_code"),
            "taluka_name": taluka_name,
            "taluka_name_en": display_name(taluka_name),
            "district_code": p.get("district_code"),
            "district_name": p.get("district_name"),
            "area_sqm": round(area_sqm, 2),
            "area_ha": round(area_sqm / 10_000, 4),
            "area_sqm_portal": round(area_portal, 2) if area_portal is not None else None,
            # Hectares, straight from the record. May be 0; may be smaller than
            # the geometry, which is normal — record areas predate GPS.
            "area_reported_ha": as_float(p.get("area_reported")),
            # Uncultivable area, hectares. Can exceed area_reported_ha: it is
            # reported per khata, not per plot, so it is shown but never
            # subtracted from an insured area.
            "pot_kharaba_ha": as_float(p.get("pot_kharaba")),
            "owner_names": p.get("owner_names") or [],
            "n_owners": p.get("n_owners") or 0,
            "khata_no": p.get("khata_no") or [],
            "n_holders": p.get("n_holders") or 0,
            "owner_plots": p.get("owner_plots") or [],
            "geometry_source": p.get("geometry_source"),
            "georeferenced": bool(p.get("georeferenced")),
            "geometry": geom,
            "centroid": {"type": "Point", "coordinates": centroid},
        }
        ops.append(ReplaceOne({"_id": doc["_id"]}, doc, upsert=True))

        acc = village_acc.setdefault(village_code, {
            "_id": village_code,
            "name": village_name,
            "name_en": display_name(village_name),
            "search_keys": sorted(set(search_keys(village_name)) | {village_code}),
            "taluka_code": p.get("taluka_code"),
            "taluka_name": taluka_name,
            "taluka_name_en": display_name(taluka_name),
            "district_code": p.get("district_code"),
            "district_name": p.get("district_name"),
            "plot_count": 0, "survey_count": 0, "area_ha": 0.0,
            "owner_count": 0,
            "_lon": [], "_lat": [],
        })
        acc["plot_count"] += 1
        acc["survey_count"] += 1 if doc["survey_no"] else 0
        acc["owner_count"] += doc["n_owners"]
        acc["area_ha"] += doc["area_ha"]
        acc["_lon"].append(centroid[0])
        acc["_lat"].append(centroid[1])

        if len(ops) >= BATCH:
            db.cadastral_plots.bulk_write(ops, ordered=False)
            written += len(ops)
            ops = []
            print(f"    {written:,} / {len(entries):,} farms", end="\r", flush=True)

    if ops:
        db.cadastral_plots.bulk_write(ops, ordered=False)
        written += len(ops)
    print(f"    {written:,} farms written                    ")
    if skipped:
        print(f"  {skipped} skipped: unusable geometry or no survey number")
    if mismatched:
        print(f"  {len(mismatched)} file(s) carried another parcel's plot_id; keyed on "
              f"village+survey instead:")
        for fn, claimed, used in mismatched[:8]:
            print(f"    {fn}: said {claimed}, stored as {used}")

    if context:
        for start in range(0, len(context), BATCH):
            chunk = context[start:start + BATCH]
            db.cadastral_plots.bulk_write(
                [ReplaceOne({"_id": d["_id"]}, d, upsert=True) for d in chunk], ordered=False)
        print(f"    {len(context):,} context polygons restored")

    village_ops = []
    for village in village_acc.values():
        lons, lats = village.pop("_lon"), village.pop("_lat")
        village["centroid"] = {"type": "Point", "coordinates": [
            round(sum(lons) / len(lons), 7), round(sum(lats) / len(lats), 7)]}
        village["bbox"] = [round(min(lons), 7), round(min(lats), 7),
                           round(max(lons), 7), round(max(lats), 7)]
        village["area_ha"] = round(village["area_ha"], 2)
        village_ops.append(ReplaceOne({"_id": village["_id"]}, village, upsert=True))
    if village_ops:
        db.cadastral_villages.bulk_write(village_ops, ordered=False)
    print(f"    {len(village_ops)} villages written")

    plots = db.cadastral_plots.count_documents({"kind": "parcel"})
    owned = db.cadastral_plots.count_documents({"n_owners": {"$gt": 0}})
    exact = db.cadastral_plots.count_documents({"geometry_source": "portal_vector"})
    stats = db.command("dbstats")
    print(f"\n✓ {plots:,} parcels · {exact:,} exact vector · {owned:,} with owner detail")
    print(f"  {db.cadastral_plots.count_documents({'kind': 'context'}):,} context polygons")
    print(f"  {db.cadastral_villages.count_documents({}):,} villages")
    print(f"  database now {stats['dataSize'] / 1e6:.1f} MB data, "
          f"{stats['indexSize'] / 1e6:.1f} MB indexes")
    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
