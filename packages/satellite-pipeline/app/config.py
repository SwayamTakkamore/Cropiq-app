import json
import os
from pathlib import Path

# Fallbacks mirror config/thresholds.json — the mounted file wins when present.
DEFAULTS = {
    "ndvi_thresholds": {
        "wheat": 0.3,
        "rice": 0.35,
        "sugarcane": 0.4,
        "maize": 0.35,
        "cotton": 0.3,
        "soybean": 0.35,
    },
    "max_cloud_cover_pct": 20,
    "composite_window_days": 10,
    "anomaly_z_threshold": 2.0,
    "min_pixel_count": 100,
    "min_field_area_ha": 0.1,
    "claim_min_observations": 2,
    "satellite_revisit_days": 5,
    "stale_after_days": 10,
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

STUB_MODE = os.getenv("STUB_MODE", "true").lower() != "false"
DATA_DIR = Path(os.getenv("DATA_DIR", str(Path(__file__).resolve().parents[1] / "data")))
STAC_API_URL = os.getenv("STAC_API_URL", "https://earth-search.aws.element84.com/v1")
# How long a farmer waits between manual checks. Unlimited attempts, 30
# minutes apart — the satellite only passes every five days, so anything
# faster spends a STAC call to return the same observation.
INGEST_RATE_LIMIT_SECONDS = int(os.getenv("INGEST_RATE_LIMIT_SECONDS", "1800"))

# An uploaded 7/12 extract. The portal issues them at a few hundred KB; the
# ceiling is only there so a large upload cannot be used to exhaust memory.
MAX_DOCUMENT_BYTES = int(os.getenv("MAX_DOCUMENT_BYTES", str(10 * 1024 * 1024)))

# How closely the holder printed on the extract must match the account name.
# Measured on the specimens: the same person across scripts scores 0.93-1.0,
# two different people sharing a surname score 0.65, so the gap is wide and
# the threshold sits in it. Below this the upload is not rejected outright —
# it goes to manual review, because a genuine name can be spelled many ways.
NAME_MATCH_THRESHOLD = float(os.getenv("NAME_MATCH_THRESHOLD", "0.80"))
