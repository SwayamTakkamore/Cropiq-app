"""Ingest orchestration: fetch → mask → index → aggregate → anomaly → store.

Real STAC path when STUB_MODE=false, with retry and documented fallback to the
deterministic synthetic generator. Cloud-heavy scenes widen the search window
by 10 days, up to 30 days back; if everything is cloudy the observation is
flagged stale rather than invented (doc 01 failure matrix).
"""

from datetime import datetime, timedelta

from app import safe
from app.config import CONFIG, STUB_MODE
from app.indices import aggregate_field, compute_indices
from app.logging_setup import log
from app.stac import fetch_scene_real
from app.storage import StorageAdapter
from app.synth import baseline_for_day, synth_scene


def _season_start(reference: datetime) -> datetime:
    return reference - timedelta(days=90)


def _masked_mean(band, weights) -> float:
    """Mean reflectance over kept pixels only, so cloud does not tint the value."""
    import numpy as np

    if weights is None:
        return float(np.nanmean(band))
    kept = band.ravel()[weights.ravel() > 0]
    return float(np.nanmean(kept)) if kept.size else float(np.nanmean(band))


def _fetch_scene(field: dict, date_from: str, date_to: str, day_offset: int) -> dict:
    """Real imagery when we can get it, synthetic when we cannot.

    Local SAFE products are tried first. They are the same Copernicus data the
    STAC path serves, but they are on disk: no DNS, no range requests, no venue
    network on the critical path of a judge's click. Only when no local product
    covers this field and window do we go to AWS.
    """
    if not STUB_MODE:
        if safe.available():
            try:
                return safe.fetch_scene_local(field, date_from, date_to)
            except LookupError as exc:
                # Not an error: usually means no local product covers this
                # field or this window, which is exactly when STAC should run.
                log.info(
                    f"no usable local scene ({exc}); trying STAC",
                    extra={"field_id": field["field_id"]},
                )
            except Exception as exc:  # noqa: BLE001
                log.warning(
                    f"local SAFE read failed ({type(exc).__name__}); trying STAC",
                    extra={"field_id": field["field_id"]},
                )

        for attempt in range(3):
            try:
                return fetch_scene_real(field, date_from, date_to)
            except Exception as exc:  # noqa: BLE001 — every failure degrades to stub
                log.warning(
                    f"real fetch attempt {attempt + 1}/3 failed ({type(exc).__name__}); "
                    f"falling back to stub after retries",
                    extra={"field_id": field["field_id"]},
                )
    return synth_scene(field, date_to, day_offset)


def ingest_observation(storage: StorageAdapter, field: dict, date_to: str | None = None) -> dict:
    now = datetime.now()
    end = datetime.strptime(date_to, "%Y-%m-%d") if date_to else now
    season_start = _season_start(now)
    day_offset = max(0, min(90, (end - season_start).days))

    window = CONFIG["composite_window_days"]
    max_cloud = CONFIG["max_cloud_cover_pct"]

    scene = None
    stale = False
    # Widen the window backwards when the pass is too cloudy (up to 30 days).
    for widen in range(0, 31, 10):
        window_end = end - timedelta(days=widen)
        window_start = window_end - timedelta(days=window)
        candidate = _fetch_scene(
            field,
            window_start.strftime("%Y-%m-%d"),
            window_end.strftime("%Y-%m-%d"),
            max(0, day_offset - widen),
        )
        if candidate["cloud_cover_pct"] <= max_cloud:
            scene = candidate
            stale = widen > 0
            break

    if scene is None:
        # Everything within 30 days was cloudy: keep the last clear observation.
        last = storage.get_latest_observation(field["field_id"])
        if last:
            return {**last, "stale": True}
        scene = candidate  # first season pass with no history: flag, don't invent
        stale = True

    indices = compute_indices(
        scene["red"], scene["nir"], scene["green"], scene["blue"], scene["swir"]
    )
    weights = scene.get("weights")
    stats = {name: aggregate_field(arr, weights) for name, arr in indices.items()}

    pixel_count = int((weights > 0).sum()) if weights is not None else indices["ndvi"].size
    low_confidence = pixel_count < CONFIG["min_pixel_count"]

    # Mean surface reflectance per band, kept so the dashboard can render a real
    # false-colour composite (NIR→red, red→green, green→blue) rather than a
    # decorative approximation of one.
    bands = {
        name: round(float(_masked_mean(scene[name], weights)), 4)
        for name in ("red", "green", "blue", "nir", "swir")
    }

    baseline_mean, baseline_std = baseline_for_day(day_offset)
    baseline_std = max(baseline_std, 0.01)  # divide-by-near-zero guard
    anomaly_z = (stats["ndvi"]["mean"] - baseline_mean) / baseline_std

    observation = {
        "field_id": field["field_id"],
        # Dated by the satellite pass, not by when the request was made. A
        # local product is a specific acquisition, and filing it under today
        # would put a June measurement on an August chart.
        "date": scene.get("observed_date") or end.strftime("%Y-%m-%d"),
        "ndvi": stats["ndvi"],
        "evi": stats["evi"],
        "ndmi": stats["ndmi"],
        "bands": bands,
        "cloud_cover_pct": round(scene["cloud_cover_pct"], 1),
        "pixel_count": pixel_count,
        "scene_id": scene["scene_id"],
        "source": scene["source"],
        "anomaly_z": round(float(anomaly_z), 2),
        "stale": stale,
        "low_confidence": low_confidence,
    }
    storage.put_observation(field["field_id"], observation)
    return observation


def seed_season(storage: StorageAdapter, fields: list[dict]) -> None:
    """One 90-day season of 5-day revisit passes per field. Per-field isolation:
    one field failing must not abort the batch (doc 05 §2)."""
    now = datetime.now()
    start = _season_start(now)
    failed: list[str] = []
    for field in fields:
        try:
            for step in range(0, 91, CONFIG["satellite_revisit_days"]):
                pass_date = start + timedelta(days=step)
                if pass_date > now:
                    break
                ingest_observation(storage, field, pass_date.strftime("%Y-%m-%d"))
        except Exception as exc:  # noqa: BLE001
            log.error(f"seed failed: {type(exc).__name__}", extra={"field_id": field["field_id"]})
            failed.append(field["field_id"])
    log.info(f"season seeded: processed={len(fields) - len(failed)} failed={len(failed)}")
