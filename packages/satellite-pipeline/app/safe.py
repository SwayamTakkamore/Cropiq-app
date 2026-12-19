"""Local Copernicus SAFE products — real imagery with no network.

The STAC path in `stac.py` reads the same Sentinel-2 data from AWS, and is the
right default. This module exists because the demo is judged in a room whose
network we do not control, and `docs/database.md` already records a measured
25% DNS failure rate on that kind of connection. A SAFE product sitting on
disk is real Copernicus imagery that cannot fail to download.

Products are discovered under SAFE_DIR. Each is indexed once — footprint,
sensing date, band paths, and its own radiometric offset — and a field is
served from a product only when the footprint actually contains it.

Bands come at mixed resolution: B02/B03/B04/B08 at 10 m, B11 and the scene
classification at 20 m. Everything is resampled onto the 10 m grid so an index
is never computed across two different pixel sizes.
"""

import glob
import os
import re
import xml.etree.ElementTree as ET
from datetime import datetime
from functools import lru_cache
from pathlib import Path

import numpy as np

from app.config import CONFIG
from app.logging_setup import log
from app.reflectance import DEFAULT_BOA_OFFSET, DEFAULT_QUANTIFICATION, to_reflectance

# Same SCL policy as the STAC path, so the two sources cannot disagree about
# what counts as a usable pixel.
#
# 0 is NO_DATA and must be dropped: outside the granule, or in a gap, the band
# reads as 0, which is a perfectly plausible-looking reflectance. Keeping those
# pixels averages hard zeros into the field mean and silently drags every index
# toward whatever 0/0 gives.
SCL_DROP = (0, 1, 3, 8, 9, 10, 11)
# Thin cirrus (10) is a judgement call. It is haze rather than opaque cloud and
# some pipelines keep it at reduced weight; it is dropped here because a claim
# is a payout decision and cirrus depresses NDVI in exactly the direction that
# would manufacture one.
SCL_HALF = (7,)

BANDS_10M = {"blue": "B02", "green": "B03", "red": "B04", "nir": "B08"}
BANDS_20M = {"swir": "B11"}


def safe_dir() -> str:
    return os.getenv("SAFE_DIR", "").strip()


def _text(root, tag: str) -> str | None:
    for el in root.iter():
        if el.tag.split("}")[-1] == tag and el.text:
            return el.text.strip()
    return None


def _index_product(path: str) -> dict | None:
    """Reads one product's metadata: footprint, date, scaling, band paths."""
    meta = os.path.join(path, "MTD_MSIL2A.xml")
    if not os.path.isfile(meta):
        return None
    try:
        root = ET.parse(meta).getroot()
    except ET.ParseError as exc:
        log.warning("unreadable SAFE metadata", extra={"path": path, "reason": str(exc)})
        return None

    footprint = None
    for el in root.iter():
        if el.tag.split("}")[-1] == "EXT_POS_LIST" and el.text:
            values = [float(v) for v in el.text.split()]
            lats, lons = values[0::2], values[1::2]
            footprint = [min(lons), min(lats), max(lons), max(lats)]
            break
    if not footprint:
        return None

    start = _text(root, "PRODUCT_START_TIME") or ""
    try:
        date = datetime.strptime(start[:10], "%Y-%m-%d").date().isoformat()
    except ValueError:
        return None

    quant = float(_text(root, "BOA_QUANTIFICATION_VALUE") or DEFAULT_QUANTIFICATION)
    # The offset element is per-band but identical across bands in practice;
    # absent means a pre-baseline-04.00 product, where it is genuinely zero.
    offset_text = _text(root, "BOA_ADD_OFFSET")
    offset = float(offset_text) if offset_text is not None else 0.0

    images = glob.glob(os.path.join(path, "GRANULE", "*", "IMG_DATA"))
    if not images:
        return None
    img = images[0]

    def one(pattern: str) -> str | None:
        hits = glob.glob(os.path.join(img, pattern))
        return hits[0] if hits else None

    paths = {}
    for name, code in BANDS_10M.items():
        paths[name] = one(f"R10m/*_{code}_10m.jp2")
    for name, code in BANDS_20M.items():
        paths[name] = one(f"R20m/*_{code}_20m.jp2")
    paths["scl"] = one("R20m/*_SCL_20m.jp2")

    if any(v is None for v in paths.values()):
        missing = [k for k, v in paths.items() if v is None]
        log.warning("SAFE product missing bands", extra={"path": path, "missing": missing})
        return None

    cloud = _text(root, "Cloud_Coverage_Assessment")
    return {
        "path": path,
        "id": Path(path).name.replace(".SAFE", ""),
        "date": date,
        "bbox": footprint,
        "quantification": quant,
        "offset": offset,
        "scene_cloud_pct": float(cloud) if cloud else None,
        "paths": paths,
    }


