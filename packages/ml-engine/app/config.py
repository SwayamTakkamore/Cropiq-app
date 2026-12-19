import json
import os
from pathlib import Path

DEFAULTS = {
    "ndvi_thresholds": {
        "wheat": 0.3,
        "rice": 0.35,
        "sugarcane": 0.4,
        "maize": 0.35,
        "cotton": 0.3,
        "soybean": 0.35,
    },
    "anomaly_z_threshold": 2.0,
    "alert_yield_impact_high": 30,
    "alert_yield_impact_critical": 50,
}

def _repo_root_candidate() -> str:
    parents = Path(__file__).resolve().parents
    return str(parents[3] / "config" / "thresholds.json") if len(parents) > 3 else ""


_CANDIDATES = [
    os.getenv("CONFIG_PATH", ""),
    "/config/thresholds.json",
    _repo_root_candidate(),
]


def load_config() -> dict:
    config = dict(DEFAULTS)
    for candidate in _CANDIDATES:
        if candidate and Path(candidate).is_file():
            with open(candidate) as fh:
                config.update(json.load(fh))
            break
    return config


CONFIG = load_config()

MODEL_PATH = os.getenv("MODEL_PATH", str(Path(__file__).resolve().parents[1] / "models" / "model.json"))
DEFAULT_CROP = os.getenv("DEFAULT_CROP", "wheat")
SYNTHETIC_TRAIN_SIZE = int(os.getenv("SYNTHETIC_TRAIN_SIZE", "5000"))
CONFIDENCE_NOISE_STD = float(os.getenv("CONFIDENCE_NOISE_STD", "5.0"))
RETRAIN_MIN_SAMPLES = int(os.getenv("RETRAIN_MIN_SAMPLES", "100"))
ENABLE_TRAIN_ENDPOINT = os.getenv("ENABLE_TRAIN_ENDPOINT", "false").lower() == "true"
SATELLITE_API = os.getenv("SATELLITE_API", "http://localhost:8001")
