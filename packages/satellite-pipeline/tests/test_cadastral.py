"""Cadastral layer: survey-number parsing, holes in parcels, one-plot-one-field.

The parts that need no database run always. The query and uniqueness tests
need TEST_MONGODB_URI, matching test_mongo_adapter.py — the default suite has
to stay runnable with nothing up.
"""

import os
import re
import sys
from pathlib import Path

import pytest

from app.cadastral import normalise_survey_no
from app.geometry import polygon_area_ha, polygon_bbox, validate_polygon
from app.storage import DuplicatePlotError, InMemoryAdapter

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

TEST_MONGODB_URI = os.getenv("TEST_MONGODB_URI", "").strip()


# ── survey numbers as farmers type them ────────────────────────────────────


@pytest.mark.parametrize(
    "typed,expected",
    [
        ("33", "33"),
        ("  33  ", "33"),
        ("84/1", "84/1"),
        # A 7/12 extract is printed with spaces around the subdivision mark
        # more often than not.
        ("84 / 1", "84/1"),
        ("84-1", "84/1"),
        # Devanagari digits, straight off the extract.
        ("८४", "84"),
        ("८४/१", "84/1"),
        ("", ""),
    ],
)
def test_normalise_survey_no(typed, expected):
    assert normalise_survey_no(typed) == expected


# ── parcels with holes ─────────────────────────────────────────────────────


def _ring(lon, lat, size):
    return [
        [lon, lat],
        [lon + size, lat],
        [lon + size, lat + size],
        [lon, lat + size],
        [lon, lat],
    ]


def test_polygon_with_a_hole_is_accepted():
    """Real parcels have wells and buildings inside them. 0.4% of the Umred
    plots carry an interior ring, and rejecting them would exclude those
    farmers entirely."""
    geometry = {
        "type": "Polygon",
        "coordinates": [_ring(79.2, 21.2, 0.01), _ring(79.203, 21.203, 0.002)],
    }
    rings = validate_polygon(geometry)
    assert len(rings) == 2


def test_hole_is_subtracted_from_the_insured_area():
    outer = {"type": "Polygon", "coordinates": [_ring(79.2, 21.2, 0.01)]}
    holed = {
        "type": "Polygon",
        "coordinates": [_ring(79.2, 21.2, 0.01), _ring(79.203, 21.203, 0.002)],
    }
    solid_area = polygon_area_ha(validate_polygon(outer))
    holed_area = polygon_area_ha(validate_polygon(holed))

    assert holed_area < solid_area
    # The hole is 0.002° square against a 0.01° square: 4% of the area.
    assert holed_area == pytest.approx(solid_area * 0.96, rel=0.01)


def test_bbox_ignores_holes():
    holed = {
        "type": "Polygon",
        "coordinates": [_ring(79.2, 21.2, 0.01), _ring(79.203, 21.203, 0.002)],
    }
    assert polygon_bbox(validate_polygon(holed)) == pytest.approx([79.2, 21.2, 79.21, 21.21])


def test_multipolygon_parcel_uses_its_largest_part():
    """Five Umred parcels are genuinely in two pieces — land split by a road
    or a watercourse. Area and bbox must describe the main body, not average
    two separated places into a boundary covering neither."""
    big = _ring(79.2, 21.2, 0.01)
    small = _ring(79.3, 21.3, 0.002)
    rings = validate_polygon({"type": "MultiPolygon", "coordinates": [[small], [big]]})

    assert rings == [big]
    assert polygon_bbox(rings) == pytest.approx([79.2, 21.2, 79.21, 21.21])


def test_multipolygon_validates_every_part():
    good = _ring(79.2, 21.2, 0.01)
    with pytest.raises(ValueError, match="closed"):
        validate_polygon({
            "type": "MultiPolygon",
            "coordinates": [[good], [[[0, 0], [1, 0], [1, 1], [0, 1]]]],
        })


def test_empty_multipolygon_rejected():
    with pytest.raises(ValueError, match="at least one polygon"):
        validate_polygon({"type": "MultiPolygon", "coordinates": []})


def test_unclosed_ring_still_rejected():
    """Accepting holes must not have loosened the ring checks themselves."""
    with pytest.raises(ValueError, match="closed"):
        validate_polygon(
            {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1]]]}
        )


def test_unclosed_interior_ring_rejected():
    with pytest.raises(ValueError, match="closed"):
        validate_polygon(
            {
                "type": "Polygon",
                "coordinates": [_ring(79.2, 21.2, 0.01), [[0, 0], [1, 0], [1, 1], [0, 1]]],
            }
        )


# ── one parcel, one field ──────────────────────────────────────────────────


