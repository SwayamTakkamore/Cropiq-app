import numpy as np

from app.indices import aggregate_field, compute_evi, compute_ndmi, compute_ndvi


def test_ndvi_positive_values():
    red = np.array([0.2, 0.3])
    nir = np.array([0.8, 0.7])
    result = compute_ndvi(red, nir)
    np.testing.assert_almost_equal(result, np.array([0.6, 0.4]), decimal=6)


def test_ndvi_water_negative():
    result = compute_ndvi(np.array([0.1]), np.array([0.02]))
    assert result[0] < 0


def test_evi_range():
    result = compute_evi(np.array([0.2]), np.array([0.8]), np.array([0.1]))
    assert -1 <= result[0] <= 1


def test_ndmi_formula():
    """NDMI = (NIR − SWIR) / (NIR + SWIR)."""
    nir = np.array([0.6])
    swir = np.array([0.2])
    result = compute_ndmi(nir, swir)
    np.testing.assert_almost_equal(result, np.array([0.5]), decimal=6)


def test_ndmi_negative_when_dry():
    """Leaf-water loss pushes SWIR reflectance above NIR."""
    result = compute_ndmi(np.array([0.25]), np.array([0.40]))
    assert result[0] < 0


def test_aggregate_field():
    data = np.array([0.1, 0.2, 0.3, 0.4, 0.5])
    result = aggregate_field(data)
    assert abs(result["mean"] - 0.3) < 1e-6
    assert abs(result["min"] - 0.1) < 1e-6
    assert abs(result["max"] - 0.5) < 1e-6


def test_aggregate_field_weighted_skips_masked():
    data = np.array([0.8, 0.8, -0.9])
    weights = np.array([1.0, 1.0, 0.0])  # third pixel is cloud-masked
    result = aggregate_field(data, weights)
    assert abs(result["mean"] - 0.8) < 1e-6
