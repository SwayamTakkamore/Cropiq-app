#!/usr/bin/env python3
"""Imports plot-level cadastral geometry into MongoDB.

Source is the GeoPackage produced by the vidarbha-cadastral project, which
vectorises the Maharashtra Bhunaksha portal's rendered village maps and
attributes survey numbers to the polygons. For Umred taluka that is 31,008
plots across 192 villages.

    python3 scripts/import-cadastral.py \
        --gpkg "data collection/vidarbha-cadastral/data/umred_taluka.gpkg"

Needs geopandas, which the vidarbha-cadastral virtualenv already has:

    "data collection/vidarbha-cadastral/.venv/bin/python" scripts/import-cadastral.py …

Idempotent. Plots are keyed by their source plot_id and replaced, so a
re-import updates in place and a run interrupted halfway is fixed by running
it again.

Two things this does to the source data, both deliberate:

* **Drops the ungeoreferenced villages.** The portal returns a bad extent for
  a handful of villages — correct shape, placed about six degrees too far
  west. The source project detects this and flags `georeferenced=false` rather
  than guessing. Importing them would put farms in the Arabian Sea, so they
  are excluded and reported at the end.

* **Simplifies to 1 m.** The source carries ~283 vertices per plot, most of
  which is staircase from the raster it was traced out of. A 1 m
  Douglas-Peucker pass in EPSG:7755 takes that to ~14 vertices for a mean IoU
  of 0.9856 — the same order as the source project's own cross-resolution
  agreement of 0.9929, so this is inside the data's existing noise. It also
  takes the payload from 205 MB to under 10 MB, which is what makes it
  practical to hold in Atlas and to hand a browser a whole village at once.
"""

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from devanagari import display_name, search_keys  # noqa: E402

# EPSG:7755 — India TM, metric. Simplification tolerances and areas are only
# meaningful in a projected CRS; doing either in degrees is a silent bug that
# varies with latitude.
METRIC_CRS = 7755
WGS84 = 4326

BATCH = 500


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "--gpkg",
        default="data collection/vidarbha-cadastral/data/umred_taluka.gpkg",
        help="source GeoPackage",
    )
    parser.add_argument("--layer", default="plots")
    parser.add_argument("--mongo-uri", default=os.getenv("MONGODB_URI", ""))
    parser.add_argument("--db", default=os.getenv("MONGODB_DB", "cropiq"))
    parser.add_argument(
        "--simplify",
        type=float,
        default=1.0,
        help="Douglas-Peucker tolerance in metres; 0 keeps full detail (default: 1.0)",
    )
    parser.add_argument("--taluka", help="restrict to one taluka code")
    parser.add_argument("--limit", type=int, help="import at most N plots (for a smoke test)")
    parser.add_argument(
        "--drop",
        action="store_true",
        help="empty the cadastral collections first, so removed source rows do not linger",
    )
    parser.add_argument("--dry-run", action="store_true", help="report what would be imported, write nothing")
    return parser.parse_args()


def load_env_uri() -> str:
    """Reads MONGODB_URI out of .env so this matches what the stack uses."""
    env = Path(__file__).resolve().parents[1] / ".env"
    if not env.is_file():
        return ""
    for line in env.read_text().splitlines():
        if line.startswith("MONGODB_URI="):
            return line.split("=", 1)[1].strip()
    return ""


def _text(value) -> str | None:
    """Pandas nulls to None.

    Every missing string in a GeoDataFrame is float NaN, which is truthy and
    JSON-serialises to a bare `NaN` that no client can read. Anything that
    reaches Mongo goes through here first.
    """
    if value is None:
        return None
    if isinstance(value, float):
        return None
    text = str(value).strip()
    return text if text and text.lower() not in ("nan", "none", "<na>") else None