def _field(field_id: str, plot_id: str | None) -> dict:
    field = {
        "field_id": field_id,
        "name": field_id,
        "crop": "wheat",
        "geometry": {"type": "Polygon", "coordinates": [_ring(79.2, 21.2, 0.002)]},
        "bbox": [79.2, 21.2, 79.202, 21.202],
        "area_ha": 4.0,
        "planting_date": None,
        "owner_pk": None,
        "scenario": "healthy",
    }
    if plot_id:
        field["cadastral"] = {"plot_id": plot_id, "survey_no": "33", "village_code": "V1"}
    return field


def test_two_fields_cannot_share_a_parcel():
    """The fraud this exists to stop: two farmers insuring survey number 33 of
    the same village."""
    store = InMemoryAdapter()
    store.put_field(_field("FARM-001", "V1_7"))

    with pytest.raises(DuplicatePlotError):
        store.put_field(_field("FARM-002", "V1_7"))


def test_re_saving_the_same_field_is_not_a_duplicate():
    store = InMemoryAdapter()
    store.put_field(_field("FARM-001", "V1_7"))
    store.put_field(_field("FARM-001", "V1_7"))  # an update, not a second claim
    assert len(store.list_fields()) == 1


def test_fields_without_a_parcel_do_not_collide():
    """Registration by coordinates has no plot id. Every such field would
    share the same missing value, so they must not be compared."""
    store = InMemoryAdapter()
    store.put_field(_field("FARM-001", None))
    store.put_field(_field("FARM-002", None))
    assert len(store.list_fields()) == 2


def test_field_by_plot_finds_the_owner():
    store = InMemoryAdapter()
    store.put_field(_field("FARM-001", "V1_7"))
    assert store.field_by_plot("V1_7")["field_id"] == "FARM-001"
    assert store.field_by_plot("V1_8") is None


# ── transliteration, which is how anyone finds a village ───────────────────


@pytest.mark.parametrize(
    "devanagari,typed",
    [
        ("उमरेड", "umred"),
        ("नागपूर", "nagpur"),
        ("पाचगाव", "pachgaon"),
        ("खापरी (राजा)", "khapri"),
        ("मांगली", "mangli"),
        ("उंदरी", "undri"),
        ("सालईमेंढा", "salaimendha"),
        ("हिवरा", "hivra"),
    ],
)
def test_village_names_match_what_people_type(devanagari, typed):
    """Schwa deletion is the whole point: उमरेड transliterates literally as
    "umared", which nobody types and no substring search recovers."""
    from devanagari import normalise_query, search_keys

    key = normalise_query(typed)
    keys = search_keys(devanagari)
    assert any(key in k or k in key for k in keys), f"{typed} did not match {keys}"


def test_display_name_is_readable():
    from devanagari import display_name

    assert display_name("उमरेड") == "Umred"
    assert display_name("नागपूर") == "Nagpur"
    # Bracketed qualifiers distinguish two villages of the same name and must
    # survive.
    assert display_name("खापरी (राजा)") == "Khapri (Raja)"


# ── queries against a real MongoDB ─────────────────────────────────────────

pytestmark_db = pytest.mark.skipif(not TEST_MONGODB_URI, reason="TEST_MONGODB_URI not set")


@pytestmark_db
def test_cadastral_queries_round_trip(monkeypatch):
    from pymongo import MongoClient

    monkeypatch.setenv("MONGODB_URI", TEST_MONGODB_URI)
    monkeypatch.setenv("MONGODB_DB", "cropiq_test_cadastral")
    monkeypatch.setenv("STORAGE_BACKEND", "mongo")

    from app import cadastral, mongo

    mongo.get_client.cache_clear()
    client = MongoClient(TEST_MONGODB_URI)
    client.drop_database("cropiq_test_cadastral")
    db = client["cropiq_test_cadastral"]

    db.cadastral_plots.create_index([("geometry", "2dsphere")])
    db.cadastral_plots.insert_one(
        {
            "_id": "V1_7",
            "survey_no": "84/1",
            "village_code": "V1",
            "village_name": "पाचगाव",
            "village_name_en": "Pachgaon",
            "taluka_name": "उमरेड",
            "area_ha": 1.5,
            "geometry": {"type": "Polygon", "coordinates": [_ring(79.2, 21.2, 0.002)]},
            "centroid": {"type": "Point", "coordinates": [79.201, 21.201]},
        }
    )
    db.cadastral_villages.insert_one(
        {
            "_id": "V1",
            "name": "पाचगाव",
            "name_en": "Pachgaon",
            "search_keys": ["pachgaon"],
            "plot_count": 1,
            "centroid": {"type": "Point", "coordinates": [79.201, 21.201]},
        }
    )

    try:
        # A typed survey number with spaces still resolves.
        found = cadastral.lookup_plot("V1", "84 / 1")
        assert found and found["properties"]["survey_no"] == "84/1"

        # A number that is not in this village is a miss, not a wrong plot.
        assert cadastral.lookup_plot("V1", "999") is None

        # Clicking inside the parcel selects it; outside selects nothing.
        assert cadastral.plot_at_point(79.201, 21.201)["id"] == "V1_7"
        assert cadastral.plot_at_point(79.5, 21.5) is None

        assert len(cadastral.plots_in_village("V1")["features"]) == 1
        assert len(cadastral.plots_in_bbox(79.19, 21.19, 79.21, 21.21)["features"]) == 1
        assert cadastral.plots_in_bbox(70.0, 10.0, 70.1, 10.1)["features"] == []

        assert [v["name_en"] for v in cadastral.search_villages("pachgaon")] == ["Pachgaon"]
        assert cadastral.survey_numbers("V1") == ["84/1"]
    finally:
        client.drop_database("cropiq_test_cadastral")
        client.close()
        mongo.get_client.cache_clear()