@lru_cache(maxsize=1)
def catalogue() -> tuple[dict, ...]:
    """Every usable SAFE product under SAFE_DIR, indexed once per process."""
    root = safe_dir()
    if not root or not os.path.isdir(root):
        return ()
    products = []
    for path in sorted(glob.glob(os.path.join(root, "**", "*.SAFE"), recursive=True)):
        entry = _index_product(path)
        if entry:
            products.append(entry)
    if products:
        log.info(
            "local SAFE products indexed",
            extra={"count": len(products), "dates": sorted({p["date"] for p in products})},
        )
    return tuple(products)


def available() -> bool:
    return bool(catalogue())


def _covers(product: dict, bbox: list[float]) -> bool:
    w, s, e, n = product["bbox"]
    return bbox[0] >= w and bbox[1] >= s and bbox[2] <= e and bbox[3] <= n


def find_product(bbox: list[float], date_from: str, date_to: str) -> dict | None:
    """The newest product covering this field within the window, if any."""
    candidates = [
        p for p in catalogue()
        if _covers(p, bbox) and date_from <= p["date"] <= date_to
    ]
    return max(candidates, key=lambda p: p["date"]) if candidates else None


def _read_window(path: str, bbox: list[float], out_shape: tuple[int, int] | None = None):
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.warp import transform_bounds
    from rasterio.windows import from_bounds

    with rasterio.open(path) as src:
        bounds = transform_bounds("EPSG:4326", src.crs, *bbox, densify_pts=5)
        window = from_bounds(*bounds, transform=src.transform)
        kwargs = {"window": window, "boundless": True, "fill_value": 0}
        if out_shape:
            # Nearest neighbour on purpose: SCL is categorical, and for the
            # 20 m reflectance band it avoids inventing detail that the sensor
            # never resolved.
            kwargs["out_shape"] = out_shape
            kwargs["resampling"] = Resampling.nearest
        return src.read(1, **kwargs).astype("float64")


def fetch_scene_local(field: dict, date_from: str, date_to: str) -> dict:
    """Same contract as `stac.fetch_scene_real`, served off local disk."""
    product = find_product(field["bbox"], date_from, date_to)
    if not product:
        raise LookupError(
            f"No local SAFE product covers {field['field_id']} in {date_from}..{date_to}"
        )

    bands: dict[str, np.ndarray] = {}
    for name in BANDS_10M:
        bands[name] = to_reflectance(
            _read_window(product["paths"][name], field["bbox"]),
            product["quantification"],
            product["offset"],
        )

    shape = bands["red"].shape
    if shape[0] == 0 or shape[1] == 0:
        raise LookupError(f"Field {field['field_id']} reads as zero pixels in {product['id']}")

    for name in BANDS_20M:
        bands[name] = to_reflectance(
            _read_window(product["paths"][name], field["bbox"], out_shape=shape),
            product["quantification"],
            product["offset"],
        )

    scl = _read_window(product["paths"]["scl"], field["bbox"], out_shape=shape)

    weights = np.ones(shape)
    for cls in SCL_DROP:
        weights[scl == cls] = 0.0
    for cls in SCL_HALF:
        weights[scl == cls] = 0.5

    dropped_pct = float(100.0 * np.mean(weights == 0.0)) if weights.size else 100.0
    if dropped_pct > CONFIG["max_cloud_cover_pct"]:
        raise LookupError(
            f"Local scene too cloudy over {field['field_id']}: {dropped_pct:.0f}% masked"
        )

    return {
        **bands,
        "weights": weights,
        "cloud_cover_pct": dropped_pct,
        "scene_id": product["id"],
        "source": "sentinel-2-local",
        "observed_date": product["date"],
    }
