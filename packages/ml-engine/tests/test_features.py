from app.features import FEATURE_NAMES, compute_slope, engineer_features
from app.hazards import generate_hazards


def test_feature_order_frozen():
    """The order is part of the contract — XGBoost indexes positionally."""
    assert FEATURE_NAMES == [
        "ndvi_mean",
        "ndvi_std",
        "ndvi_slope_30d",
        "evi_mean",
        "ndmi_mean",
        "ndmi_min",
        "ndvi_anomaly",
        "cumulative_rainfall_anomaly",
        "temp_stress_days",
        "soil_moisture",
        "crop_stage_doy",
    ]


def test_slope_declining():
    points = [{"ndvi_mean": v} for v in [0.75, 0.68, 0.60, 0.55]]
    slope, low_conf = compute_slope(points)
    assert slope < 0
    assert low_conf is False


def test_slope_insufficient_points():
    slope, low_conf = compute_slope([{"ndvi_mean": 0.5}])
    assert slope == 0.0
    assert low_conf is True


def test_engineer_features_basic():
    indices = {
        "ndvi": {"mean": 0.6, "std": 0.05},
        "evi": {"mean": 0.45},
        "ndmi": {"mean": 0.3, "min": 0.1},
    }
    features, low_conf = engineer_features(indices, weather={"rainfall_anomaly": 0.1}, crop="wheat")
    assert features["ndvi_mean"] == 0.6
    assert features["ndvi_anomaly"] > 0
    assert low_conf is False


def test_missing_weather_low_confidence():
    features, low_conf = engineer_features({"ndvi": {"mean": 0.5}}, weather=None)
    assert features["soil_moisture"] == 0.5  # neutral default
    assert low_conf is True


def test_hazard_rules_table():
    base = {"ndvi_mean": 0.8, "ndmi_mean": 0.5, "temp_stress_days": 0}
    assert generate_hazards(base, 0.0) == []

    critical = generate_hazards({**base, "ndvi_mean": 0.15}, 0.0, crop="wheat")
    assert any(h["type"] == "drought" and h["severity"] == "critical" for h in critical)

    moderate = generate_hazards({**base, "ndvi_mean": 0.22}, 0.0, crop="wheat")
    assert any(h["type"] == "drought" and h["severity"] == "moderate" for h in moderate)

    water = generate_hazards({**base, "ndmi_mean": -0.15}, 0.0)
    assert any(h["type"] == "water_stress" and h["severity"] == "high" for h in water)

    temp = generate_hazards({**base, "temp_stress_days": 20}, 0.0)
    assert any(h["type"] == "temperature_stress" and h["severity"] == "high" for h in temp)

    yield_loss = generate_hazards(base, 55.0)
    assert any(h["type"] == "yield_loss" and h["severity"] == "critical" for h in yield_loss)
