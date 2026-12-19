import hashlib
import os
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from dataclasses import asdict

from app import cadastral
from app.calamity import verify_calamity
from app.config import (
    CONFIG,
    INGEST_RATE_LIMIT_SECONDS,
    MAX_DOCUMENT_BYTES,
    NAME_MATCH_THRESHOLD,
    STUB_MODE,
)
from app.fields import scenario_for, seed_fields
from app.geometry import polygon_area_ha, polygon_bbox, validate_polygon
from app.sevenTwelve import name_similarity, parse_extract
from app.ingest import ingest_observation, seed_season  # noqa: F401
from app.logging_setup import log
from app.models import (
    FieldOut,
    IngestRequest,
    Observation,
    RegisterFieldRequest,
    TimeSeriesPoint,
)
from app.storage import DuplicatePlotError, create_storage

storage = create_storage()
_ingest_timestamps: dict[str, float] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Mongo has no migrations, but the indexes are not optional: one of them
    # is what makes re-ingesting a date replace the observation rather than
    # duplicate it. Idempotent, so this is safe on every boot.
    if os.getenv("STORAGE_BACKEND") == "mongo":
        from app.mongo import ensure_indexes

        ensure_indexes()
        log.info("mongo indexes ensured")

    if not storage.list_fields():
        for field in seed_fields():
            storage.put_field(field)
        seed_season(storage, storage.list_fields())
    else:
        _upgrade_demo_seeds()
        if not storage.get_latest_observation(storage.list_fields()[0]["field_id"]):
            seed_season(storage, storage.list_fields())
    yield


def _upgrade_demo_seeds() -> None:
    """Move the demo fields onto real parcels on an existing install.

    The original seeds were rectangles over Nagpur city, so the first thing a
    farmer saw was a square drawn across rooftops. Seeding only runs on an
    empty database, so a deployment that has been up since before that changed
    would keep them forever.

    Only the five seeded ids are touched, and only while they still have no
    parcel behind them — a field a farmer registered themselves is never
    rewritten, whatever it is called.
    """
    try:
        existing = {f["field_id"]: f for f in storage.list_fields()}
        replacements = [f for f in seed_fields() if f.get("cadastral")]
        for field in replacements:
            current = existing.get(field["field_id"])
            if not current or current.get("cadastral"):
                continue
            # Keep the observation history: only the shape was ever wrong.
            storage.put_field({**current, **field})
            log.info("demo seed moved onto a real parcel", extra={"field_id": field["field_id"]})
    except Exception as error:  # never block startup on a cosmetic upgrade
        log.warning("could not upgrade demo seeds", extra={"error": str(error)})


app = FastAPI(title="Satellite Pipeline", version="2.0.0", lifespan=lifespan)


def _field_or_404(field_id: str) -> dict:
    field = storage.get_field(field_id)
    if not field:
        raise HTTPException(404, f"Field {field_id} not found")
    return field


@app.get("/health")
def health():
    return {
        "status": "ok",
        "stub_mode": STUB_MODE,
        "ingested_fields": len(storage.list_fields()),
    }


@app.get("/fields")
def list_fields() -> list[FieldOut]:
    out = []
    for field in storage.list_fields():
        latest = storage.get_latest_observation(field["field_id"])
        out.append(
            FieldOut(
                **{k: v for k, v in field.items() if k != "scenario"},
                last_updated=latest["date"] if latest else None,
                latest_ndvi=round(latest["ndvi"]["mean"], 3) if latest else None,
                latest_bands=latest.get("bands") if latest else None,
            )
        )
    return out


