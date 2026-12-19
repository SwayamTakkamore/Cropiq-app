"""Digital numbers to reflectance, and reading a local Copernicus product.

The offset tests are the important ones. Applying the scale but not the
radiometric offset is the standard Sentinel-2 mistake, it is invisible (every
number stays in a plausible range), and it pushes NDVI down hard enough to
turn a healthy taluka into a total crop failure.
"""

import os

import numpy as np
import pytest

from app.reflectance import (
    DEFAULT_BOA_OFFSET,
    DEFAULT_QUANTIFICATION,
    from_stac_scaling,
    to_reflectance,
)

SAFE_DIR = os.getenv("SAFE_DIR", "").strip()


def test_offset_is_applied():
    """DN 2000 is 0.10 reflectance, not 0.20."""
    dn = np.array([[2000.0]])
    assert to_reflectance(dn)[0, 0] == pytest.approx(0.10)


def _ndvi(red, nir):
    return (nir - red) / (nir + red)


def test_dropping_the_offset_biases_ndvi_downward():
    """The error never cancels, because NDVI is a ratio.

    Adding 0.1 to both bands leaves the numerator alone and inflates the
    denominator, so the index always comes out too low — the direction that
    manufactures a crop-failure claim rather than suppressing one.
    """
    red_dn, nir_dn = np.array([1500.0]), np.array([4500.0])
    correct = _ndvi(to_reflectance(red_dn), to_reflectance(nir_dn))[0]
    wrong = _ndvi(red_dn / 10_000.0, nir_dn / 10_000.0)[0]

    assert correct == pytest.approx(0.75, abs=0.01)
    assert wrong == pytest.approx(0.50, abs=0.01)
    assert wrong < correct


def test_dropping_the_offset_can_cross_the_insured_threshold():
    """A field comfortably above the wheat threshold of 0.30 reads as failed.

    This is the case that turns the bug into money: same pixels, same code
    path, opposite payout decision.
    """
    red_dn, nir_dn = np.array([2000.0]), np.array([3333.0])
    correct = _ndvi(to_reflectance(red_dn), to_reflectance(nir_dn))[0]
    wrong = _ndvi(red_dn / 10_000.0, nir_dn / 10_000.0)[0]

    assert correct > 0.30 > wrong, f"correct={correct:.3f} wrong={wrong:.3f}"


def test_pre_baseline_products_take_no_offset():
    """Products older than baseline 04.00 have no offset; forcing -1000 on
    them breaks them just as badly in the other direction."""
    dn = np.array([[2000.0]])
    assert to_reflectance(dn, DEFAULT_QUANTIFICATION, 0.0)[0, 0] == pytest.approx(0.20)


def test_small_negatives_survive_as_negatives():
    """Clipping to exactly 0 is what makes NDVI pin at 1.0.

    Over dense canopy the red band can land just under zero after atmospheric
    correction. If it is clipped to 0, NDVI becomes (nir-0)/(nir+0) = exactly
    1.0 — a perfect-vegetation reading indistinguishable from a real one. Left
    negative it lands above 1 and is caught by the index clip instead, which
    is a bound the reader can reason about.
    """
    red = to_reflectance(np.array([950.0]))  # DN below the 1000 offset
    assert red[0] < 0.0
    assert red[0] != 0.0


def test_a_failed_correction_is_masked_not_used():
    """Deeply negative reflectance is a broken pixel, not noise around zero."""
    from app.reflectance import valid_pixels

    good = to_reflectance(np.array([[1500.0, 3000.0]]))
    broken = to_reflectance(np.array([[-9000.0, 3000.0]]))

    assert valid_pixels(good).all()
    assert not valid_pixels(broken)[0, 0]
    assert valid_pixels(broken)[0, 1]


def test_stac_scaling_is_converted_to_dn_units():
    """STAC states scale/offset in reflectance units (0.0001, -0.1); the
    product states them in DN (10000, -1000). One convention inside."""
    quant, offset = from_stac_scaling(0.0001, -0.1)
    assert quant == pytest.approx(DEFAULT_QUANTIFICATION)
    assert offset == pytest.approx(DEFAULT_BOA_OFFSET)
    # A product with no offset declared must not acquire one.
    assert from_stac_scaling(0.0001, 0.0)[1] == 0.0


def test_stac_scaling_falls_back_when_absent():
    quant, offset = from_stac_scaling(None, None)
    assert quant == DEFAULT_QUANTIFICATION
    assert offset == 0.0


# ── who already applied the offset ─────────────────────────────────────────


def test_pre_applied_offset_is_not_applied_twice():
    """AWS Earth Search bakes the offset into its COGs and says so — while
    still advertising raster:bands.offset: -0.1, which describes the ESA
    product rather than the file served. Taking that at face value subtracts
    it twice: red falls to ~0.9% where cropland is 2-8%, goes negative over
    canopy, and NDVI pins at 1.0."""
    from app.reflectance import stac_scaling

    asset = {"raster:bands": [{"scale": 0.0001, "offset": -0.1}]}
    quant, offset = stac_scaling(asset, {"earthsearch:boa_offset_applied": True})

    assert quant == pytest.approx(DEFAULT_QUANTIFICATION)
    assert offset == 0.0
    # 1369 DN is what the COG actually holds for a pixel the ESA product
    # records as 2369. It must read as 0.1369, not 0.0369.
    assert to_reflectance(np.array([1369.0]), quant, offset)[0] == pytest.approx(0.1369)


def test_offset_is_applied_when_the_provider_has_not():
    from app.reflectance import stac_scaling

    asset = {"raster:bands": [{"scale": 0.0001, "offset": -0.1}]}
    quant, offset = stac_scaling(asset, {})
    assert offset == pytest.approx(DEFAULT_BOA_OFFSET)
    assert to_reflectance(np.array([2369.0]), quant, offset)[0] == pytest.approx(0.1369)


def test_a_declared_zero_offset_is_respected():
    """An explicit 0.0 is a statement, not a missing value."""
    from app.reflectance import stac_scaling

    _, offset = stac_scaling({"raster:bands": [{"scale": 0.0001, "offset": 0.0}]}, {})
    assert offset == 0.0


# ── the local product itself ───────────────────────────────────────────────

safe_only = pytest.mark.skipif(not SAFE_DIR, reason="SAFE_DIR not set")


@safe_only
def test_local_product_is_indexed_with_its_own_scaling():
    from app import safe

    safe.catalogue.cache_clear()
    products = safe.catalogue()
    assert products, "no SAFE products found under SAFE_DIR"
    for p in products:
        assert p["date"]
        assert len(p["bbox"]) == 4 and p["bbox"][0] < p["bbox"][2]
        # Read from the product, never assumed.
        assert p["quantification"] > 0
        assert set(p["paths"]) >= {"red", "nir", "blue", "swir", "scl"}


@safe_only
def test_a_field_outside_the_footprint_is_refused():
    """Serving a field from a product that does not cover it would return an
    all-zero window that looks like a real, very dark measurement."""
    from app import safe

    safe.catalogue.cache_clear()
    assert safe.find_product([70.0, 10.0, 70.01, 10.01], "2000-01-01", "2100-01-01") is None


@safe_only
def test_no_data_is_masked_not_averaged():
    """SCL 0 must never carry weight — off the granule the bands read 0, which
    is indistinguishable from a genuinely dark pixel once averaged."""
    from app.safe import SCL_DROP

    assert 0 in SCL_DROP
