"""Deterministic synthetic Sentinel-2 scenes.

Per doc 01: the stub is not a placeholder — it is a first-class code path with the
same output contract as the real STAC fetch, seeded by (field_id + date) so every
machine renders the same season. It is also the documented fallback when the
Sentinel API is unreachable.

Curves are day-offset functions over a 90-day season. For the drought field the
NDMI (leaf water) crosses its stress threshold ~7 days before NDVI (greenness)
crosses the claim threshold — the predictive lead the product is built around.
"""

import hashlib
import math

import numpy as np

SEASON_DAYS = 90


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * max(0.0, min(1.0, t))


def target_curves(scenario: str, day: int) -> tuple[float, float]:
    """Returns (ndvi, ndmi) targets for a day offset in [0, 90]."""
    if scenario == "drought":
        ndvi = 0.75 if day <= 55 else _lerp(0.75, 0.16, (day - 55) / (90 - 55))
        # Leaf water goes first: NDMI starts falling ~15 days before NDVI and
        # crosses its stress line ~3 satellite passes earlier. That gap is the
        # early-warning window the product exists to sell.
        ndmi = 0.25 if day <= 40 else _lerp(0.25, -0.28, (day - 40) / (80 - 40))
    elif scenario == "declining":
        ndvi = _lerp(0.62, 0.41, day / SEASON_DAYS)
        ndmi = _lerp(0.15, 0.02, day / SEASON_DAYS)
    else:  # healthy
        ndvi = _lerp(0.45, 0.72, day / 45) if day < 45 else 0.72 - 0.02 * math.sin(day / 9.0)
        ndmi = 0.20 + 0.03 * math.sin(day / 11.0)
    return ndvi, ndmi


def _seed_for(field_id: str, date: str) -> int:
    """Stable seed for (field, date).

    Must NOT use the builtin hash(): Python salts string hashing per process,
    so the "deterministic" stub would render a different season on every
    restart. A digest keeps the same field showing the same drought on every
    machine and in every run, which is what makes a live demo safe.
    """
    digest = hashlib.sha256(f"{field_id}:{date}".encode()).digest()
    return int.from_bytes(digest[:4], "big")


def synth_scene(field: dict, date: str, day_offset: int) -> dict:
    """Generates per-pixel band arrays whose indices land on the target curves."""
    rng = np.random.default_rng(_seed_for(field["field_id"], date))
    scenario = field.get("scenario", "healthy")
    ndvi_t, ndmi_t = target_curves(scenario, day_offset)
    ndvi_t += float(rng.normal(0, 0.012))
    ndmi_t += float(rng.normal(0, 0.012))
    ndvi_t = float(np.clip(ndvi_t, -0.9, 0.95))
    ndmi_t = float(np.clip(ndmi_t, -0.9, 0.95))

    pixel_count = max(25, int(field.get("area_ha", 1.0) * 100))
    side = max(5, int(math.sqrt(pixel_count)))
    shape = (side, side)

    red = rng.uniform(0.08, 0.12, shape)
    # Solve NIR per pixel so NDVI centres on the target: nir = red·(1+v)/(1−v)
    ndvi_px = np.clip(ndvi_t + rng.normal(0, 0.03, shape), -0.95, 0.95)
    nir = red * (1 + ndvi_px) / (1 - ndvi_px)

    green = rng.uniform(0.10, 0.14, shape)
    # Solve SWIR per pixel so NDMI centres on the target:
    # NDMI = (nir − swir)/(nir + swir)  ⇒  swir = nir·(1−m)/(1+m)
    ndmi_px = np.clip(ndmi_t + rng.normal(0, 0.03, shape), -0.95, 0.95)
    swir = nir * (1 - ndmi_px) / (1 + ndmi_px)

    blue = rng.uniform(0.04, 0.08, shape)

    # Deterministic occasional cloudy pass exercises the widening path.
    cloudy = _seed_for(field["field_id"], date) % 17 == 0
    cloud_cover_pct = float(rng.uniform(25, 60)) if cloudy else float(rng.uniform(0.5, 8.0))

    return {
        "red": red,
        "nir": np.clip(nir, 0.01, 1.0),
        "green": green,
        "blue": blue,
        "swir": np.clip(swir, 0.01, 1.0),
        "weights": np.ones(shape),
        "cloud_cover_pct": cloud_cover_pct,
        "scene_id": f"SYNTH_{field['field_id']}_{date}",
        "source": "stub",
    }


def baseline_for_day(day_offset: int) -> tuple[float, float]:
    """5-year NDVI baseline (mean, std) for the same point in the season.

    MVP: synthesised alongside the stub (doc 01 §Stage 8). Pilot: backfilled
    from the Copernicus archive.
    """
    mean, _ = target_curves("healthy", day_offset)
    return mean, 0.08
