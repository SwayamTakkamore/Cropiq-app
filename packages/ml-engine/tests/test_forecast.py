"""Forecasting: window construction, the split, and the inference wrapper.

The split tests matter most. A random train/test split on a time series lets
the model see a parcel's future and predict its past — it scores beautifully
and forecasts nothing, and nothing about the metrics reveals it.
"""

import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "training"))

from forecast_dataset import (  # noqa: E402
    FEATURES_PER_STEP,
    TARGETS,
    build_windows,
    temporal_split,
)


def _series(plot_id: str, n: int = 20, step: int = 5, start="2025-06-01", drift=0.01):
    """A parcel observed every `step` days with a steadily rising NDVI."""
    d0 = date.fromisoformat(start)
    rows = []
    for i in range(n):
        rows.append({
            "plot_id": plot_id,
            "date": (d0 + timedelta(days=i * step)).isoformat(),
            "ndvi": 0.2 + i * drift,
            "evi": 0.1 + i * drift * 0.6,
            "ndmi": -0.1 + i * drift * 0.5,
            "red": 0.08, "nir": 0.30, "blue": 0.05, "swir": 0.20,
        })
    return rows


def test_windows_have_the_declared_shape():
    X, H, Y, meta = build_windows(_series("A"), history=6)
    assert X.ndim == 3 and X.shape[1] == 6 and X.shape[2] == FEATURES_PER_STEP
    assert Y.shape[1] == TARGETS
    assert H.shape[1] == 1
    assert len(meta) == len(X)


def test_target_is_in_the_future_of_the_window():
    """The whole point. A window whose label sits inside its own history is
    not a forecast."""
    _, _, _, meta = build_windows(_series("A"), history=6)
    assert meta
    for m in meta:
        assert m["target"] > m["t0"]
        assert 0 < m["delta"] <= 30


def test_long_gaps_do_not_become_trends():
    """A parcel seen in July and again in November is not a 4-month trend.
    Training on that teaches extrapolation across a gap nothing can see."""
    rows = _series("A", n=6, step=5)
    rows += _series("A", n=6, step=5, start="2025-11-01")
    for r in rows:
        r["plot_id"] = "A"
    X, _, _, meta = build_windows(rows, history=6, max_gap_days=45)
    for m in meta:
        assert m["delta"] <= 30


def test_split_is_temporal_and_does_not_leak():
    rows = _series("A", n=60) + _series("B", n=60)
    _, _, _, meta = build_windows(rows, history=6)
    train, val, test = temporal_split(meta, holdout_days=40, val_days=40)

    assert len(train) and len(val) and len(test)
    # Strictly ordered in time: train entirely before val, val before test.
    assert max(meta[i]["target"] for i in train) < min(meta[i]["target"] for i in val)
    assert max(meta[i]["target"] for i in val) < min(meta[i]["target"] for i in test)
    # And no index appears in two splits.
    assert not (set(train.tolist()) & set(val.tolist()) & set(test.tolist()))


def test_validation_is_separate_from_test():
    """Early stopping has to pick an epoch using something. If that something
    is the test set, the reported score is the best of ~150 attempts against
    supposedly held-out data."""
    rows = _series("A", n=60)
    _, _, _, meta = build_windows(rows, history=6)
    train, val, test = temporal_split(meta, holdout_days=40, val_days=40)
    assert not set(val.tolist()) & set(test.tolist())


def test_split_survives_an_empty_input():
    train, val, test = temporal_split([], holdout_days=60)
    assert len(train) == 0 and len(val) == 0 and len(test) == 0


def test_same_day_duplicates_are_merged():
    """Two Sentinel-2 tiles can both cover one parcel on one date. Left alone
    they become a zero-day 'gap' the model reads as an instant change."""
    rows = _series("A", n=10)
    duplicate = dict(rows[3])
    duplicate["ndvi"] = rows[3]["ndvi"] + 0.05
    X, _, _, meta = build_windows(rows + [duplicate], history=4)
    for m in meta:
        assert m["delta"] > 0


def test_unparseable_rows_are_dropped_not_guessed():
    rows = _series("A", n=10)
    rows.append({"plot_id": "A", "date": "not-a-date", "ndvi": 0.5, "evi": 0.3,
                 "ndmi": 0.1, "red": 0.1, "nir": 0.3, "blue": 0.05, "swir": 0.2})
    rows.append({"plot_id": "A", "date": "2025-08-01", "ndvi": float("nan"), "evi": 0.3,
                 "ndmi": 0.1, "red": 0.1, "nir": 0.3, "blue": 0.05, "swir": 0.2})
    X, _, _, _ = build_windows(rows, history=4)
    assert np.isfinite(X).all()


def test_too_short_a_series_yields_nothing():
    X, _, _, meta = build_windows(_series("A", n=3), history=6)
    assert len(X) == 0 and meta == []


# ── the served model ───────────────────────────────────────────────────────


def test_forecaster_absent_is_a_normal_state():
    """No weights on disk must degrade, not crash the service."""
    from app.forecast import Forecaster

    f = Forecaster(path="/nonexistent/forecaster.pt")
    assert f.available is False
    assert f.forecast([]) is None


def test_days_until_threshold_interpolates_between_horizons():
    from app.forecast import days_until_threshold

    result = {
        "latest": {"ndvi": 0.50},
        "forecast": [
            {"horizon_days": 10, "ndvi": 0.40},
            {"horizon_days": 20, "ndvi": 0.20},
            {"horizon_days": 30, "ndvi": 0.10},
        ],
    }
    # Crosses 0.30 halfway between day 10 (0.40) and day 20 (0.20).
    assert days_until_threshold(result, 0.30) == 15


def test_days_until_threshold_is_none_when_it_never_crosses():
    from app.forecast import days_until_threshold

    result = {
        "latest": {"ndvi": 0.60},
        "forecast": [{"horizon_days": 10, "ndvi": 0.62},
                     {"horizon_days": 30, "ndvi": 0.65}],
    }
    assert days_until_threshold(result, 0.30) is None
