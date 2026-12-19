import os
import tempfile

os.environ["MODEL_PATH"] = os.path.join(tempfile.mkdtemp(prefix="ml-test-"), "model.json")
os.environ["SATELLITE_API"] = "http://127.0.0.1:1"  # unreachable → slope fallback path

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

client = TestClient(app)

HEALTHY = {
    "field_id": "FARM-003",
    "indices": {
        "ndvi": {"mean": 0.7, "std": 0.05},
        "evi": {"mean": 0.5},
        "ndmi": {"mean": 0.3, "min": 0.1},
        "ndvi_slope": 0.001,
        "doy": 180,
    },
    "weather": {"rainfall_anomaly": 0.0, "temp_stress_days": 0, "soil_moisture": 0.5},
    "crop": "wheat",
}

STRESSED = {
    "field_id": "FARM-001",
    "indices": {
        "ndvi": {"mean": 0.15, "std": 0.02},
        "evi": {"mean": 0.12},
        "ndmi": {"mean": -0.15, "min": -0.25},
        "ndvi_slope": -0.015,
        "ndvi_anomaly": -4.6,
        "doy": 200,
    },
    "weather": {"rainfall_anomaly": 0.4, "temp_stress_days": 12, "soil_moisture": 0.15},
    "crop": "wheat",
}


def test_health():
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["model_loaded"] is True


def test_model_info_provenance():
    data = client.get("/model/info").json()
    assert data["r2_score"] > 0.80
    assert data["rmse"] < 10.0
    assert data["training_data_source"] == "synthetic"  # honest provenance
    assert data["features"][0] == "ndvi_mean"
    assert "ndvi_mean" in data["feature_importance"]


def test_predict_normal():
    resp = client.post("/predict", json=HEALTHY)
    assert resp.status_code == 200
    data = resp.json()
    assert 0 <= data["yield_impact_pct"] <= 100
    assert data["yield_impact_pct"] < 20
    assert data["contributing_factors"] == ["within_normal_range"]
    assert data["hazards"] == []


def test_predict_stressed():
    data = client.post("/predict", json=STRESSED).json()
    assert data["yield_impact_pct"] > 25
    types = {h["type"] for h in data["hazards"]}
    assert "drought" in types
    assert "water_stress" in types
    assert "ndvi_decline_30d" in data["contributing_factors"]
    assert len(data["contributing_factors"]) <= 4


def test_ci_widens_on_low_confidence():
    normal = client.post("/predict", json=STRESSED).json()
    low_conf = client.post("/predict", json={**STRESSED, "low_confidence": True}).json()
    width = lambda d: d["confidence_interval"][1] - d["confidence_interval"][0]  # noqa: E731
    assert width(low_conf) > width(normal)
    assert low_conf["low_confidence"] is True


def test_unknown_crop_fallback():
    data = client.post("/predict", json={**HEALTHY, "crop": "durian"}).json()
    assert any("wheat thresholds" in w for w in data["warnings"])


def test_train_endpoint_disabled():
    resp = client.post("/train", json={"samples": []})
    assert resp.status_code == 403
