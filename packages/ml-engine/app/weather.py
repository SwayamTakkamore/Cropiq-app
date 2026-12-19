"""Weather for a specific field, from ERA5 reanalysis via Open-Meteo.

Free, no API key, no credentials. What it provides is the three features the
yield model consumes:

  rainfall_anomaly   trailing rainfall against this location's own normal
  temp_stress_days   days above the heat threshold in the trailing window
  soil_moisture      volumetric water content in the top 7 cm

**An anomaly needs a normal, and the normal has to be local.** Vidarbha's
June-September rainfall runs 1000-1700 mm; the same absolute millimetres that
signal drought here would be a flood in Rajasthan. So the baseline is computed
from five years of this field's own history rather than a national figure.

Falls back to the deterministic synthetic values when coordinates are unknown
or the network is unavailable — the service must not fail a prediction because
a weather API is down, and the response says which source it used.
"""

import os
import statistics
import time
from datetime import date, timedelta

import httpx

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

# Trailing window the features describe. Sixty days spans roughly a crop
# growth stage — long enough to be a condition rather than a passing shower,
# short enough that it still describes now.
WINDOW_DAYS = 60
# Years of history behind the normal. Five is enough to average out one bad
# monsoon without reaching back into a different climate.
BASELINE_YEARS = 5
# Above this, a day counts as heat-stressed for most Vidarbha field crops.
HEAT_THRESHOLD_C = 35.0

CACHE_TTL_SECONDS = int(os.getenv("WEATHER_CACHE_TTL", "21600"))  # 6 hours
_cache: dict[tuple, tuple[float, dict]] = {}


def synthetic_weather(field_id: str, doy: int) -> dict:
    """Deterministic stand-in, kept so the suite runs with no network.

    Identical output for identical input, which is what makes a demo
    reproducible on a machine that cannot reach the internet.
    """
    seed = abs(hash(f"{field_id}:{doy // 10}")) % 1000
    return {
        "rainfall_anomaly": round((seed % 100) / 100.0 - 0.5, 2),
        "temp_stress_days": seed % 20,
        "soil_moisture": round(0.2 + (seed % 50) / 100.0, 2),
        "source": "synthetic",
    }


def _fetch(lat: float, lon: float, start: date, end: date, params: dict) -> dict:
    query = {
        "latitude": round(lat, 3),
        "longitude": round(lon, 3),
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "timezone": "auto",
        **params,
    }
    resp = httpx.get(ARCHIVE_URL, params=query, timeout=20)
    resp.raise_for_status()
    return resp.json()


def _window_total(days: list[str], values: list, start: date, end: date) -> float | None:
    """Sum over a calendar window, ignoring gaps rather than treating them as 0."""
    total, seen = 0.0, 0
    for day, value in zip(days, values):
        if value is None:
            continue
        d = date.fromisoformat(day)
        if start <= d <= end:
            total += float(value)
            seen += 1
    return total if seen else None


def real_weather(lat: float, lon: float, as_of: date | None = None) -> dict:
    """Trailing conditions at this location, against its own five-year normal."""
    end = as_of or date.today()
    # ERA5 reanalysis lags real time by about five days.
    end = min(end, date.today() - timedelta(days=5))
    start = end - timedelta(days=WINDOW_DAYS)

    history = _fetch(
        lat, lon, end.replace(year=end.year - BASELINE_YEARS), end,
        {"daily": "precipitation_sum,temperature_2m_max"},
    )
    daily = history.get("daily", {})
    days = daily.get("time", [])
    precip = daily.get("precipitation_sum", [])
    tmax = daily.get("temperature_2m_max", [])

    recent_mm = _window_total(days, precip, start, end)

    # The same calendar window in each earlier year — comparing June to June
    # rather than to an annual average, which in a monsoon climate would be
    # meaningless.
    normals = []
    for back in range(1, BASELINE_YEARS + 1):
        try:
            past_end = end.replace(year=end.year - back)
        except ValueError:  # 29 February
            past_end = end.replace(year=end.year - back, day=28)
        total = _window_total(days, precip, past_end - timedelta(days=WINDOW_DAYS), past_end)
        if total is not None:
            normals.append(total)

    if recent_mm is None or not normals:
        raise LookupError("no usable rainfall history for this location")

    normal_mm = statistics.mean(normals)
    if normal_mm > 1.0:
        anomaly = (recent_mm - normal_mm) / normal_mm
    else:
        # A window that is normally bone dry cannot express a deficit as a
        # ratio; only a surplus is meaningful.
        anomaly = 0.0 if recent_mm <= 1.0 else 1.0
    anomaly = max(-1.0, min(1.0, anomaly))

    stress_days = sum(
        1 for day, value in zip(days, tmax)
        if value is not None and float(value) > HEAT_THRESHOLD_C
        and start <= date.fromisoformat(day) <= end
    )

    soil = None
    try:
        moisture = _fetch(
            lat, lon, end - timedelta(days=14), end,
            {"hourly": "soil_moisture_0_to_7cm"},
        )
        values = [v for v in moisture.get("hourly", {}).get("soil_moisture_0_to_7cm", [])
                  if v is not None]
        if values:
            soil = round(statistics.mean(values), 3)
    except (httpx.HTTPError, ValueError, KeyError):
        # Soil moisture is the least critical of the three; losing it should
        # not cost the rainfall and heat figures that did arrive.
        soil = None

    return {
        "rainfall_anomaly": round(anomaly, 3),
        # The yield model was fitted over 0-60; a longer heatwave than the
        # window cannot be expressed and clipping is honest about that.
        "temp_stress_days": min(stress_days, 60),
        "soil_moisture": soil if soil is not None else 0.25,
        "source": "era5-open-meteo",
        "observed": {
            "window_days": WINDOW_DAYS,
            "as_of": end.isoformat(),
            "rainfall_mm": round(recent_mm, 1),
            "normal_mm": round(normal_mm, 1),
            "baseline_years": len(normals),
            "heat_threshold_c": HEAT_THRESHOLD_C,
            "soil_moisture_measured": soil is not None,
        },
    }


def get_weather(
    field_id: str,
    doy: int,
    lat: float | None = None,
    lon: float | None = None,
) -> dict:
    """Real conditions where we know where the field is; synthetic otherwise.

    Cached per rounded location per day: neighbouring parcels in one village
    share weather, and re-fetching five years of reanalysis for each of them
    would be absurd.
    """
    if lat is None or lon is None:
        return synthetic_weather(field_id, doy)

    key = (round(lat, 2), round(lon, 2), date.today().isoformat())
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CACHE_TTL_SECONDS:
        return hit[1]

    try:
        weather = real_weather(lat, lon)
    except Exception:  # noqa: BLE001 — a weather outage must not fail a prediction
        fallback = synthetic_weather(field_id, doy)
        fallback["source"] = "synthetic-fallback"
        return fallback

    _cache[key] = (time.time(), weather)
    return weather
