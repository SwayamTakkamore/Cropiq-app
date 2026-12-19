"""Index forecasting — where NDVI, EVI and NDMI are heading.

The yield model in `model.py` answers "how bad is it now". This answers "how
bad is it about to get", which is the half a farmer can still act on. NDMI
falls before NDVI, so a forecast that leans on NDMI history is what turns the
product's central claim into a number rather than a slogan.

Loaded lazily and optionally: the service runs perfectly well without a
trained forecaster, and says so, rather than refusing to start or inventing a
trajectory.
"""

import json
import logging
import os
from datetime import date, timedelta
from pathlib import Path

import numpy as np

log = logging.getLogger("ml-engine.forecast")

FORECAST_MODEL_PATH = os.getenv("FORECAST_MODEL_PATH", "/app/models/forecaster.pt")

INDEX_NAMES = ("ndvi", "evi", "ndmi")
BAND_NAMES = ("red", "nir", "blue", "swir")
TARGETS = len(INDEX_NAMES)


class Forecaster:
    """Wraps the trained GRU. Absent weights are a normal state, not an error."""

    def __init__(self, path: str = FORECAST_MODEL_PATH):
        self.path = Path(path)
        self.model = None
        self.mu = None
        self.sd = None
        self.history = 6
        self.metadata: dict = {}
        self._load()

    def _load(self) -> None:
        if not self.path.is_file():
            log.warning(f"no forecaster at {self.path} — forecasts disabled")
            return
        try:
            import torch

            blob = torch.load(self.path, map_location="cpu", weights_only=False)
            self.history = int(blob.get("history", 6))
            hidden = int(blob.get("hidden", 64))
            features = int(blob.get("features_per_step", 10))
            self.mu = np.asarray(blob["mu"], dtype="float32")
            self.sd = np.asarray(blob["sd"], dtype="float32")
            # Which indices the model earned the right to forecast, decided on
            # a validation period during training. Where it did not beat "no
            # change", persistence is served instead — leaf moisture responds
            # to recent rain and behaves close to a random walk at these lead
            # times, and for a random walk no-change is the optimal forecast.
            self.serve_model = blob.get(
                "serve_model", {name: True for name in INDEX_NAMES})

            import torch.nn as nn

            class IndexForecaster(nn.Module):
                def __init__(self):
                    super().__init__()
                    self.gru = nn.GRU(features, hidden, num_layers=1, batch_first=True)
                    self.head = nn.Sequential(
                        nn.Linear(hidden + 1, hidden), nn.ReLU(), nn.Dropout(0.1),
                        nn.Linear(hidden, TARGETS))

                def forward(self, x, horizon):
                    _, h = self.gru(x)
                    return x[:, -1, :TARGETS] + self.head(torch.cat([h[-1], horizon], dim=1))

            model = IndexForecaster()
            model.load_state_dict(blob["state_dict"])
            model.eval()
            self.model = model

            side = self.path.with_suffix(".json")
            if side.is_file():
                self.metadata = json.loads(side.read_text())
            log.info(f"forecaster loaded from {self.path}")
        except Exception as exc:  # noqa: BLE001
            log.error(f"forecaster failed to load: {type(exc).__name__}: {exc}")
            self.model = None

    @property
    def available(self) -> bool:
        return self.model is not None

    def _window(self, observations: list[dict]) -> tuple[np.ndarray, int] | None:
        """Builds the model's input from the most recent observations."""
        rows = []
        for obs in observations:
            try:
                y, m, d = (int(v) for v in str(obs["date"])[:10].split("-"))
                ordinal = date(y, m, d).toordinal()
                values = [float(obs[k]) for k in INDEX_NAMES] + [
                    float(obs.get(k, 0.0)) for k in BAND_NAMES
                ]
            except (KeyError, ValueError, TypeError):
                continue
            if all(np.isfinite(values)):
                rows.append((ordinal, values))
        if len(rows) < self.history:
            return None
        rows.sort(key=lambda t: t[0])
        rows = rows[-self.history :]

        steps = []
        prev = rows[0][0]
        for ordinal, values in rows:
            angle = 2.0 * np.pi * ((ordinal % 365.25) / 365.25)
            steps.append(values + [float(ordinal - prev), float(np.sin(angle)),
                                   float(np.cos(angle))])
            prev = ordinal
        return np.asarray(steps, dtype="float32"), rows[-1][0]

    @staticmethod
    def _slopes(window: np.ndarray) -> dict:
        """Observed change per 10 days across the window, per index."""
        # Channel order matches the training features: indices, bands, then dt.
        dt = np.cumsum(window[:, len(INDEX_NAMES) + len(BAND_NAMES)])
        out = {}
        for i, name in enumerate(INDEX_NAMES):
            if dt[-1] - dt[0] <= 0:
                out[name] = 0.0
            else:
                out[name] = round(float(np.polyfit(dt, window[:, i], 1)[0] * 10.0), 4)
        return out

    def forecast(self, observations: list[dict], horizons=(10, 20, 30)) -> dict | None:
        """Predicted indices at each lead time, with the baseline alongside.

        Persistence is returned next to every prediction on purpose. It is the
        honest reference — vegetation changes slowly, so "the same as today" is
        hard to beat, and a reader should be able to see how much the model is
        actually adding.
        """
        if not self.available:
            return None
        built = self._window(observations)
        if built is None:
            return None
        window, last_ordinal = built

        import torch

        normed = (window - self.mu) / self.sd
        # The first channels feed the residual connection and must stay in
        # native units, exactly as in training.
        normed[:, :TARGETS] = window[:, :TARGETS]
        x = torch.tensor(normed).unsqueeze(0)

        latest = {name: round(float(window[-1][i]), 4) for i, name in enumerate(INDEX_NAMES)}

        out = []
        with torch.no_grad():
            for lead in horizons:
                h = torch.tensor([[float(lead) / 30.0]], dtype=torch.float32)
                pred = self.model(x, h).numpy()[0]
                point = {
                    "horizon_days": int(lead),
                    "date": (date.fromordinal(last_ordinal) + timedelta(days=int(lead))).isoformat(),
                }
                for i, name in enumerate(INDEX_NAMES):
                    if self.serve_model.get(name, True):
                        point[name] = round(float(np.clip(pred[i], -1.0, 1.0)), 4)
                    else:
                        point[name] = latest[name]
                out.append(point)
        return {
            "from_date": date.fromordinal(last_ordinal).isoformat(),
            "observations_used": int(self.history),
            "latest": latest,
            "persistence": latest,
            "forecast": out,
            "model_version": self.metadata.get("trained_at", "unknown"),
            "skill_vs_persistence": self.metadata.get("skill_vs_persistence"),
            "served_by": {name: ("model" if self.serve_model.get(name, True) else "persistence")
                          for name in INDEX_NAMES},
            # Slope of each index across the observation window, per 10 days.
            # The early warning reads these rather than the forecast: the claim
            # is that moisture *has already* turned before greenness, which is
            # a measurement, not a prediction.
            "recent_slope": self._slopes(window),
        }


def days_until_threshold(forecast: dict, threshold: float) -> int | None:
    """When the forecast NDVI crosses the insured threshold, if it does.

    Linear interpolation between horizons — the model is sampled at three lead
    times, and pretending to a finer resolution than that would be false
    precision.
    """
    if not forecast:
        return None
    points = [(0, forecast["latest"]["ndvi"])] + [
        (f["horizon_days"], f["ndvi"]) for f in forecast["forecast"]
    ]
    for (d0, v0), (d1, v1) in zip(points, points[1:]):
        if v0 > threshold >= v1:
            if v0 == v1:
                return int(d1)
            return int(round(d0 + (v0 - threshold) / (v0 - v1) * (d1 - d0)))
    return None


forecaster = Forecaster()