@app.post("/fields", status_code=201)
def register_field(req: RegisterFieldRequest) -> FieldOut:
    cadastral_ref: dict | None = None
    geometry = req.geometry

    if req.plot_id:
        # The boundary comes from the land record, never from the request. A
        # client that could name a parcel and then send its own shape for it
        # would be able to insure one field and be measured on another.
        if not cadastral.enabled():
            raise HTTPException(503, "Survey-number registration needs the cadastral layer")
        plot = cadastral.get_plot(req.plot_id)
        if not plot:
            raise HTTPException(404, f"No cadastral plot {req.plot_id}")
        if storage.field_by_plot(req.plot_id):
            props = plot["properties"]
            raise HTTPException(
                409,
                f"Survey number {props.get('survey_no') or '—'} in "
                f"{props.get('village_name_en') or props.get('village_name')} is already "
                f"registered. One parcel can only be insured once.",
            )
        geometry = plot["geometry"]
        props = plot["properties"]
        cadastral_ref = {
            "plot_id": props["plot_id"],
            "survey_no": props.get("survey_no"),
            "plot_uid": props.get("plot_uid"),
            "village_code": props.get("village_code"),
            "village_name": props.get("village_name"),
            "village_name_en": props.get("village_name_en"),
            "taluka_name": props.get("taluka_name"),
            "taluka_name_en": props.get("taluka_name_en"),
            "district_name": props.get("district_name"),
            "area_ha": props.get("area_ha"),
            "area_reported_ha": props.get("area_reported_ha"),
            "pot_kharaba_ha": props.get("pot_kharaba_ha"),
            "owner_names": props.get("owner_names") or [],
            "n_owners": props.get("n_owners") or 0,
            "khata_no": props.get("khata_no") or [],
            "n_holders": props.get("n_holders") or 0,
        }

    if geometry is None:
        raise HTTPException(422, "Provide either a geometry or a cadastral plot_id")

    try:
        rings = validate_polygon(geometry)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    area_ha = polygon_area_ha(rings)
    if area_ha < CONFIG["min_field_area_ha"]:
        raise HTTPException(
            422,
            f"Field is {area_ha:.2f} ha — below the {CONFIG['min_field_area_ha']} ha minimum. "
            f"At 10 m resolution this field covers under 10 satellite pixels, which is not "
            f"enough for a reliable reading.",
        )
    if req.crop not in CONFIG["ndvi_thresholds"]:
        raise HTTPException(422, f"Unsupported crop '{req.crop}'")

    bbox = polygon_bbox(rings)
    centre_lon = (bbox[0] + bbox[2]) / 2
    centre_lat = (bbox[1] + bbox[3]) / 2

    field_id = storage.next_field_id()
    field = {
        "field_id": field_id,
        "name": req.name,
        "crop": req.crop,
        "geometry": geometry,
        "bbox": bbox,
        "area_ha": round(area_ha, 2),
        "planting_date": req.planting_date,
        "owner_pk": None,
        # Conditions come from where the field actually is, not from who
        # registered it.
        "scenario": scenario_for(centre_lon, centre_lat),
    }
    if cadastral_ref:
        field["cadastral"] = cadastral_ref
    try:
        storage.put_field(field)
    except DuplicatePlotError as exc:
        # The unique index, not the check above: two farmers submitting the
        # same parcel at the same moment both pass the read and only one can
        # pass this.
        raise HTTPException(409, str(exc)) from exc
    # Backfill the season so the field has a trend, a slope and an anomaly
    # baseline immediately rather than a single lonely observation.
    seed_season(storage, [field])
    return FieldOut(**{k: v for k, v in field.items() if k != "scenario"})


@app.delete("/fields/{field_id}", status_code=204)
def delete_field(field_id: str):
    """Stops monitoring a field and discards its observation history.

    Only the off-chain record is removed. Anything already committed to the
    ledger — deed commitments, claims — is immutable and stays there.
    """
    if not storage.delete_field(field_id):
        raise HTTPException(404, f"Field {field_id} not found")
    _ingest_timestamps.pop(field_id, None)
    log.info("field deleted", extra={"field_id": field_id})
    return None


@app.post("/ingest")
def ingest(req: IngestRequest) -> Observation:
    field = _field_or_404(req.field_id)

    # A farmer may check as often as they like, but not faster than every 30
    # minutes: the satellite revisit is 5 days, so a quicker refresh cannot
    # return new imagery, only cost a STAC call. There is no daily cap — the
    # wait is the whole limit, and the response says how long is left so the
    # screen can count it down instead of just refusing.
    now = time.monotonic()
    last = _ingest_timestamps.get(req.field_id)
    if last is not None and (now - last) < INGEST_RATE_LIMIT_SECONDS:
        retry_after = int(INGEST_RATE_LIMIT_SECONDS - (now - last)) + 1
        raise HTTPException(
            429,
            f"Already checked recently. You can check again in "
            f"{max(1, round(retry_after / 60))} minutes.",
            headers={"Retry-After": str(retry_after)},
        )

    started = time.monotonic()
    observation = ingest_observation(storage, field, req.date_to)
    _ingest_timestamps[req.field_id] = now
    log.info(
        "ingest complete",
        extra={"field_id": req.field_id, "duration_ms": round((time.monotonic() - started) * 1000)},
    )
    return Observation(**observation)


@app.get("/timeseries/{field_id}")
def get_timeseries(field_id: str, start: str | None = None, end: str | None = None):
    _field_or_404(field_id)
    series = storage.get_timeseries(field_id, start, end)
    return [
        TimeSeriesPoint(
            date=o["date"],
            ndvi_mean=o["ndvi"]["mean"],
            ndvi_median=o["ndvi"]["median"],
            evi_mean=o["evi"]["mean"],
            ndmi_mean=o["ndmi"]["mean"],
            stale=o.get("stale", False),
            low_confidence=o.get("low_confidence", False),
        )
        for o in series
    ]


