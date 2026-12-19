from datetime import datetime

import httpx
from fastapi import FastAPI, HTTPException

from app.config import (
    CONFIG,
    ENABLE_TRAIN_ENDPOINT,
    RETRAIN_MIN_SAMPLES,
    SATELLITE_API,
)
from app.features import compute_slope, engineer_features
from app.hazards import generate_hazards
from app.forecast import days_until_threshold, forecaster
from app.model import YieldPredictor
from app.models import (
    ForecastRequest,
    Hazard,
    ModelInfo,
    PredictionResult,
    PredictRequest,
    TrainRequest,
)
from app.weather import get_weather

app = FastAPI(title="ML Engine", version="2.0.0")
predictor = YieldPredictor()


def _fetch_slope_from_pipeline(field_id: str) -> tuple[float | None, bool]:
    """Derives ndvi_slope_30d from the trailing satellite timeseries."""
    try:
        resp = httpx.get(f"{SATELLITE_API}/timeseries/{field_id}", timeout=5)
        if resp.status_code != 200:
            return None, True
        points = resp.json()[-6:]  # trailing ~30 days at 5-day revisit
        slope, low_conf = compute_slope(points)
        return slope, low_conf
    except httpx.HTTPError:
        return None, True


def _field_centre(field_id: str) -> tuple[float | None, float | None]:
    """The field's centre, so weather is fetched for that land and not a region.

    Rainfall in Vidarbha varies enough across a taluka that a district-level
    figure would wash out exactly the local deficit a claim turns on.
    """
    try:
        resp = httpx.get(f"{SATELLITE_API}/fields", timeout=5)
        resp.raise_for_status()
        for field in resp.json():
            if field.get("field_id") == field_id:
                bbox = field.get("bbox")
                if bbox and len(bbox) == 4:
                    return (bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        pass
    return None, None


def _contributing_factors(features: dict) -> list[str]:
    """Ordered by weight, capped at 4 — more than four reasons is a list, not
    an explanation (doc 02 §7)."""
    factors: list[tuple[float, str]] = []
    if features.get("ndvi_slope_30d", 0) < -0.003:
        factors.append((abs(features["ndvi_slope_30d"]) * 1000, "ndvi_decline_30d"))
    if features.get("ndvi_anomaly", 0) < -CONFIG["anomaly_z_threshold"]:
        factors.append((abs(features["ndvi_anomaly"]), "historical_anomaly"))
    if features.get("ndmi_mean", 0.5) < 0:
        factors.append((abs(features["ndmi_mean"]) * 10, "water_stress"))
    if features.get("cumulative_rainfall_anomaly", 0) > 0.3:
        factors.append((features["cumulative_rainfall_anomaly"], "rainfall_anomaly"))
    if features.get("temp_stress_days", 0) > 5:
        factors.append((features["temp_stress_days"] / 10, "temperature_stress"))
    if features.get("ndvi_mean", 1.0) < 0.35:
        factors.append((1 - features["ndvi_mean"], "low_vegetation_index"))
    factors.sort(reverse=True)
    names = [name for _, name in factors[:4]]
    return names if names else ["within_normal_range"]


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model_loaded": predictor.model is not None,
        "model_version": predictor.metadata.get("model_version", "unknown"),
    }


@app.get("/model/info")
def model_info() -> ModelInfo:
    return ModelInfo(**predictor.metadata)


@app.post("/predict")
def predict(req: PredictRequest) -> PredictionResult:
    warnings: list[str] = []
    crop = req.crop
    widen = 1.0
    if crop not in CONFIG["ndvi_thresholds"]:
        warnings.append(f"Unknown crop '{crop}' — using wheat thresholds, confidence widened")
        crop = "wheat"
        widen *= 2.0

    indices = dict(req.indices)
    slope_low_conf = False
    if "ndvi_slope" not in indices:
        slope, slope_low_conf = _fetch_slope_from_pipeline(req.field_id)
        if slope is not None:
            indices["ndvi_slope"] = slope

    if req.weather:
        weather = req.weather
    else:
        lat, lon = _field_centre(req.field_id)
        weather = get_weather(req.field_id, int(indices.get("doy", 180)), lat, lon)
        if weather.get("source", "").startswith("synthetic"):
            warnings.append(
                "Weather is synthetic for this field — real conditions were unavailable, "
                "so hazard and yield figures are indicative only."
            )
    features, feature_low_conf = engineer_features(indices, weather, crop)

    low_confidence = req.low_confidence or slope_low_conf or feature_low_conf
    if req.low_confidence:
        widen *= 1.5  # satellite flagged pixel_count < 100
    if slope_low_conf:
        widen *= 1.3  # fewer than 3 observations in the slope window

    try:
        impact, (ci_low, ci_high) = predictor.predict_with_interval(features, widen)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, "Inference failed") from exc

    hazards = generate_hazards(features, impact, crop)
    return PredictionResult(
        field_id=req.field_id,
        yield_impact_pct=round(impact, 1),
        confidence_interval=[round(ci_low, 1), round(ci_high, 1)],
        contributing_factors=_contributing_factors(features),
        hazards=[Hazard(**h) for h in hazards],
        model_version=predictor.metadata.get("model_version", "unknown"),
        training_data_source=predictor.metadata.get("training_data_source", "synthetic"),
        low_confidence=low_confidence,
        warnings=warnings,
        timestamp=datetime.now().isoformat(),
    )


