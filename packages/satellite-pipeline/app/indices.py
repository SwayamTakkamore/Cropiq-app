"""Vegetation indices computed from Sentinel-2 surface reflectance.

Three indices drive everything downstream:

  NDVI  greenness / chlorophyll        — the headline crop-health number
  EVI   canopy vigour, aerosol-robust  — does not saturate over dense canopy
  NDMI  leaf water content             — the LEADING indicator; it falls
                                         7-14 days before NDVI does, which is
                                         what makes the alerts predictive

All are computed in one vectorised pass. No Python loop ever touches a pixel.
"""

import numpy as np


def compute_ndvi(red: np.ndarray, nir: np.ndarray) -> np.ndarray:
    """(NIR − Red) / (NIR + Red). Chlorophyll absorbs red, reflects near-infrared."""
    denom = nir + red
    denom = np.where(denom == 0, 1e-10, denom)
    return (nir - red) / denom


def compute_evi(red: np.ndarray, nir: np.ndarray, blue: np.ndarray) -> np.ndarray:
    """2.5·(NIR − Red) / (NIR + 6·Red − 7.5·Blue + 1). Blue term corrects aerosol."""
    denom = nir + 6.0 * red - 7.5 * blue + 1.0
    denom = np.where(denom == 0, 1e-10, denom)
    return 2.5 * (nir - red) / denom


def compute_ndmi(nir: np.ndarray, swir: np.ndarray) -> np.ndarray:
    """(NIR − SWIR) / (NIR + SWIR) — Normalised Difference Moisture Index.

    SWIR is absorbed by water in leaf tissue, so NDMI tracks plant water
    content directly. A plant closes its stomata and loses leaf water before
    it loses chlorophyll, so NDMI turns down before NDVI — that gap is the
    warning window the product is built around.
    """
    denom = nir + swir
    denom = np.where(denom == 0, 1e-10, denom)
    return (nir - swir) / denom


def compute_indices(red, nir, green, blue, swir):
    return {
        "ndvi": compute_ndvi(red, nir),
        "evi": compute_evi(red, nir, blue),
        "ndmi": compute_ndmi(nir, swir),
    }


def aggregate_field(pixel_values: np.ndarray, weights: np.ndarray | None = None) -> dict:
    """Quality-weighted mean; median/min/max/std over kept (weight > 0) pixels.

    Mean drives the ML feature vector; median is what the dashboard shows a
    farmer — one flooded corner should not swing the number they see.
    """
    values = np.clip(pixel_values, -1.0, 1.0)
    if weights is None:
        kept = values.ravel()
        mean = float(np.nanmean(kept))
    else:
        w = weights.ravel()
        v = values.ravel()
        kept = v[w > 0]
        if kept.size == 0:
            kept = v
            mean = float(np.nanmean(v))
        else:
            mean = float(np.average(v[w > 0], weights=w[w > 0]))
    return {
        "mean": mean,
        "std": float(np.nanstd(kept)),
        "min": float(np.nanmin(kept)),
        "max": float(np.nanmax(kept)),
        "median": float(np.nanmedian(kept)),
    }