@app.get("/latest/{field_id}")
def get_latest(field_id: str) -> Observation:
    _field_or_404(field_id)
    latest = storage.get_latest_observation(field_id)
    if not latest:
        raise HTTPException(404, f"No observations yet for {field_id}")
    return Observation(**latest)


@app.get("/observations/{field_id}")
def get_observations(field_id: str, window_days: int = 30):
    """Trailing-window observations — the ZK witness source (doc 03 §4).

    The claim circuit's NDVI values come from here, never from a request body.
    """
    _field_or_404(field_id)
    cutoff = (datetime.now() - timedelta(days=window_days)).strftime("%Y-%m-%d")
    series = [o for o in storage.get_timeseries(field_id, start=cutoff)]
    return [Observation(**o) for o in series]


# ── cadastral: the survey-number layer ─────────────────────────────────────
#
# Farmers identify land by survey number in a named village, not by
# coordinates. These endpoints turn that identifier into a real boundary. They
# need the Mongo backend; with STORAGE_BACKEND=memory they report themselves
# unavailable rather than failing mid-query.


def _require_cadastral() -> None:
    if not cadastral.enabled():
        raise HTTPException(503, "The cadastral layer needs STORAGE_BACKEND=mongo")


@app.get("/cadastral")
def cadastral_coverage():
    """What land-records data is loaded.

    The dashboard reads this to decide whether to offer survey-number entry at
    all — outside a loaded taluka the only honest option is manual coordinates.
    """
    return cadastral.coverage()


@app.get("/cadastral/villages")
def cadastral_villages(q: str = "", limit: int = 25):
    _require_cadastral()
    return cadastral.search_villages(q, min(max(limit, 1), 200))


@app.get("/cadastral/villages/{village_code}")
def cadastral_village(village_code: str):
    _require_cadastral()
    village = cadastral.get_village(village_code)
    if not village:
        raise HTTPException(404, f"No village {village_code}")
    return village


@app.get("/cadastral/villages/{village_code}/survey-numbers")
def cadastral_survey_numbers(village_code: str):
    """Every survey number in the village.

    Lets the form tell a farmer their number is not in this village, which is
    a very different answer from a blank result.
    """
    _require_cadastral()
    if not cadastral.get_village(village_code):
        raise HTTPException(404, f"No village {village_code}")
    return {"village_code": village_code, "survey_numbers": cadastral.survey_numbers(village_code)}


@app.get("/cadastral/plots")
def cadastral_plots(
    village_code: str | None = None,
    bbox: str | None = None,
    limit: int = cadastral.MAX_PLOTS,
):
    """Plot boundaries as GeoJSON — by village, or by map viewport."""
    _require_cadastral()
    limit = min(max(limit, 1), cadastral.MAX_PLOTS)

    if village_code:
        return cadastral.plots_in_village(village_code, limit)
    if bbox:
        try:
            west, south, east, north = (float(v) for v in bbox.split(","))
        except ValueError as exc:
            raise HTTPException(422, "bbox must be 'west,south,east,north'") from exc
        if west >= east or south >= north:
            raise HTTPException(422, "bbox must be west<east and south<north")
        return cadastral.plots_in_bbox(west, south, east, north, limit)

    raise HTTPException(422, "Pass either village_code or bbox")


@app.get("/cadastral/lookup")
def cadastral_lookup(village_code: str, survey_no: str):
    """The plot a farmer names: a village and a survey number."""
    _require_cadastral()
    plot = cadastral.lookup_plot(village_code, survey_no)
    if not plot:
        raise HTTPException(
            404,
            f"Survey number {survey_no} is not in this village's land record. "
            f"Check the number on your 7/12 extract, or pick the plot on the map.",
        )
    registered = storage.field_by_plot(plot["properties"]["plot_id"])
    plot["properties"]["registered_field_id"] = registered["field_id"] if registered else None
    return plot


@app.get("/cadastral/khata")
def cadastral_khata(village_code: str, khata_no: str):
    """Every parcel under one khata — the rest of a farmer's holding.

    A khata is the holding, not the plot; one usually covers several survey
    numbers. Once a farmer has identified any one parcel, this finds the rest.
    """
    _require_cadastral()
    result = cadastral.plots_by_khata(village_code, khata_no)
    for feature in result["features"]:
        registered = storage.field_by_plot(feature["properties"]["plot_id"])
        feature["properties"]["registered_field_id"] = (
            registered["field_id"] if registered else None
        )
    return result


