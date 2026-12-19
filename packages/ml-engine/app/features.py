"""Feature engineering per doc 02 §3.

The order of FEATURE_NAMES is part of the contract — XGBoost indexes
positionally, so a reordered vector produces confident nonsense. Frozen; a test
asserts the exact list.
"""

import numpy as np

from app.config import CONFIG, DEFAULT_CROP

FEATURE_NAMES = [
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


def compute_slope(points: list[dict]) -> tuple[float, bool]:
    """NDVI slope over the trailing window from (date-ordered) observations.

    Guard: fewer than 2 points → slope 0.0 and low-confidence. Never
    extrapolate from a single observation.
    """
    if len(points) < 2:
        return 0.0, True
    days = np.arange(len(points), dtype=float) * 5.0  # 5-day revisit spacing
    values = np.array([p["ndvi_mean"] for p in points], dtype=float)
    slope = float(np.polyfit(days, values, 1)[0])
    return slope, len(points) < 3


def engineer_features(
    indices: dict, weather: dict | None = None, crop: str = DEFAULT_CROP
) -> tuple[dict, bool]:
    """Builds the 11-dim vector. Returns (features, low_confidence)."""
    low_confidence = False
    features = {
        "ndvi_mean": float(indices.get("ndvi", {}).get("mean", 0.5)),
        "ndvi_std": float(indices.get("ndvi", {}).get("std", 0.05)),
        "ndvi_slope_30d": float(indices.get("ndvi_slope", 0.0)),
        "evi_mean": float(indices.get("evi", {}).get("mean", 0.4)),
        "ndmi_mean": float(indices.get("ndmi", {}).get("mean", 0.2)),
        "ndmi_min": float(indices.get("ndmi", {}).get("min", 0.0)),
    }

    if "ndvi_anomaly" in indices:
        features["ndvi_anomaly"] = float(indices["ndvi_anomaly"])
    else:
        threshold = CONFIG["ndvi_thresholds"].get(crop, 0.3)
        features["ndvi_anomaly"] = float((features["ndvi_mean"] - threshold) / max(threshold, 0.01))

    if weather:
        features["cumulative_rainfall_anomaly"] = float(weather.get("rainfall_anomaly", 0.0))
        features["temp_stress_days"] = float(weather.get("temp_stress_days", 0))
        features["soil_moisture"] = float(weather.get("soil_moisture", 0.5))
    else:
        # Neutral defaults, flagged (doc 02 failure matrix).
        features["cumulative_rainfall_anomaly"] = 0.0
        features["temp_stress_days"] = 0.0
        features["soil_moisture"] = 0.5
        low_confidence = True

    features["crop_stage_doy"] = float(indices.get("doy", 180))
    return features, low_confidence
