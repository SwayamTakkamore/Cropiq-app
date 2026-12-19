"""Regenerate the synthetic seed model and persist it with metadata.

Usage: python -m training.seed_data
The real-data path is POST /train (guarded by ENABLE_TRAIN_ENDPOINT) once
labelled yields exist — see doc 02 §5 for the synthetic→mixed→real ladder.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.model import YieldPredictor  # noqa: E402

if __name__ == "__main__":
    predictor = YieldPredictor()
    meta = predictor.metadata
    print(f"Model {meta['model_version']}: R²={meta['r2_score']} RMSE={meta['rmse']} → {predictor.model_path}")
