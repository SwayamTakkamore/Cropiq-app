"""MongoDB client and index setup.

Nothing here is imported when STORAGE_BACKEND=memory, so the default test
suite stays free of a database dependency.

There are no migrations — collections appear on first write. What does need
declaring is the indexes, because two of them are load-bearing rather than
merely fast:

  * observations (field_id, date) unique — gives the upsert-by-date semantics
    the in-memory adapter emulates by filtering its list.
  * counters._id — the field id allocator. A retired id must never be handed
    out again; it may already be bound to a deed commitment on-chain.
"""

import os
from functools import lru_cache

from pymongo import ASCENDING, MongoClient
from pymongo.database import Database

DEFAULT_URI = "mongodb://localhost:27017"


def mongo_uri() -> str:
    uri = os.getenv("MONGODB_URI", "").strip()
    if not uri:
        raise RuntimeError(
            "STORAGE_BACKEND=mongo but MONGODB_URI is unset. "
            "Set it in .env, or use STORAGE_BACKEND=memory."
        )
    return uri


def database_name() -> str:
    return os.getenv("MONGODB_DB", "cropiq").strip() or "cropiq"


@lru_cache(maxsize=1)
def get_client() -> MongoClient:
    return MongoClient(
        mongo_uri(),
        # Fail fast with a clear error rather than hanging a request for 30s
        # when Atlas is unreachable or the IP is not allow-listed.
        serverSelectionTimeoutMS=int(os.getenv("MONGODB_TIMEOUT_MS", "10000")),
        connectTimeoutMS=10_000,
        retryWrites=True,
        tz_aware=True,
    )


def get_db() -> Database:
    return get_client()[database_name()]


def ensure_indexes() -> None:
    """Idempotent — safe to call on every boot."""
    db = get_db()

    # One observation per field per day. This is what makes re-ingesting a
    # date replace it instead of appending a duplicate.
    db.observations.create_index(
        [("field_id", ASCENDING), ("date", ASCENDING)],
        unique=True,
        name="field_date_unique",
    )
    # Dates are stored as "YYYY-MM-DD" strings, so lexicographic order is
    # chronological order and this index serves both the season scan and
    # "newest first".
    db.observations.create_index(
        [("field_id", ASCENDING), ("date", -1)],
        name="field_date_desc",
    )
    # Field boundaries are real GeoJSON, so they can be queried spatially —
    # "which fields fall inside this drought polygon" is now one query.
    db.fields.create_index([("geometry", "2dsphere")], name="geometry_2dsphere")
    db.fields.create_index([("scenario", ASCENDING)], name="scenario")

    # One cadastral parcel, one field. Two farmers insuring the same survey
    # number is the simplest fraud this system can be asked to stop, and a
    # unique index stops it under concurrency in a way an application check
    # cannot.
    #
    # The partial filter is not optional: without it every field registered by
    # coordinates rather than by survey number indexes the same missing value,
    # and the second such registration is rejected as a duplicate.
    db.fields.create_index(
        [("cadastral.plot_id", ASCENDING)],
        unique=True,
        name="cadastral_plot_unique",
        partialFilterExpression={"cadastral.plot_id": {"$exists": True}},
    )