@pytestmark_db
def test_survey_numbers_sort_numerically(monkeypatch):
    """"9" belongs before "10", and "84/2" after "84/1". String order gets
    both wrong, and a farmer scanning the list would not find their number."""
    from pymongo import MongoClient

    monkeypatch.setenv("MONGODB_URI", TEST_MONGODB_URI)
    monkeypatch.setenv("MONGODB_DB", "cropiq_test_cadastral2")
    monkeypatch.setenv("STORAGE_BACKEND", "mongo")

    from app import cadastral, mongo

    mongo.get_client.cache_clear()
    client = MongoClient(TEST_MONGODB_URI)
    client.drop_database("cropiq_test_cadastral2")
    db = client["cropiq_test_cadastral2"]
    db.cadastral_plots.insert_many(
        [
            {"_id": f"V1_{n}", "village_code": "V1", "survey_no": n}
            for n in ["10", "9", "84/2", "84/1", "2"]
        ]
    )
    try:
        assert cadastral.survey_numbers("V1") == ["2", "9", "10", "84/1", "84/2"]
    finally:
        client.drop_database("cropiq_test_cadastral2")
        client.close()
        mongo.get_client.cache_clear()


# ── the uploaded 7/12 extract ──────────────────────────────────────────────

SPECIMENS = Path(__file__).resolve().parents[3] / "samples" / "712"


def _a_specimen():
    """Any generated specimen, with what it says about itself.

    Which parcels the generator picks changes every time it is re-run, so
    naming one file here guarantees a test that quietly skips itself later.
    """
    from app.sevenTwelve import parse_extract

    for path in sorted(SPECIMENS.glob("*.pdf")):
        record = parse_extract(path.read_bytes())
        if record.survey_no and record.village_name and record.owner_name:
            return path, record
    return None, None


@pytestmark_db
def test_an_uploaded_extract_resolves_to_its_parcel(monkeypatch):
    """The front door of the claim flow.

    A farmer uploads the document the state issued them and it has to come back
    as a specific parcel with a boundary. The boundary is read from the land
    record, never from the document, so this also pins that the response
    carries the record's geometry and area rather than anything the caller
    supplied.
    """
    from fastapi.testclient import TestClient
    from pymongo import MongoClient

    specimen, record = _a_specimen()
    if not specimen:
        pytest.skip("specimens not generated")

    monkeypatch.setenv("MONGODB_URI", TEST_MONGODB_URI)
    monkeypatch.setenv("MONGODB_DB", "cropiq_test_712")
    monkeypatch.setenv("STORAGE_BACKEND", "mongo")

    from app import mongo

    mongo.get_client.cache_clear()
    client = MongoClient(TEST_MONGODB_URI)
    client.drop_database("cropiq_test_712")
    db = client["cropiq_test_712"]
    # Seeded from what the specimen itself says, so this follows the generator.
    db.cadastral_plots.insert_one(
        {
            "_id": f"V1_{record.survey_no}",
            "survey_no": record.survey_no,
            "village_code": "V1",
            "village_name": record.village_name,
            "village_name_en": "Test Village",
            "area_ha": 1.086,
            "geometry": {"type": "Polygon", "coordinates": [_ring(79.03, 20.78, 0.002)]},
            "centroid": {"type": "Point", "coordinates": [79.03, 20.78]},
        }
    )
    db.cadastral_villages.insert_one(
        {"_id": "V1", "name": record.village_name, "name_en": "Test Village", "plot_count": 1}
    )

    try:
        from app.main import app

        api = TestClient(app)

        def upload(claimant: str = ""):
            with open(specimen, "rb") as fh:
                return api.post(
                    "/land-record/verify",
                    files={"document": (specimen.name, fh, "application/pdf")},
                    data={"claimant_name": claimant},
                )

        response = upload(record.owner_name)
        assert response.status_code == 200, response.text
        body = response.json()

        assert body["document"]["survey_no"] == record.survey_no
        assert body["document"]["village_name"] == record.village_name
        assert body["plot"]["properties"]["plot_id"] == f"V1_{record.survey_no}"
        # The area comes from the record, not the document.
        assert body["plot"]["properties"]["area_ha"] == 1.086
        assert body["plot"]["geometry"]["type"] == "Polygon"
        # The document is hashed, never stored.
        assert re.fullmatch(r"[0-9a-f]{64}", body["deed_commitment"])

        # The holder printed on the extract is the account holder.
        assert body["name_match"]["accepted"] is True

        # Somebody else holding the same document is not. Built from the real
        # holder's own surname, so this is the hardest realistic case rather
        # than a name that shares nothing.
        surname = record.owner_name.split()[-1]
        other = upload(f"सुरेश धोंडबा {surname}").json()["name_match"]
        assert other["accepted"] is False

        # No name given is not a failed match, it is no match attempted.
        assert upload().json()["name_match"] is None
    finally:
        client.drop_database("cropiq_test_712")
        client.close()
        mongo.get_client.cache_clear()


