#!/usr/bin/env python3
"""Builds a real per-parcel NDVI/EVI/NDMI time series from Copernicus imagery.

This is the training set for the forecaster. It has to be real: a model fitted
to the synthetic generator would only ever learn to reproduce the generator.

    python3 scripts/build-index-timeseries.py --villages 6 --out data/ml/timeseries.csv

Method, and why it is shaped this way:

* **One window per village per date, not one per parcel.** A village of 150
  parcels would otherwise cost 150 range requests per band; reading the
  village bbox once and rasterising the parcels into it costs 5. Over a season
  that is the difference between an hour and a week.

* **Only the bands the indices need** — red, nir, blue, swir, plus the scene
  classification. Green is only used for the false-colour render, so pulling
  it here would be 20% more network for nothing.

* **Scene classification decides every pixel.** Cloud, shadow, cirrus,
  saturation and no-data are dropped before any index is computed, and a
  parcel-date is emitted only if enough clear pixels survive. A cloudy
  observation that slips through is worse than a missing one: the model would
  learn cloud, which looks exactly like crop collapse.

* **Resumable.** Rows are appended per date and completed dates are skipped on
  a re-run, because this takes tens of minutes over a network we do not own.
"""

import argparse
import csv
import json
import os
import sys
import time
import urllib.request
from collections import defaultdict
from datetime import date
from pathlib import Path

import numpy as np

STAC = "https://earth-search.aws.element84.com/v1/search"
# Reflectance bands the three indices actually need.
BAND_ASSETS = {"red": "red", "nir": "nir", "blue": "blue", "swir": "swir16"}
SCL_DROP = (0, 1, 3, 8, 9, 10, 11)
SCL_HALF = (7,)

# Reflectance below this is a failed atmospheric correction, not noise, and the
# pixel is masked. It must NOT be clipped to zero: over dense canopy the red
# band legitimately lands a hair under zero, and clipping it there makes
# NDVI = (nir - 0)/(nir + 0) = exactly 1.0. That artefact once accounted for
# 20% of this very dataset.
MIN_VALID_REFLECTANCE = -0.2
MAX_VALID_REFLECTANCE = 1.6

FIELDS = [
    "plot_id", "village_code", "date", "scene_id",
    "ndvi", "evi", "ndmi", "red", "nir", "blue", "swir",
    "n_px", "clear_frac", "area_ha",
]


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--villages", type=int, default=6, help="how many villages to sample")
    p.add_argument("--parcels", type=int, default=120, help="parcels per village")
    p.add_argument("--start", default="2025-06-01")
    p.add_argument("--end", default="2026-06-30")
    p.add_argument("--max-cloud", type=float, default=60.0, help="scene-level cloud cut")
    p.add_argument("--min-clear", type=float, default=0.6,
                   help="minimum fraction of a parcel's pixels that must be clear")
    p.add_argument("--min-px", type=int, default=8, help="minimum clear pixels per parcel")
    p.add_argument("--out", default="data/ml/timeseries.csv")
    p.add_argument("--mongo-uri", default=os.getenv("MONGODB_URI", ""))
    p.add_argument("--db", default=os.getenv("MONGODB_DB", "cropiq"))
    return p.parse_args()


def load_env_uri() -> str:
    env = Path(__file__).resolve().parents[1] / ".env"
    if env.is_file():
        for line in env.read_text().splitlines():
            if line.startswith("MONGODB_URI="):
                return line.split("=", 1)[1].strip()
    return ""


def search_scenes(bbox, start, end, max_cloud):
    """Every scene over the area of interest, oldest first, one per date.

    Paginated properly. The catalogue returns the *newest* 100 first, so a
    single page silently truncates a year-long request to its last three
    months — which looks like a working search right up until the model has no
    growing season to learn from.
    """
    body = {
        "collections": ["sentinel-2-l2a"],
        "bbox": bbox,
        "datetime": f"{start}T00:00:00Z/{end}T23:59:59Z",
        "query": {"eo:cloud_cover": {"lt": max_cloud}},
        "limit": 100,
    }
    found: dict = {}
    pages = 0
    while body and pages < 60:  # a guard, not a limit anyone should reach
        req = urllib.request.Request(
            STAC, data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=90) as r:
            payload = json.load(r)
        pages += 1
        for feat in payload.get("features", []):
            day = feat["properties"]["datetime"][:10]
            cloud = feat["properties"].get("eo:cloud_cover", 100)
            # One scene per date: the least cloudy tile covering the area.
            if day not in found or cloud < found[day]["properties"].get("eo:cloud_cover", 100):
                found[day] = feat
        # The next link carries a complete replacement body, cursor included.
        nxt = next((l for l in payload.get("links", []) if l.get("rel") == "next"), None)
        body = nxt.get("body") if nxt and nxt.get("body") else None
    return [found[d] for d in sorted(found)]


