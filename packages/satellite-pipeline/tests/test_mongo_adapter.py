"""MongoAdapter contract tests.

Skipped unless TEST_MONGODB_URI points at a throwaway database — the default
suite must stay runnable with no services up:

    TEST_MONGODB_URI=mongodb://localhost:27017 \
      .venv/bin/python -m pytest tests/test_mongo_adapter.py

These assert the same behaviours the in-memory adapter is held to, so the two
backends cannot drift apart silently.
"""

import os

import pytest

TEST_MONGODB_URI = os.getenv("TEST_MONGODB_URI", "").strip()

pytestmark = pytest.mark.skipif(not TEST_MONGODB_URI, reason="TEST_MONGODB_URI not set")

TEST_DB_NAME = "cropiq_test"


def _geometry(lon: float = 79.2, lat: float = 21.2) -> dict:
    return {
        "type": "Polygon",
        "coordinates": [
            [
                [lon, lat],
                [lon + 0.002, lat],
                [lon + 0.002, lat + 0.0015],
                [lon, lat + 0.0015],
                [lon, lat],
            ]
        ],
    }


def _field(field_id: str, scenario: str = "healthy") -> dict:
    return {
        "field_id": field_id,
        "name": f"Plot {field_id}",
        "crop": "wheat",
        "geometry": _geometry(),
        "bbox": [79.2, 21.2, 79.202, 21.2015],
        "area_ha": 3.4,
        "planting_date": "2026-03-01",
        "owner_pk": None,
        "scenario": scenario,
    }


def _observation(field_id: str, date: str, ndvi_mean: float = 0.5) -> dict:
    stats = {"mean": ndvi_mean, "std": 0.03, "min": 0.4, "max": 0.6, "median": ndvi_mean}
    return {
        "field_id": field_id,
        "date": date,
        "ndvi": stats,
        "evi": dict(stats),
        "ndmi": dict(stats),
        "bands": {"red": 0.1, "green": 0.12, "blue": 0.06, "nir": 0.3, "swir": 0.2},
        "cloud_cover_pct": 4.2,
        "pixel_count": 340,
        "scene_id": f"TEST_{field_id}_{date}",
        "source": "stub",
        "anomaly_z": -0.4,
        "stale": False,
        "low_confidence": False,
    }


@pytest.fixture()
def adapter():
    """An empty database with the real indexes, dropped after each test."""
    os.environ["MONGODB_URI"] = TEST_MONGODB_URI
    os.environ["MONGODB_DB"] = TEST_DB_NAME
    os.environ["STORAGE_BACKEND"] = "mongo"

    import app.mongo as mongo

    mongo.get_client.cache_clear()  # a previous module's URI must not leak in
    client = mongo.get_client()
    client.drop_database(TEST_DB_NAME)
    mongo.ensure_indexes()

    from app.storage import MongoAdapter

    yield MongoAdapter()

    client.drop_database(TEST_DB_NAME)


def test_put_and_get_field_roundtrips(adapter):
    adapter.put_field(_field("FARM-101", scenario="drought"))
    stored = adapter.get_field("FARM-101")
    assert stored is not None
    assert stored["field_id"] == "FARM-101"
    assert stored["name"] == "Plot FARM-101"
    assert stored["scenario"] == "drought"
    assert stored["geometry"]["type"] == "Polygon"
    assert stored["bbox"] == [79.2, 21.2, 79.202, 21.2015]
    # _id is an implementation detail of the adapter, not part of the contract.
    assert "_id" not in stored


def test_get_unknown_field_is_none(adapter):
    assert adapter.get_field("NOPE") is None


def test_put_field_is_an_upsert(adapter):
    adapter.put_field(_field("FARM-102"))
    updated = _field("FARM-102")
    updated["name"] = "Renamed"
    updated["owner_pk"] = "mn_addr_test"
    adapter.put_field(updated)

    assert len(adapter.list_fields()) == 1
    stored = adapter.get_field("FARM-102")
    assert stored["name"] == "Renamed"
    assert stored["owner_pk"] == "mn_addr_test"


def test_observations_upsert_by_date(adapter):
    adapter.put_field(_field("FARM-103"))
    adapter.put_observation("FARM-103", _observation("FARM-103", "2026-05-01", 0.5))
    adapter.put_observation("FARM-103", _observation("FARM-103", "2026-05-01", 0.2))

    series = adapter.get_timeseries("FARM-103")
    assert len(series) == 1
    assert series[0]["ndvi"]["mean"] == 0.2
    assert "_id" not in series[0]


