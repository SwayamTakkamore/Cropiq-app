"""Digital numbers to surface reflectance.

Sentinel-2 L2A products store reflectance as scaled integers. From processing
baseline 04.00 (2022-01-25) ESA also added a **radiometric offset**, so the
conversion is:

    reflectance = (DN + BOA_ADD_OFFSET) / BOA_QUANTIFICATION_VALUE
                = (DN - 1000) / 10000

Applying the scale but not the offset is the classic Sentinel-2 mistake, and
it is not a small one. Every reflectance comes out 0.1 too high, and because
NDVI is a ratio the error does not cancel:

    true   red 0.05, nir 0.35  ->  NDVI 0.75
    buggy  red 0.15, nir 0.45  ->  NDVI 0.50

Measured on the local 2026-06-16 scene over Umred, dropping the offset moved
NDVI's 95th percentile from 0.386 to 0.250. The insured threshold for wheat is
0.30 — so the bug alone would have put almost every field below its threshold
and declared a total crop failure across the taluka.

The offset is read from the product or the STAC asset rather than hardcoded,
because it is zero for anything processed before baseline 04.00 and applying
-1000 to those would break them the other way.
"""

import numpy as np

# ESA's values from baseline 04.00 onward. Used only when a product does not
# declare its own.
DEFAULT_QUANTIFICATION = 10_000.0
DEFAULT_BOA_OFFSET = -1000.0


# Below this, a pixel is not noise around zero — it is a failed atmospheric
# correction, and it should be masked rather than used.
MIN_VALID_REFLECTANCE = -0.2
# Saturation guard. Real surfaces stay under 1.0; a little headroom allows for
# specular glint without letting a broken pixel through.
MAX_VALID_REFLECTANCE = 1.6


def to_reflectance(
    dn: np.ndarray,
    quantification: float = DEFAULT_QUANTIFICATION,
    offset: float = DEFAULT_BOA_OFFSET,
) -> np.ndarray:
    """Scaled integers -> surface reflectance, offset included.

    `offset` is in DN units, as ESA reports it (-1000), not in reflectance
    units (-0.1) as STAC reports it. `from_stac_scaling` converts.

    **Small negatives are kept on purpose.** Atmospheric correction routinely
    pushes the red band slightly below zero over dense canopy, where true red
    reflectance is only a few percent. Clipping those to exactly 0 looks
    harmless and is not: NDVI becomes (nir - 0)/(nir + 0) = exactly 1.0. In an
    earlier build of the training set that turned 20% of all observations into
    a perfect-vegetation reading, on real parcels, silently.

    So the floor sits below zero and only catches genuinely broken pixels. The
    *index* is clipped to [-1, 1] downstream, which is the right place for it —
    a ratio can be bounded honestly, an input cannot.
    """
    out = (dn.astype("float64") + float(offset)) / float(quantification)
    return np.clip(out, MIN_VALID_REFLECTANCE, MAX_VALID_REFLECTANCE)


def valid_pixels(*bands: np.ndarray) -> np.ndarray:
    """True where every band is inside the physically plausible range."""
    mask = np.ones(bands[0].shape, dtype=bool)
    for band in bands:
        mask &= (band > MIN_VALID_REFLECTANCE) & (band < MAX_VALID_REFLECTANCE)
    return mask


def from_stac_scaling(scale: float | None, offset: float | None) -> tuple[float, float]:
    """STAC `raster:bands` scale/offset -> the (quantification, dn_offset) pair.

    STAC states them in reflectance units — scale 0.0001, offset -0.1 — while
    the product states DN units. Converting here keeps one convention inside
    the pipeline.
    """
    quant = 1.0 / scale if scale else DEFAULT_QUANTIFICATION
    dn_offset = (offset or 0.0) * quant
    return quant, dn_offset


def stac_scaling(asset: dict, properties: dict) -> tuple[float, float]:
    """Scale and offset for a STAC asset, honouring who already applied what.

    This is fiddlier than it looks, and getting it wrong is silent.

    AWS Earth Search **pre-applies** the radiometric offset when it builds its
    COGs and records that as `earthsearch:boa_offset_applied: true` — while
    *also* advertising `raster:bands.offset: -0.1`, which describes the
    original ESA product rather than the file being served. Taking that offset
    at face value subtracts it a second time.

    Measured over one Umred window, same tile and date: the raw ESA product
    reads 2369 DN in the red band and the Earth Search COG reads 1369 —
    exactly 1000 apart. Double-subtracting drives red reflectance to ~0.9%
    where cropland is 2-8%, pushes it negative over canopy, and NDVI pins at
    1.0. It cost 20% of a training set before this function existed.

    So: trust the flag over the advertised offset, and let a local ESA product
    declare its own.
    """
    bands_meta = asset.get("raster:bands") or asset.get("bands") or []
    meta = bands_meta[0] if bands_meta else {}
    scale = meta.get("scale")
    offset = meta.get("offset")
    if properties.get("earthsearch:boa_offset_applied") is True:
        offset = 0.0
    elif offset is None:
        # No flag and nothing declared: fall back to the baseline rule.
        return (1.0 / scale if scale else DEFAULT_QUANTIFICATION), DEFAULT_BOA_OFFSET
    return from_stac_scaling(scale, offset)