def asset_scaling(asset, properties):
    """Scale and offset, honouring who already applied what.

    AWS Earth Search pre-applies the radiometric offset when building its COGs
    and says so via `earthsearch:boa_offset_applied` — while still advertising
    `raster:bands.offset: -0.1`, which describes the original ESA product, not
    the file being served. Verified against the raw product over one Umred
    window: 2369 DN in the ESA scene against 1369 in the COG, exactly 1000
    apart. Subtracting it again drives red reflectance to ~0.9% where cropland
    is 2-8%, and NDVI pins at 1.0.
    """
    meta = (asset.get("raster:bands") or asset.get("bands") or [{}])[0]
    scale = meta.get("scale") or 0.0001
    quant = 1.0 / scale
    if properties.get("earthsearch:boa_offset_applied") is True:
        return quant, 0.0
    offset = meta.get("offset")
    return quant, (offset if offset is not None else -0.1) * quant


def read_window(href, bbox, out_shape=None):
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.warp import transform_bounds
    from rasterio.windows import from_bounds, transform as win_transform

    with rasterio.Env(AWS_NO_SIGN_REQUEST="YES", GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"):
        with rasterio.open(href) as src:
            bounds = transform_bounds("EPSG:4326", src.crs, *bbox, densify_pts=5)
            window = from_bounds(*bounds, transform=src.transform)
            kwargs = {"window": window, "boundless": True, "fill_value": 0}
            if out_shape:
                kwargs["out_shape"] = out_shape
                kwargs["resampling"] = Resampling.nearest
            data = src.read(1, **kwargs).astype("float64")
            # Only the first (10 m) read defines the grid; later reads are
            # resampled onto it and their own transforms are irrelevant, so
            # this is the native window transform in every case.
            return data, win_transform(window, src.transform), src.crs


def main() -> int:
    import rasterio
    from rasterio.features import rasterize
    from rasterio.warp import transform_geom
    from pymongo import MongoClient

    args = parse_args()
    uri = args.mongo_uri or load_env_uri()
    if not uri:
        print("No MONGODB_URI.", file=sys.stderr)
        return 1
    db = MongoClient(uri, serverSelectionTimeoutMS=20_000)[args.db]

    # Villages with the most parcels give the most series per window read.
    villages = list(db.cadastral_villages.find({}, {"name_en": 1, "bbox": 1, "plot_count": 1})
                    .sort("plot_count", -1).limit(args.villages * 3))
    clusters = []
    for v in villages:
        parcels = list(db.cadastral_plots.find(
            {"village_code": v["_id"], "kind": "parcel", "area_ha": {"$gte": 0.5}},
            {"geometry": 1, "area_ha": 1}).limit(args.parcels))
        if len(parcels) < 20:
            continue
        xs = [c for p in parcels for c in (p["geometry"]["coordinates"][0] if p["geometry"]["type"] == "Polygon" else p["geometry"]["coordinates"][0][0])]
        lons = [c[0] for c in xs]
        lats = [c[1] for c in xs]
        clusters.append({
            "code": v["_id"], "name": v["name_en"], "parcels": parcels,
            "bbox": [min(lons), min(lats), max(lons), max(lats)],
        })
        if len(clusters) >= args.villages:
            break

    if not clusters:
        print("No villages with enough parcels.", file=sys.stderr)
        return 1

    all_lons = [b for c in clusters for b in (c["bbox"][0], c["bbox"][2])]
    all_lats = [b for c in clusters for b in (c["bbox"][1], c["bbox"][3])]
    aoi = [min(all_lons), min(all_lats), max(all_lons), max(all_lats)]

    print(f"→ {len(clusters)} villages, {sum(len(c['parcels']) for c in clusters)} parcels")
    for c in clusters:
        print(f"    {c['name']:18} {len(c['parcels']):4} parcels")
    print(f"  searching scenes {args.start} .. {args.end} (cloud < {args.max_cloud:.0f}%)")

    scenes = search_scenes(aoi, args.start, args.end, args.max_cloud)
    print(f"  {len(scenes)} dates available")

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    done_dates = set()
    if out.exists():
        with open(out) as fh:
            for row in csv.DictReader(fh):
                done_dates.add(row["date"])
        print(f"  resuming — {len(done_dates)} dates already written")

    fh = open(out, "a", newline="")
    writer = csv.DictWriter(fh, fieldnames=FIELDS)
    if not done_dates:
        writer.writeheader()

    written = 0
    started = time.time()
    for i, scene in enumerate(scenes, 1):
        day = scene["properties"]["datetime"][:10]
        if day in done_dates:
            continue
        assets = scene["assets"]
        rows_this_date = 0
        for cluster in clusters:
            try:
                bands, ref_shape, ref_tf, ref_crs = {}, None, None, None
                for name, key in BAND_ASSETS.items():
                    quant, off = asset_scaling(assets[key], scene.get("properties", {}))
                    data, tf, crs = read_window(
                        assets[key]["href"], cluster["bbox"],
                        out_shape=ref_shape if ref_shape else None)
                    if ref_shape is None:
                        ref_shape, ref_tf, ref_crs = data.shape, tf, crs
                    bands[name] = np.clip((data + off) / quant,
                                          MIN_VALID_REFLECTANCE, MAX_VALID_REFLECTANCE)

                scl, _, _ = read_window(assets["scl"]["href"], cluster["bbox"],
                                        out_shape=ref_shape)
            except Exception as exc:
                print(f"    {day} {cluster['name']}: read failed ({type(exc).__name__})")
                continue

            weights = np.ones(ref_shape)
            for cls in SCL_DROP:
                weights[scl == cls] = 0.0
            for cls in SCL_HALF:
                weights[scl == cls] = 0.5
            # Drop pixels whose correction failed outright, so they neither
            # contribute a reflectance nor an index.
            for arr in bands.values():
                weights[(arr <= MIN_VALID_REFLECTANCE) | (arr >= MAX_VALID_REFLECTANCE)] = 0.0

            # Rasterise every parcel once into the shared window.
            shapes = []
            for idx, p in enumerate(cluster["parcels"], start=1):
                geom = transform_geom("EPSG:4326", ref_crs, p["geometry"])
                shapes.append((geom, idx))
            labels = rasterize(shapes, out_shape=ref_shape, transform=ref_tf,
                               fill=0, dtype="int32")

            red, nir, blue, swir = bands["red"], bands["nir"], bands["blue"], bands["swir"]
            denom = np.where((nir + red) == 0, 1e-10, nir + red)
            ndvi = (nir - red) / denom
            ed = nir + 6.0 * red - 7.5 * blue + 1.0
            evi = 2.5 * (nir - red) / np.where(ed == 0, 1e-10, ed)
            md = np.where((nir + swir) == 0, 1e-10, nir + swir)
            ndmi = (nir - swir) / md

            for idx, p in enumerate(cluster["parcels"], start=1):
                sel = labels == idx
                total = int(sel.sum())
                if total == 0:
                    continue
                clear = sel & (weights > 0)
                n_px = int(clear.sum())
                frac = n_px / total
                if n_px < args.min_px or frac < args.min_clear:
                    continue
                writer.writerow({
                    "plot_id": p["_id"], "village_code": cluster["code"], "date": day,
                    "scene_id": scene["id"],
                    # Indices clipped to [-1, 1] here, which is the honest
                    # place for it: a ratio has real bounds, an input does not.
                    "ndvi": round(float(np.clip(ndvi[clear], -1, 1).mean()), 5),
                    "evi": round(float(np.clip(evi[clear], -1, 1).mean()), 5),
                    "ndmi": round(float(np.clip(ndmi[clear], -1, 1).mean()), 5),
                    "red": round(float(red[clear].mean()), 5),
                    "nir": round(float(nir[clear].mean()), 5),
                    "blue": round(float(blue[clear].mean()), 5),
                    "swir": round(float(swir[clear].mean()), 5),
                    "n_px": n_px, "clear_frac": round(frac, 3),
                    "area_ha": p.get("area_ha"),
                })
                rows_this_date += 1
        fh.flush()
        written += rows_this_date
        rate = (time.time() - started) / max(1, i)
        print(f"  [{i:3}/{len(scenes)}] {day}  +{rows_this_date:4} rows "
              f"(total {written:,})  ~{rate:.0f}s/date", flush=True)

    fh.close()
    print(f"\n✓ {written:,} rows appended to {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