@app.get("/cadastral/at")
def cadastral_at(lat: float, lon: float):
    """The plot containing a point — what the map's click gesture resolves to."""
    _require_cadastral()
    plot = cadastral.plot_at_point(lon, lat)
    if not plot:
        raise HTTPException(404, "No cadastral plot at that point")
    registered = storage.field_by_plot(plot["properties"]["plot_id"])
    plot["properties"]["registered_field_id"] = registered["field_id"] if registered else None
    return plot


@app.get("/calamity/{field_id}")
def check_calamity(field_id: str, date: str, crop: str = "wheat"):
    """Does the satellite record support a calamity on this date?

    The claim gate. A farmer states when their crop failed; this reads the
    fortnight before that date and decides. Called before any proving, so a
    claim that is not true never reaches the circuit.
    """
    _field_or_404(field_id)
    # Wide enough to cover the window plus the tolerance either side of the
    # stated date, whatever it is relative to today.
    try:
        stated = datetime.strptime(date[:10], "%Y-%m-%d")
    except ValueError:
        raise HTTPException(422, "Give the date as YYYY-MM-DD") from None
    days_back = max(30, (datetime.now() - stated).days + 30)
    cutoff = (datetime.now() - timedelta(days=days_back)).strftime("%Y-%m-%d")
    series = storage.get_timeseries(field_id, start=cutoff)

    verdict = verify_calamity(
        [
            {"date": o["date"], "ndvi": o["ndvi"]["mean"], "ndmi": o["ndmi"]["mean"]}
            for o in series
        ],
        date,
        crop,
    )
    return asdict(verdict)


@app.post("/land-record/verify")
async def verify_land_record(
    document: UploadFile = File(...),
    claimant_name: str = Form(""),
):
    """Read an uploaded 7/12 extract and find the parcel it describes.

    This is the front door of the claim flow. The farmer uploads the document
    the state issued them; we take the survey number and village off it, look
    the parcel up in the land record, and check that the holder printed on it
    is the person holding the account.

    Nothing here is taken on trust. The boundary comes from the land record,
    never from the document or the caller, so a doctored extract can at worst
    name a different real parcel — and then the holder name will not match the
    account. The document itself is not stored; only its hash travels onward as
    the deed commitment.
    """
    _require_cadastral()

    raw = await document.read()
    if not raw:
        raise HTTPException(422, "That file is empty. Upload your 7/12 extract as a PDF.")
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise HTTPException(413, "That file is too large. A 7/12 extract is well under 10 MB.")

    record = parse_extract(raw)

    if not record.raw_text.strip():
        raise HTTPException(
            422,
            "We could not read any text in that file. If it is a photo or a scan, "
            "download the digital copy from the Mahabhumi portal instead.",
        )
    if not record.survey_no:
        raise HTTPException(
            422,
            "We could not find a survey or gat number on that document. "
            "Check that you uploaded the 7/12 extract, not another page.",
        )

    village = cadastral.resolve_village(record.village_name, record.village_code)
    if not village:
        named = record.village_name or record.village_code or "the village named on it"
        raise HTTPException(
            404,
            f"{named} is not in the land record we hold. CropIQ currently covers "
            f"Umred taluka in Nagpur district.",
        )

    plot = cadastral.lookup_plot(village["village_code"], record.survey_no)
    if not plot:
        raise HTTPException(
            404,
            f"Survey number {record.survey_no} is not in the land record for "
            f"{village['name']}. Check the number printed on your extract.",
        )

    registered = storage.field_by_plot(plot["properties"]["plot_id"])
    plot["properties"]["registered_field_id"] = registered["field_id"] if registered else None

    # The holder printed on the document against the person holding the
    # account. The land record's own owner list is deliberately not used for
    # this: it is other people's personal data, and a farmer proving they are
    # the holder named on their own document is the check that matters.
    name_match = None
    if claimant_name.strip() and record.owner_name:
        score = name_similarity(record.owner_name, claimant_name)
        name_match = {
            "score": score,
            "accepted": score >= NAME_MATCH_THRESHOLD,
            "document_name": record.owner_name,
        }

    return {
        "document": {
            "survey_no": record.survey_no,
            "village_name": record.village_name,
            "village_code": record.village_code,
            "owner_name": record.owner_name,
            "warnings": record.warnings,
        },
        "village": village,
        "plot": plot,
        "name_match": name_match,
        "deed_commitment": hashlib.sha256(raw).hexdigest(),
    }