@pytestmark_db
def test_an_extract_for_land_we_do_not_cover_says_so(monkeypatch):
    """A real document for a parcel outside Umred must fail as "not covered",
    not as a parse error and never as somebody else's parcel."""
    from fastapi.testclient import TestClient
    from pymongo import MongoClient

    specimen, _ = _a_specimen()
    if not specimen:
        pytest.skip("specimens not generated")

    monkeypatch.setenv("MONGODB_URI", TEST_MONGODB_URI)
    monkeypatch.setenv("MONGODB_DB", "cropiq_test_712b")
    monkeypatch.setenv("STORAGE_BACKEND", "mongo")

    from app import mongo

    mongo.get_client.cache_clear()
    client = MongoClient(TEST_MONGODB_URI)
    client.drop_database("cropiq_test_712b")
    db = client["cropiq_test_712b"]
    # A different village entirely: the extract's village is absent.
    db.cadastral_villages.insert_one({"_id": "V9", "name": "कुठेतरी", "name_en": "Elsewhere"})

    try:
        from app.main import app

        api = TestClient(app)
        with open(specimen, "rb") as fh:
            response = api.post(
                "/land-record/verify",
                files={"document": (specimen.name, fh, "application/pdf")},
                data={"claimant_name": ""},
            )
        assert response.status_code == 404
        assert "Umred" in response.json()["detail"]
    finally:
        client.drop_database("cropiq_test_712b")
        client.close()
        mongo.get_client.cache_clear()


@pytestmark_db
def test_a_short_village_code_is_only_trusted_when_unambiguous(monkeypatch):
    """The portal prints a short local code where the record keys on the full
    census code, so the code is matched as a suffix. Six digits are not unique
    across a district, so an ambiguous suffix must resolve to nothing rather
    than to whichever village happened to be found first."""
    from pymongo import MongoClient

    monkeypatch.setenv("MONGODB_URI", TEST_MONGODB_URI)
    monkeypatch.setenv("MONGODB_DB", "cropiq_test_712c")
    monkeypatch.setenv("STORAGE_BACKEND", "mongo")

    from app import cadastral, mongo

    mongo.get_client.cache_clear()
    client = MongoClient(TEST_MONGODB_URI)
    client.drop_database("cropiq_test_712c")
    db = client["cropiq_test_712c"]
    db.cadastral_villages.insert_one({"_id": "270900120112260000", "name": "बेला", "name_en": "Bela"})

    try:
        # Unique suffix: resolved.
        assert cadastral.resolve_village(None, "२६००००")["village_code"] == "270900120112260000"
        # The name is preferred over the code when both are present.
        assert cadastral.resolve_village("बेला", "999999")["name_en"] == "Bela"

        # A second village sharing the suffix makes it ambiguous.
        db.cadastral_villages.insert_one(
            {"_id": "270900120199260000", "name": "बेला खुर्द", "name_en": "Bela Khurd"}
        )
        assert cadastral.resolve_village(None, "260000") is None
    finally:
        client.drop_database("cropiq_test_712c")
        client.close()
        mongo.get_client.cache_clear()