def ensure_indexes(db) -> None:
    """The indexes the cadastral queries and the fraud rule depend on."""
    from pymongo import ASCENDING

    plots = db.cadastral_plots
    # The farmer's actual question: "village X, survey number 47". Survey
    # numbers are unique within a village but not across villages, so the
    # village code has to lead.
    plots.create_index(
        [("village_code", ASCENDING), ("survey_no", ASCENDING)],
        name="village_survey",
    )
    # Click-to-select on the map is a point-in-polygon query, and drawing the
    # overlay is a bbox query. Both are this index.
    plots.create_index([("geometry", "2dsphere")], name="geometry_2dsphere")
    plots.create_index([("taluka_code", ASCENDING)], name="taluka")

    villages = db.cadastral_villages
    villages.create_index([("search_keys", ASCENDING)], name="search_keys")
    villages.create_index([("centroid", "2dsphere")], name="centroid_2dsphere")


def main() -> int:
    import geopandas as gpd
    import shapely
    from pymongo import MongoClient, ReplaceOne
    from shapely.geometry import mapping
    from shapely.geometry.polygon import orient

    args = parse_args()
    uri = args.mongo_uri or load_env_uri()
    if not uri and not args.dry_run:
        print("No MONGODB_URI. Pass --mongo-uri or set it in .env.", file=sys.stderr)
        return 1

    gpkg = Path(args.gpkg)
    if not gpkg.is_file():
        print(f"No GeoPackage at {gpkg}", file=sys.stderr)
        return 1

    print(f"→ reading {gpkg} (layer {args.layer})")
    gdf = gpd.read_file(gpkg, layer=args.layer)
    total = len(gdf)

    if args.taluka:
        gdf = gdf[gdf.taluka_code == args.taluka]

    # The source flags villages the portal misplaced. Keeping them would put
    # farms hundreds of kilometres from their village.
    dropped = gdf[~gdf.georeferenced]
    gdf = gdf[gdf.georeferenced].copy()
    if len(dropped):
        villages = dropped.village_name.unique()
        print(
            f"  skipping {len(dropped)} plots in {len(villages)} village(s) the portal "
            f"misgeoreferenced: {', '.join(villages[:6])}"
            + (" …" if len(villages) > 6 else "")
        )

    if args.limit:
        gdf = gdf.head(args.limit)

    print(f"  {len(gdf):,} of {total:,} plots, {gdf.village_code.nunique()} villages")

    # Simplify and measure area in metres, then come back to WGS84 for storage.
    metric = gdf.to_crs(METRIC_CRS)
    geoms = metric.geometry.values
    if args.simplify > 0:
        before = int(shapely.get_num_coordinates(geoms).sum())
        geoms = shapely.simplify(geoms, args.simplify, preserve_topology=True)
        after = int(shapely.get_num_coordinates(geoms).sum())
        print(f"  simplified at {args.simplify} m: {before:,} → {after:,} vertices ({after / before:.1%})")

    # Simplification can push a thin sliver into self-intersection. Repairing
    # is safe here and dropping is not — every polygon is somebody's plot.
    invalid = ~shapely.is_valid(geoms)
    if invalid.any():
        print(f"  repairing {int(invalid.sum())} invalid geometries")
        geoms = shapely.make_valid(geoms)

    area_sqm = shapely.area(geoms)
    wgs = gpd.GeoSeries(geoms, crs=METRIC_CRS).to_crs(WGS84)
    centroids = wgs.representative_point()

    if args.dry_run:
        print(f"  dry run — would write {len(gdf):,} plots and {gdf.village_code.nunique()} villages")
        return 0

    client = MongoClient(uri, serverSelectionTimeoutMS=20_000, retryWrites=True)
    db = client[args.db]

    if args.drop:
        print("  dropping existing cadastral collections")
        db.cadastral_plots.drop()
        db.cadastral_villages.drop()

    ensure_indexes(db)

    village_acc: dict[str, dict] = {}
    ops: list = []
    written = 0
    skipped_geometry = 0

    rows = gdf.reset_index(drop=True)
    for i, row in enumerate(rows.itertuples(index=False)):
        geom = wgs.iloc[i]
        if geom.is_empty:
            skipped_geometry += 1
            continue
        # MongoDB rejects a 2dsphere document whose ring winding is wrong, and
        # a rejected insert would take its whole batch with it.
        if geom.geom_type == "Polygon":
            geom = orient(geom, sign=1.0)
        elif geom.geom_type == "MultiPolygon":
            from shapely.geometry import MultiPolygon

            geom = MultiPolygon([orient(p, sign=1.0) for p in geom.geoms])
        else:
            skipped_geometry += 1
            continue

        centroid = centroids.iloc[i]
        # A missing survey number arrives as float NaN, and NaN is truthy — a
        # plain falsiness check stores it as a float and every "has a survey
        # number" count comes out at 100%. Roads, streams and the village site
        # are real polygons with no number to carry.
        survey_no = _text(row.survey_no)
        village_code = row.village_code

        village_name = _text(row.village_name) or village_code
        taluka_name = _text(row.taluka_name) or ""
        doc = {
            "_id": row.plot_id,
            "survey_no": survey_no,
            "village_code": village_code,
            "village_name": village_name,
            "village_name_en": display_name(village_name),
            "taluka_code": _text(row.taluka_code),
            "taluka_name": taluka_name,
            "taluka_name_en": display_name(taluka_name),
            "district_code": _text(row.district_code),
            "district_name": _text(row.district_name),
            "area_sqm": round(float(area_sqm[i]), 2),
            "area_ha": round(float(area_sqm[i]) / 10_000, 4),
            "geometry": mapping(geom),
            "centroid": {"type": "Point", "coordinates": [round(centroid.x, 7), round(centroid.y, 7)]},
        }
        ops.append(ReplaceOne({"_id": doc["_id"]}, doc, upsert=True))

        acc = village_acc.setdefault(
            village_code,
            {
                "_id": village_code,
                "name": village_name,
                "name_en": display_name(village_name),
                "search_keys": sorted(set(search_keys(village_name)) | {village_code}),
                "taluka_code": doc["taluka_code"],
                "taluka_name": taluka_name,
                "taluka_name_en": display_name(taluka_name),
                "district_code": doc["district_code"],
                "district_name": doc["district_name"],
                "plot_count": 0,
                "survey_count": 0,
                "area_ha": 0.0,
                "_lon": [],
                "_lat": [],
            },
        )
        acc["plot_count"] += 1
        acc["survey_count"] += 1 if survey_no else 0
        acc["area_ha"] += doc["area_ha"]
        acc["_lon"].append(centroid.x)
        acc["_lat"].append(centroid.y)

        if len(ops) >= BATCH:
            db.cadastral_plots.bulk_write(ops, ordered=False)
            written += len(ops)
            ops = []
            print(f"    {written:,} / {len(rows):,} plots", end="\r", flush=True)

    if ops:
        db.cadastral_plots.bulk_write(ops, ordered=False)
        written += len(ops)

    print(f"    {written:,} plots written                    ")
    if skipped_geometry:
        print(f"  {skipped_geometry} plots skipped: geometry was empty or not a polygon")

    village_ops = []
    for village in village_acc.values():
        lons, lats = village.pop("_lon"), village.pop("_lat")
        # The centroid of the plot centroids, not of a bounding box: it lands
        # inside the settled part of the village rather than on an outlier.
        village["centroid"] = {
            "type": "Point",
            "coordinates": [round(sum(lons) / len(lons), 7), round(sum(lats) / len(lats), 7)],
        }
        village["bbox"] = [
            round(min(lons), 7),
            round(min(lats), 7),
            round(max(lons), 7),
            round(max(lats), 7),
        ]
        village["area_ha"] = round(village["area_ha"], 2)
        village_ops.append(ReplaceOne({"_id": village["_id"]}, village, upsert=True))

    if village_ops:
        db.cadastral_villages.bulk_write(village_ops, ordered=False)

    print(f"    {len(village_ops)} villages written")

    plots = db.cadastral_plots.count_documents({})
    with_survey = db.cadastral_plots.count_documents({"survey_no": {"$ne": None}})
    stats = db.command("dbstats")
    print(
        f"\n✓ cadastral_plots: {plots:,} plots, {with_survey:,} with a survey number "
        f"({with_survey / plots:.1%})"
    )
    print(f"  cadastral_villages: {db.cadastral_villages.count_documents({}):,}")
    print(f"  database now {stats['dataSize'] / 1e6:.1f} MB data, {stats['indexSize'] / 1e6:.1f} MB indexes")
    client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
