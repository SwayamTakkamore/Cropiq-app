"""Hazard rules per doc 02 §6 — deliberately NOT ML.

A deterministic rule table is auditable, explainable to a farmer in one
sentence, and unchanged by a model swap. First match wins per hazard type; a
field may hold multiple hazard types at once.
"""

from app.config import CONFIG, DEFAULT_CROP


def generate_hazards(features: dict, yield_impact_pct: float, crop: str = DEFAULT_CROP) -> list[dict]:
    hazards: list[dict] = []
    threshold = CONFIG["ndvi_thresholds"].get(crop, 0.3)
    ndvi = features.get("ndvi_mean", 0.5)
    ndmi = features.get("ndmi_mean", 0.2)
    temp_stress = features.get("temp_stress_days", 0)

    if ndvi < threshold * 0.6:
        hazards.append(_hazard("drought", "critical", 1 - ndvi / threshold, "next 14 days"))
    elif ndvi < threshold * 0.8:
        hazards.append(_hazard("drought", "moderate", 1 - ndvi / threshold, "next 14 days"))

    if ndmi < -0.1:
        hazards.append(_hazard("water_stress", "high", min(1.0, abs(ndmi) * 4), "next 7 days"))
    elif ndmi < 0.0:
        hazards.append(_hazard("water_stress", "moderate", min(1.0, abs(ndmi) * 4), "next 7 days"))

    if temp_stress > 15:
        hazards.append(_hazard("temperature_stress", "high", min(1.0, temp_stress / 30), "next 10 days"))
    elif temp_stress > 5:
        hazards.append(_hazard("temperature_stress", "moderate", min(1.0, temp_stress / 30), "next 10 days"))

    if yield_impact_pct > CONFIG["alert_yield_impact_critical"]:
        hazards.append(_hazard("yield_loss", "critical", min(1.0, yield_impact_pct / 100), "this season"))
    elif yield_impact_pct > CONFIG["alert_yield_impact_high"]:
        hazards.append(_hazard("yield_loss", "high", min(1.0, yield_impact_pct / 100), "this season"))

    return hazards


def _hazard(type_: str, severity: str, probability: float, window: str) -> dict:
    return {
        "type": type_,
        "severity": severity,
        "probability": round(max(0.0, min(1.0, float(probability))), 2),
        "expected_window": window,
    }
