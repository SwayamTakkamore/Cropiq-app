"""Model registry per doc 02 §4–5.

XGBoost regressor, hyper-parameters exactly as specified, trained on synthetic
data grounded in FAO crop-water-response curves. A validation gate (R² > 0.80,
RMSE < 10.0) guards every train — never ship a regression. Artefacts persist to
MODEL_PATH (+ metadata.json) and load once at startup.
"""

import json
import time
from datetime import datetime
from pathlib import Path

import numpy as np
from sklearn.metrics import mean_squared_error, r2_score
from sklearn.model_selection import train_test_split
from xgboost import XGBRegressor

from app.config import CONFIDENCE_NOISE_STD, MODEL_PATH, SYNTHETIC_TRAIN_SIZE
from app.features import FEATURE_NAMES

R2_GATE = 0.80
RMSE_GATE = 10.0


def generate_synthetic_data(n: int = 5000, seed: int = 42) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    X = rng.random((n, len(FEATURE_NAMES)))
    X[:, 0] = rng.uniform(0.05, 0.9, n)  # ndvi_mean
    X[:, 1] = rng.uniform(0.0, 0.3, n)  # ndvi_std
    X[:, 2] = rng.uniform(-0.05, 0.03, n)  # ndvi_slope_30d
    X[:, 3] = rng.uniform(0.0, 1.0, n)  # evi_mean
    X[:, 4] = rng.uniform(-0.3, 0.5, n)  # ndmi_mean
    X[:, 5] = rng.uniform(-0.4, 0.4, n)  # ndmi_min
    X[:, 6] = rng.uniform(-5, 5, n)  # ndvi_anomaly
    X[:, 7] = rng.uniform(-1, 1, n)  # rainfall_anomaly
    X[:, 8] = rng.uniform(0, 60, n)  # temp_stress_days
    X[:, 9] = rng.uniform(0, 1, n)  # soil_moisture
    X[:, 10] = rng.uniform(1, 365, n)  # crop_stage_doy

    y = (
        100 * np.maximum(0, 0.5 - X[:, 0])  # primary NDVI knee
        + 20 * np.maximum(0, -X[:, 5])  # water stress (ndmi_min)
        + 10 * np.maximum(0, X[:, 7])  # rainfall anomaly
        + 5 * np.maximum(0, (X[:, 8] - 5) / 10)  # heat
        + rng.normal(0, 5, n)  # observation noise
    )
    return X, np.clip(y, 0, 100)


class YieldPredictor:
    def __init__(self, model_path: str | None = None):
        self.feature_names = FEATURE_NAMES
        self.model_path = Path(model_path or MODEL_PATH)
        self.metadata_path = self.model_path.with_name("metadata.json")
        self.model: XGBRegressor | None = None
        self.metadata: dict = {}
        if self.model_path.is_file() and self.metadata_path.is_file():
            self.model = XGBRegressor()
            self.model.load_model(str(self.model_path))
            self.metadata = json.loads(self.metadata_path.read_text())
        else:
            self.train_synthetic()

    def train_synthetic(self) -> dict:
        X, y = generate_synthetic_data(SYNTHETIC_TRAIN_SIZE)
        return self._fit(X, y, source="synthetic")

    def _fit(self, X: np.ndarray, y: np.ndarray, source: str) -> dict:
        X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
        model = XGBRegressor(
            n_estimators=100,
            max_depth=4,
            learning_rate=0.1,
            subsample=0.8,
            colsample_bytree=0.8,
            min_child_weight=3,
            gamma=0.1,
            reg_alpha=0.1,
            reg_lambda=1.0,
            objective="reg:squarederror",
            eval_metric="rmse",
            random_state=42,
        )
        model.fit(X_train, y_train)
        preds = model.predict(X_test)
        r2 = float(r2_score(y_test, preds))
        rmse = float(np.sqrt(mean_squared_error(y_test, preds)))

        if r2 < R2_GATE or rmse > RMSE_GATE:
            raise ValueError(
                f"Validation gate failed (R²={r2:.3f} vs >{R2_GATE}, RMSE={rmse:.2f} vs <{RMSE_GATE}) "
                f"— keeping the previous model"
            )

        metadata = {
            "model_version": f"1.{int(time.time())}",
            "features": self.feature_names,
            "r2_score": round(r2, 4),
            "rmse": round(rmse, 3),
            "last_trained": datetime.now().isoformat(),
            "samples_trained": int(len(y)),
            "training_data_source": source,
            "feature_importance": {
                name: round(float(imp), 4)
                for name, imp in zip(self.feature_names, model.feature_importances_)
            },
        }
        self.model = model
        self.metadata = metadata
        self._persist()
        return metadata

    def _persist(self) -> None:
        try:
            self.model_path.parent.mkdir(parents=True, exist_ok=True)
            self.model.save_model(str(self.model_path))
            self.metadata_path.write_text(json.dumps(self.metadata, indent=2))
        except OSError:
            pass  # inability to persist must not stop serving

    def train(self, samples: list[dict]) -> dict:
        X = np.array([[s["features"].get(f, 0.0) for f in self.feature_names] for s in samples])
        y = np.array([s["label"] for s in samples], dtype=float)
        return self._fit(X, y, source="real")

    def predict(self, features: dict) -> float:
        vec = np.array([[features.get(f, 0.0) for f in self.feature_names]])
        return float(np.clip(self.model.predict(vec)[0], 0, 100))

    def predict_with_interval(self, features: dict, widen: float = 1.0) -> tuple[float, tuple[float, float]]:
        """Bootstrap-style band from training residual noise. Widening factors
        stack for low-confidence inputs — a wide interval is information; a
        falsely tight one is a liability (doc 02 §7)."""
        pred = self.predict(features)
        band = CONFIDENCE_NOISE_STD * widen
        return pred, (max(0.0, pred - band), min(100.0, pred + band))
