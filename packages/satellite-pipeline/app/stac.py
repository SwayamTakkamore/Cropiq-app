"""Real Sentinel-2 L2A path via the AWS Earth Search STAC catalogue.

Free, no credentials. Reads only the needed bands, windowed to the field bbox
(doc 01 §6 rule 3–4). Any failure raises — the caller logs WARN and falls back
to the synthetic generator, which is the documented degradation behaviour.
"""

import httpx
import numpy as np

from app.config import CONFIG, STAC_API_URL
from app.reflectance import stac_scaling, to_reflectance

BAND_ASSETS = {"red": "red", "nir": "nir", "green": "green", "blue": "blue", "swir": "swir16"}
# SCL classes: keep vegetation(4), bare soil(5), water(6); half-weight
# unclassified(7); drop no-data(0), saturated(1), shadow(3), clouds(8,9,10),
# snow(11).
#
# 0 is NO_DATA and dropping it is not optional: off the granule edge the band
# reads as 0, which looks like a valid dark reflectance, and averaging those
# zeros into a field mean corrupts every index for that field.
SCL_DROP = (0, 1, 3, 8, 9, 10, 11)
SCL_HALF = (7,)


def search_scene(bbox: list[float], date_from: str, date_to: str) -> dict:
    resp = httpx.post(
        f"{STAC_API_URL}/search",
        json={
            "collections": ["sentinel-2-l2a"],
            "bbox": bbox,
            "datetime": f"{date_from}T00:00:00Z/{date_to}T23:59:59Z",
            "query": {"eo:cloud_cover": {"lt": 80}},
            "sortby": [{"field": "properties.eo:cloud_cover", "direction": "asc"}],
            "limit": 1,
        },
        timeout=30,
    )
    resp.raise_for_status()
    features = resp.json().get("features", [])
    if not features:
        raise LookupError(f"No Sentinel-2 scene for bbox={bbox} in {date_from}..{date_to}")
    return features[0]


def _read_window(href: str, bbox: list[float]) -> np.ndarray:
    import rasterio
    from rasterio.warp import transform_bounds
    from rasterio.windows import from_bounds

    with rasterio.open(href) as src:
        bounds = transform_bounds("EPSG:4326", src.crs, *bbox, densify_pts=5)
        window = from_bounds(*bounds, transform=src.transform)
        data = src.read(1, window=window, boundless=True, fill_value=0)
    return data.astype("float64")


def fetch_scene_real(field: dict, date_from: str, date_to: str) -> dict:
    scene = search_scene(field["bbox"], date_from, date_to)
    assets = scene["assets"]

    bands: dict[str, np.ndarray] = {}
    for name, asset_key in BAND_ASSETS.items():
        asset = assets[asset_key]
        quant, offset = stac_scaling(asset, scene.get("properties", {}))
        bands[name] = to_reflectance(_read_window(asset["href"], field["bbox"]), quant, offset)

    scl = _read_window(assets["scl"]["href"], field["bbox"])
    # SCL is 20 m; band reads are 10 m — upsample by nearest neighbour if needed.
    ref_shape = bands["red"].shape
    if scl.shape != ref_shape and scl.size > 0:
        ry = max(1, round(ref_shape[0] / max(1, scl.shape[0])))
        rx = max(1, round(ref_shape[1] / max(1, scl.shape[1])))
        scl = np.kron(scl, np.ones((ry, rx)))[: ref_shape[0], : ref_shape[1]]

    weights = np.ones(ref_shape)
    for cls in SCL_DROP:
        weights[scl == cls] = 0.0
    for cls in SCL_HALF:
        weights[scl == cls] = 0.5

    dropped_pct = float(100.0 * np.mean(weights == 0.0)) if weights.size else 100.0
    if dropped_pct > CONFIG["max_cloud_cover_pct"]:
        raise LookupError(f"Scene too cloudy over field: {dropped_pct:.0f}% masked")

    return {
        **bands,
        "weights": weights,
        "cloud_cover_pct": dropped_pct,
        "scene_id": scene.get("id", "S2_UNKNOWN"),
        "source": "sentinel-2",
    }