@app.post("/train")
def train(req: TrainRequest):
    if not ENABLE_TRAIN_ENDPOINT:
        raise HTTPException(403, "Training endpoint disabled (ENABLE_TRAIN_ENDPOINT=false)")
    if len(req.samples) < RETRAIN_MIN_SAMPLES:
        raise HTTPException(400, f"Need at least {RETRAIN_MIN_SAMPLES} samples")
    try:
        metadata = predictor.train([s.model_dump() for s in req.samples])
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {
        "model_version": metadata["model_version"],
        "r2_score": metadata["r2_score"],
        "rmse": metadata["rmse"],
        "samples_trained": metadata["samples_trained"],
    }


# ── forecasting ────────────────────────────────────────────────────────────
#
# `/predict` says how bad the field is now. This says where it is heading,
# which is the half a farmer can still act on. Optional by design: without a
# trained forecaster the endpoint reports itself unavailable rather than
# inventing a trajectory.


@app.get("/forecast/info")
def forecast_info():
    return {
        "available": forecaster.available,
        "model": forecaster.metadata.get("trained_at"),
        "targets": forecaster.metadata.get("targets"),
        "skill_vs_persistence": forecaster.metadata.get("skill_vs_persistence"),
        "metrics": forecaster.metadata.get("metrics"),
        "history_required": forecaster.history,
    }


@app.post("/forecast")
def forecast(req: ForecastRequest):
    if not forecaster.available:
        raise HTTPException(503, "No forecaster is loaded — train one with training/train_forecaster.py")

    observations = req.observations
    if not observations:
        try:
            resp = httpx.get(
                f"{SATELLITE_API}/observations/{req.field_id}",
                params={"window_days": 120},
                timeout=8,
            )
            resp.raise_for_status()
            observations = [
                {
                    "date": o["date"],
                    "ndvi": o["ndvi"]["mean"],
                    "evi": o["evi"]["mean"],
                    "ndmi": o["ndmi"]["mean"],
                    **{b: (o.get("bands") or {}).get(b, 0.0) for b in ("red", "nir", "blue", "swir")},
                }
                for o in resp.json()
            ]
        except httpx.HTTPError as exc:
            raise HTTPException(503, "Could not reach the satellite pipeline") from exc

    result = forecaster.forecast(observations, horizons=tuple(req.horizons))
    if result is None:
        raise HTTPException(
            422,
            f"Need at least {forecaster.history} clear observations to forecast; "
            f"got {len(observations)}. Cloud cover during monsoon is the usual reason.",
        )

    threshold = CONFIG["ndvi_thresholds"].get(req.crop, CONFIG["ndvi_thresholds"]["wheat"])
    result["field_id"] = req.field_id
    result["ndvi_threshold"] = threshold
    result["days_until_threshold"] = days_until_threshold(result, threshold)
    # NDMI leading NDVI down is the product's early-warning signal. It is read
    # from the *observed* slopes rather than the forecast, because the claim is
    # that leaf moisture has already turned before greenness has — which is a
    # measurement, not a prediction. Reading it off a forecast would also make
    # the signal impossible whenever NDMI is served by persistence.
    slopes = result.get("recent_slope") or {}
    ndmi_slope = slopes.get("ndmi", 0.0)
    ndvi_slope = slopes.get("ndvi", 0.0)
    result["moisture_leading"] = bool(ndmi_slope < -0.01 and ndmi_slope < ndvi_slope)
    return result
