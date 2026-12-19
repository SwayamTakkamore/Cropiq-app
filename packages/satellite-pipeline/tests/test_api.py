import os
import tempfile

os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="satpipe-test-")
os.environ["STUB_MODE"] = "true"
os.environ["INGEST_RATE_LIMIT_SECONDS"] = "3600"

from fastapi.testclient import TestClient  # noqa: E402

from app.config import INGEST_RATE_LIMIT_SECONDS
from app.main import app  # noqa: E402


def _client() -> TestClient:
    return TestClient(app)


def test_health():
    with _client() as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"


def test_fields_seeded_with_metadata():
    with _client() as client:
        resp = client.get("/fields")
        assert resp.status_code == 200
        fields = resp.json()
        assert len(fields) >= 5
        north = next(f for f in fields if f["field_id"] == "FARM-001")
        assert north["name"] == "North Plot"
        assert north["crop"] == "wheat"
        assert north["area_ha"] >= 0.1
        assert north["latest_ndvi"] is not None
        assert north["last_updated"] is not None


def test_drought_field_below_threshold():
    with _client() as client:
        latest = client.get("/latest/FARM-001").json()
        assert latest["ndvi"]["mean"] < 0.30  # the claimable event
        assert latest["anomaly_z"] < -2.0  # flagged anomaly


def test_ndmi_leads_ndvi():
    """The predictive story: NDMI crosses −0.10 before NDVI crosses 0.30."""
    with _client() as client:
        series = client.get("/timeseries/FARM-001").json()
        ndmi_cross = next((p["date"] for p in series if p["ndmi_mean"] < -0.10), None)
        ndvi_cross = next((p["date"] for p in series if p["ndvi_mean"] < 0.30), None)
        assert ndmi_cross is not None and ndvi_cross is not None
        assert ndmi_cross < ndvi_cross


def test_small_field_low_confidence():
    with _client() as client:
        latest = client.get("/latest/FARM-005").json()
        assert latest["pixel_count"] < 100
        assert latest["low_confidence"] is True


def test_timeseries_ascending():
    with _client() as client:
        series = client.get("/timeseries/FARM-003").json()
        dates = [p["date"] for p in series]
        assert dates == sorted(dates)
        assert len(series) >= 10


def test_timeseries_unknown_field_404():
    with _client() as client:
        assert client.get("/timeseries/FAKE").status_code == 404


def test_ingest_then_rate_limited():
    with _client() as client:
        first = client.post("/ingest", json={"field_id": "FARM-002"})
        assert first.status_code == 200
        second = client.post("/ingest", json={"field_id": "FARM-002"})
        assert second.status_code == 429
        # There is no cap on attempts, only a wait, so the refusal has to say
        # how long is left — the button counts it down rather than just
        # failing.
        assert "check again in" in second.json()["detail"].lower()
        retry_after = int(second.headers["Retry-After"])
        assert 0 < retry_after <= INGEST_RATE_LIMIT_SECONDS


def test_register_field_valid():
    with _client() as client:
        resp = client.post(
            "/fields",
            json={
                "name": "New Paddock",
                "crop": "wheat",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[79.2, 21.2], [79.202, 21.2], [79.202, 21.2015], [79.2, 21.2015], [79.2, 21.2]]
                    ],
                },
                "planting_date": "2026-03-01",
            },
        )
        assert resp.status_code == 201
        assert resp.json()["area_ha"] > 0.1


def test_register_field_too_small():
    with _client() as client:
        resp = client.post(
            "/fields",
            json={
                "name": "Tiny",
                "crop": "wheat",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[79.3, 21.3], [79.3001, 21.3], [79.3001, 21.3001], [79.3, 21.3001], [79.3, 21.3]]
                    ],
                },
            },
        )
        assert resp.status_code == 422
        assert "minimum" in resp.json()["detail"]


def test_register_field_open_ring():
    with _client() as client:
        resp = client.post(
            "/fields",
            json={
                "name": "Broken",
                "crop": "wheat",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[79.4, 21.4], [79.402, 21.4], [79.402, 21.402], [79.4, 21.4009]]],
                },
            },
        )
        assert resp.status_code == 422


def test_delete_field_removes_it_and_its_history():
    with _client() as client:
        created = client.post(
            "/fields",
            json={
                "name": "Doomed Plot",
                "crop": "wheat",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[79.5, 21.5], [79.502, 21.5], [79.502, 21.5015], [79.5, 21.5015], [79.5, 21.5]]
                    ],
                },
            },
        )
        assert created.status_code == 201
        field_id = created.json()["field_id"]
        assert client.get(f"/timeseries/{field_id}").status_code == 200

        assert client.delete(f"/fields/{field_id}").status_code == 204
        # The field and every observation of it are gone.
        assert client.get(f"/latest/{field_id}").status_code == 404
        assert client.get(f"/timeseries/{field_id}").status_code == 404
        assert all(f["field_id"] != field_id for f in client.get("/fields").json())


def test_delete_unknown_field_404():
    with _client() as client:
        assert client.delete("/fields/NOPE").status_code == 404


def test_deleted_field_id_is_never_reused():
    """A retired id may already be bound to a deed commitment on the ledger,
    so a later field must never inherit it."""
    geometry = {
        "type": "Polygon",
        "coordinates": [
            [[79.6, 21.6], [79.602, 21.6], [79.602, 21.6015], [79.6, 21.6015], [79.6, 21.6]]
        ],
    }
    with _client() as client:
        first = client.post("/fields", json={"name": "First", "crop": "wheat", "geometry": geometry})
        first_id = first.json()["field_id"]
        assert client.delete(f"/fields/{first_id}").status_code == 204

        second = client.post("/fields", json={"name": "Second", "crop": "wheat", "geometry": geometry})
        assert second.json()["field_id"] != first_id


def test_observations_witness_window():
    with _client() as client:
        resp = client.get("/observations/FARM-001", params={"window_days": 30})
        assert resp.status_code == 200
        obs = resp.json()
        assert len(obs) >= 2
        assert all("anomaly_z" in o and "scene_id" in o for o in obs)