def test_timeseries_is_ordered_and_windowed(adapter):
    adapter.put_field(_field("FARM-104"))
    for date in ("2026-05-11", "2026-05-01", "2026-05-21"):
        adapter.put_observation("FARM-104", _observation("FARM-104", date))

    dates = [o["date"] for o in adapter.get_timeseries("FARM-104")]
    assert dates == ["2026-05-01", "2026-05-11", "2026-05-21"]

    windowed = adapter.get_timeseries("FARM-104", start="2026-05-05", end="2026-05-15")
    assert [o["date"] for o in windowed] == ["2026-05-11"]


def test_timeseries_spans_a_year_boundary(adapter):
    """Dates are stored as strings; lexicographic order must stay chronological."""
    adapter.put_field(_field("FARM-107"))
    for date in ("2026-12-28", "2027-01-03", "2026-09-09"):
        adapter.put_observation("FARM-107", _observation("FARM-107", date))

    assert [o["date"] for o in adapter.get_timeseries("FARM-107")] == [
        "2026-09-09",
        "2026-12-28",
        "2027-01-03",
    ]
    assert adapter.get_latest_observation("FARM-107")["date"] == "2027-01-03"


def test_latest_observation_is_the_newest_not_the_last_written(adapter):
    adapter.put_field(_field("FARM-105"))
    adapter.put_observation("FARM-105", _observation("FARM-105", "2026-05-20", 0.3))
    # Written second, but earlier in the season.
    adapter.put_observation("FARM-105", _observation("FARM-105", "2026-05-02", 0.7))

    latest = adapter.get_latest_observation("FARM-105")
    assert latest["date"] == "2026-05-20"


def test_delete_field_takes_its_observations_with_it(adapter):
    """Mongo has no cascade, so the adapter has to do it — and be seen to."""
    adapter.put_field(_field("FARM-106"))
    adapter.put_observation("FARM-106", _observation("FARM-106", "2026-05-01"))

    assert adapter.delete_field("FARM-106") is True
    assert adapter.get_field("FARM-106") is None
    assert adapter.get_timeseries("FARM-106") == []


def test_delete_unknown_field_returns_false(adapter):
    assert adapter.delete_field("NOPE") is False


def test_deleting_one_field_leaves_anothers_observations_alone(adapter):
    adapter.put_field(_field("FARM-108"))
    adapter.put_field(_field("FARM-109"))
    adapter.put_observation("FARM-108", _observation("FARM-108", "2026-05-01"))
    adapter.put_observation("FARM-109", _observation("FARM-109", "2026-05-01"))

    adapter.delete_field("FARM-108")
    assert len(adapter.get_timeseries("FARM-109")) == 1


def test_field_ids_are_monotonic_across_deletes(adapter):
    """A retired id may already be bound to a deed commitment on the ledger."""
    first = adapter.next_field_id()
    adapter.put_field({**_field(first), "field_id": first})
    assert adapter.delete_field(first) is True

    second = adapter.next_field_id()
    assert second != first
    assert int(second.rsplit("-", 1)[-1]) > int(first.rsplit("-", 1)[-1])


def test_seeded_ids_push_the_counter_past_them(adapter):
    """Seeds are written with explicit ids; the next allocation must clear them."""
    adapter.put_field(_field("FARM-005"))
    allocated = adapter.next_field_id()
    assert int(allocated.rsplit("-", 1)[-1]) > 5


def test_ids_are_unique_under_concurrent_allocation(adapter):
    """$inc is atomic; a read-then-write counter would hand out duplicates."""
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=8) as pool:
        ids = list(pool.map(lambda _: adapter.next_field_id(), range(40)))

    assert len(set(ids)) == 40


def test_geometry_is_queryable_spatially(adapter):
    """Boundaries are stored as real GeoJSON under a 2dsphere index, so a
    'which fields are in this region' question is one query rather than a
    scan-and-filter in Python."""
    adapter.put_field(_field("FARM-110"))
    inside = adapter._db.fields.count_documents(
        {
            "geometry": {
                "$geoIntersects": {
                    "$geometry": {
                        "type": "Point",
                        "coordinates": [79.201, 21.2007],
                    }
                }
            }
        }
    )
    assert inside == 1
