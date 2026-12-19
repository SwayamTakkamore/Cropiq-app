"""Weather features: the normal must be local, and an outage must not fail a prediction.

The network-touching tests are opt-in via WEATHER_LIVE=1. The rest run offline.
"""

import os
from datetime import date

import pytest

from app import weather
from app.weather import get_weather, real_weather, synthetic_weather

LIVE = os.getenv("WEATHER_LIVE") == "1"
live_only = pytest.mark.skipif(not LIVE, reason="WEATHER_LIVE=1 not set")


def test_synthetic_is_deterministic():
    """A demo on a machine with no network still has to be reproducible."""
    a = synthetic_weather("FARM-001", 180)
    b = synthetic_weather("FARM-001", 180)
    assert a == b
    assert a["source"] == "synthetic"


def test_without_coordinates_it_says_so():
    """Never quietly present made-up weather as measured."""
    assert get_weather("FARM-001", 180)["source"] == "synthetic"


def test_an_outage_falls_back_rather_than_failing(monkeypatch):
    """A weather API being down must not cost the farmer a prediction — but
    the caller has to be able to tell."""
    def boom(*_args, **_kwargs):
        raise RuntimeError("network down")

    monkeypatch.setattr(weather, "real_weather", boom)
    weather._cache.clear()
    result = get_weather("FARM-001", 180, 20.85, 79.32)

    assert result["source"] == "synthetic-fallback"
    assert set(result) >= {"rainfall_anomaly", "temp_stress_days", "soil_moisture"}


def test_results_are_cached_per_location(monkeypatch):
    """Parcels in one village share weather; five years of reanalysis each
    would be absurd."""
    calls = []

    def counted(lat, lon, as_of=None):
        calls.append((lat, lon))
        return {"rainfall_anomaly": 0.0, "temp_stress_days": 0,
                "soil_moisture": 0.3, "source": "era5-open-meteo"}

    monkeypatch.setattr(weather, "real_weather", counted)
    weather._cache.clear()

    get_weather("FARM-001", 180, 20.8501, 79.3202)
    get_weather("FARM-002", 180, 20.8503, 79.3201)  # same village, ~20 m away
    assert len(calls) == 1

    get_weather("FARM-003", 180, 21.50, 79.90)  # a different place
    assert len(calls) == 2


def test_features_stay_inside_the_model_domain(monkeypatch):
    """The yield model was fitted over rainfall_anomaly [-1,1] and
    temp_stress_days [0,60]. Feeding it outside that range is extrapolation
    dressed as a prediction."""
    def extreme(lat, lon, as_of=None):
        return {"rainfall_anomaly": -1.0, "temp_stress_days": 60,
                "soil_moisture": 0.05, "source": "era5-open-meteo"}

    monkeypatch.setattr(weather, "real_weather", extreme)
    weather._cache.clear()
    w = get_weather("FARM-001", 180, 20.85, 79.32)
    assert -1.0 <= w["rainfall_anomaly"] <= 1.0
    assert 0 <= w["temp_stress_days"] <= 60


# ── live, against the real archive ─────────────────────────────────────────


@live_only
def test_real_weather_is_plausible_for_vidarbha():
    w = real_weather(20.85, 79.32)
    assert w["source"] == "era5-open-meteo"
    assert -1.0 <= w["rainfall_anomaly"] <= 1.0
    assert 0 <= w["temp_stress_days"] <= 60
    assert 0.0 < w["soil_moisture"] < 1.0
    assert w["observed"]["baseline_years"] >= 3


@live_only
def test_the_normal_is_local_not_national():
    """The point of a per-location baseline. Konkan's monsoon is several times
    Vidarbha's, so the same millimetres mean opposite things and a shared
    national normal would erase the signal a claim rests on."""
    vidarbha = real_weather(20.85, 79.32)
    konkan = real_weather(17.0, 73.3)
    assert konkan["observed"]["normal_mm"] > vidarbha["observed"]["normal_mm"] * 1.5
