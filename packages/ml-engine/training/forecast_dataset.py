"""Turns the per-parcel index time series into supervised forecasting windows.

The task is: given a parcel's recent observations, what will NDVI, EVI and
NDMI be `horizon` days from the last one? That is the question the product
actually needs answered — NDMI turns down before NDVI, so forecasting the pair
is what converts "the field looks fine today" into "this field is heading for
trouble".

Two properties of the data shape everything here:

* **Sampling is irregular.** Sentinel-2 revisits every ~5 days but cloud
  removes most of the monsoon, which is exactly when a kharif crop is at risk.
  Gaps are therefore not noise to be interpolated away — they are the normal
  case, and the model is told the true spacing (`dt`) at every step instead of
  being handed a fake regular grid.

* **Season dominates.** A June NDVI of 0.2 is a bare field awaiting sowing; the
  same value in October is a failing crop. Day-of-year enters as sin/cos so
  December and January are neighbours rather than opposite ends of a range.

Splitting is by **time**, never at random. A random split lets the model see a
parcel's future and predict its past, which scores beautifully and forecasts
nothing.
"""

import numpy as np

INDEX_COLS = ("ndvi", "evi", "ndmi")
BAND_COLS = ("red", "nir", "blue", "swir")

# Per step: 3 indices + 4 reflectances + gap + sin/cos of day-of-year.
FEATURES_PER_STEP = len(INDEX_COLS) + len(BAND_COLS) + 3
TARGETS = len(INDEX_COLS)


def _doy_cycle(days: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    angle = 2.0 * np.pi * (days % 365.25) / 365.25
    return np.sin(angle), np.cos(angle)


def build_windows(
    rows: list[dict],
    history: int = 6,
    horizon_days: tuple[int, ...] = (10, 20, 30),
    max_gap_days: int = 45,
):
    """Builds (X, horizon, y, meta) from raw per-parcel observations.

    `rows` need `plot_id`, `date` (ISO), the three indices and four bands.

    A window is emitted only when the history is reasonably continuous — a
    parcel seen in July and again in November is not a 4-month "trend", and
    training on that teaches the model to extrapolate across a gap it cannot
    actually see through. `max_gap_days` is that guard.
    """
    from collections import defaultdict
    from datetime import date as _date

    by_parcel: dict[str, list] = defaultdict(list)
    for r in rows:
        try:
            y, m, d = (int(v) for v in r["date"].split("-"))
            ordinal = _date(y, m, d).toordinal()
            values = [float(r[c]) for c in INDEX_COLS] + [float(r[c]) for c in BAND_COLS]
        except (ValueError, KeyError, TypeError):
            continue
        if not all(np.isfinite(values)):
            continue
        by_parcel[r["plot_id"]].append((ordinal, values))

    X, H, Y, META = [], [], [], []
    for plot_id, series in by_parcel.items():
        series.sort(key=lambda t: t[0])
        # Collapse same-day duplicates (two tiles covering one parcel).
        merged: list[tuple[int, list]] = []
        for ordinal, values in series:
            if merged and merged[-1][0] == ordinal:
                merged[-1] = (ordinal, list(np.mean([merged[-1][1], values], axis=0)))
            else:
                merged.append((ordinal, values))

        n = len(merged)
        for end in range(history - 1, n - 1):
            window = merged[end - history + 1 : end + 1]
            gaps = [window[i][0] - window[i - 1][0] for i in range(1, history)]
            if gaps and max(gaps) > max_gap_days:
                continue

            last_ordinal = window[-1][0]
            steps = []
            prev = window[0][0]
            for ordinal, values in window:
                sin_d, cos_d = _doy_cycle(np.array([ordinal]))
                steps.append(values + [float(ordinal - prev), float(sin_d[0]), float(cos_d[0])])
                prev = ordinal
            step_array = np.asarray(steps, dtype="float32")

            for target_ordinal, target_values in merged[end + 1 :]:
                delta = target_ordinal - last_ordinal
                if delta <= 0:
                    continue
                if delta > max(horizon_days):
                    break
                # Assign to the nearest requested horizon so every sample has a
                # defined lead time even though passes never land exactly on it.
                bucket = min(horizon_days, key=lambda h: abs(h - delta))
                if abs(bucket - delta) > 7:
                    continue
                X.append(step_array)
                H.append([float(delta) / 30.0])
                Y.append([target_values[i] for i in range(TARGETS)])
                META.append({"plot_id": plot_id, "t0": last_ordinal, "target": target_ordinal,
                             "horizon": bucket, "delta": delta,
                             "last": [step_array[-1][i] for i in range(TARGETS)]})

    if not X:
        return (np.empty((0, history, FEATURES_PER_STEP), dtype="float32"),
                np.empty((0, 1), dtype="float32"),
                np.empty((0, TARGETS), dtype="float32"), [])
    return (np.stack(X), np.asarray(H, dtype="float32"),
            np.asarray(Y, dtype="float32"), META)


def temporal_split(meta: list[dict], holdout_days: int = 75, val_days: int = 75):
    """Train / validation / test, split by date rather than at random.

    Three ways, not two, and the reason is methodological rather than fussy.
    Early stopping has to choose a checkpoint using *something*; if that
    something is the test set then the reported score is the best of ~120
    attempts against the very data it claims to be held out from, and it
    flatters the model. Validation picks the epoch, test is scored once.

    Ordered by target date: train | validation | test, with test last so the
    evaluation always answers "would this have forecast the future".
    """
    if not meta:
        empty = np.array([], dtype=int)
        return empty, empty, empty
    latest = max(m["target"] for m in meta)
    test_from = latest - holdout_days
    val_from = test_from - val_days
    train = np.array([i for i, m in enumerate(meta) if m["target"] <= val_from], dtype=int)
    val = np.array([i for i, m in enumerate(meta)
                    if val_from < m["target"] <= test_from], dtype=int)
    test = np.array([i for i, m in enumerate(meta) if m["target"] > test_from], dtype=int)
    return train, val, test
