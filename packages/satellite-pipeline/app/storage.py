"""Storage seam per doc 06 §2: business logic never touches a primitive directly.

InMemoryAdapter keeps a dict working set with a JSON snapshot on disk so
observations survive container restarts, and is what the default test suite
runs against. MongoAdapter is the deployed implementation. Both satisfy the
same contract and are held to it by the same assertions — selected by
STORAGE_BACKEND.
"""

import json
import os
import threading
from abc import ABC, abstractmethod
from pathlib import Path

from app.config import DATA_DIR


class DuplicatePlotError(Exception):
    """A cadastral parcel is already registered as a field.

    One parcel, one policy. Two farmers insuring the same survey number is
    the simplest fraud this system can be asked to prevent, and the check
    belongs in the store so it holds under concurrency rather than depending
    on a read that happened a moment earlier.
    """

    def __init__(self, plot_id: str):
        super().__init__(f"Cadastral plot {plot_id} is already registered to a field")
        self.plot_id = plot_id


class StorageAdapter(ABC):
    @abstractmethod
    def get_field(self, field_id: str) -> dict | None: ...

    @abstractmethod
    def list_fields(self) -> list[dict]: ...

    @abstractmethod
    def field_by_plot(self, plot_id: str) -> dict | None:
        """The field registered against a cadastral plot, if any."""

    @abstractmethod
    def put_field(self, field: dict) -> None: ...

    @abstractmethod
    def put_observation(self, field_id: str, obs: dict) -> None: ...

    @abstractmethod
    def get_timeseries(self, field_id: str, start: str | None = None, end: str | None = None) -> list[dict]: ...

    @abstractmethod
    def get_latest_observation(self, field_id: str) -> dict | None: ...

    @abstractmethod
    def delete_field(self, field_id: str) -> bool:
        """Removes a field and its observations. Returns False if unknown."""

    @abstractmethod
    def next_field_id(self) -> str:
        """Allocates a fresh field id.

        Monotonic and never reused, even after deletions: a retired id may
        already be bound to a deed commitment on the ledger, and that binding
        is permanent.
        """


class InMemoryAdapter(StorageAdapter):
    def __init__(self, snapshot_path: Path | None = None):
        self._lock = threading.Lock()
        self._fields: dict[str, dict] = {}
        self._observations: dict[str, list[dict]] = {}
        self._field_seq = 0
        self._snapshot_path = snapshot_path
        if snapshot_path and snapshot_path.is_file():
            try:
                with open(snapshot_path) as fh:
                    data = json.load(fh)
                self._fields = data.get("fields", {})
                self._observations = data.get("observations", {})
                self._field_seq = data.get("field_seq", len(self._fields))
            except (json.JSONDecodeError, OSError):
                pass  # corrupt snapshot: start clean, reseed

    def _persist(self) -> None:
        if not self._snapshot_path:
            return
        try:
            self._snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._snapshot_path.with_suffix(".tmp")
            with open(tmp, "w") as fh:
                json.dump(
                    {
                        "fields": self._fields,
                        "observations": self._observations,
                        "field_seq": self._field_seq,
                    },
                    fh,
                )
            tmp.replace(self._snapshot_path)
        except OSError:
            pass  # disk problems must never break the request path

    def get_field(self, field_id: str) -> dict | None:
        return self._fields.get(field_id)

    def list_fields(self) -> list[dict]:
        return list(self._fields.values())

    def field_by_plot(self, plot_id: str) -> dict | None:
        return next(
            (f for f in self._fields.values() if (f.get("cadastral") or {}).get("plot_id") == plot_id),
            None,
        )

    def put_field(self, field: dict) -> None:
        with self._lock:
            plot_id = (field.get("cadastral") or {}).get("plot_id")
            if plot_id:
                # Held under the same lock as the write, so this adapter gives
                # the guarantee the unique index gives in Mongo rather than a
                # weaker approximation of it.
                clash = next(
                    (
                        f
                        for f in self._fields.values()
                        if (f.get("cadastral") or {}).get("plot_id") == plot_id
                        and f["field_id"] != field["field_id"]
                    ),
                    None,
                )
                if clash:
                    raise DuplicatePlotError(plot_id)
            self._fields[field["field_id"]] = field
            suffix = field["field_id"].rsplit("-", 1)[-1]
            if suffix.isdigit():
                self._field_seq = max(self._field_seq, int(suffix))
            self._persist()

    def next_field_id(self) -> str:
        with self._lock:
            self._field_seq += 1
            self._persist()
            return f"FARM-{self._field_seq:03d}"

    def put_observation(self, field_id: str, obs: dict) -> None:
        with self._lock:
            series = self._observations.setdefault(field_id, [])
            series[:] = [o for o in series if o["date"] != obs["date"]]
            series.append(obs)
            series.sort(key=lambda o: o["date"])
            self._persist()

    def get_timeseries(self, field_id: str, start: str | None = None, end: str | None = None) -> list[dict]:
        series = self._observations.get(field_id, [])
        if start:
            series = [o for o in series if o["date"] >= start]
        if end:
            series = [o for o in series if o["date"] <= end]
        return list(series)

    def get_latest_observation(self, field_id: str) -> dict | None:
        series = self._observations.get(field_id)
        return series[-1] if series else None

    def delete_field(self, field_id: str) -> bool:
        with self._lock:
            if field_id not in self._fields:
                return False
            del self._fields[field_id]
            self._observations.pop(field_id, None)
            self._persist()
            return True


class MongoAdapter(StorageAdapter):
    """Same contract as InMemoryAdapter, backed by MongoDB.

    Modelling notes:
      * a field's `_id` IS its field id, so ownership of the identifier and
        the uniqueness of it are the same fact.
      * observations are their own collection rather than an array inside the
        field: a season is ~19 documents now but grows without bound, and a
        Mongo document is capped at 16 MB.
      * dates are stored as "YYYY-MM-DD" strings. Lexicographic order is
        chronological for that format, so range scans and "newest first" both
        work off the index with no conversion at the boundary.
    """

    def __init__(self) -> None:
        # Imported lazily so STORAGE_BACKEND=memory never needs pymongo
        # installed, and the tests stay database-free.
        from app.mongo import get_db

        self._db = get_db()

    @property
    def _fields(self):
        return self._db.fields

    @property
    def _observations(self):
        return self._db.observations

    @property
    def _counters(self):
        return self._db.counters

    @staticmethod
    def _field_out(doc: dict) -> dict:
        """Mongo stores the field id as _id; the rest of the app expects
        `field_id`. Translating here keeps the seam honest."""
        field = dict(doc)
        field["field_id"] = field.pop("_id")
        return field

    @staticmethod
    def _obs_out(doc: dict) -> dict:
        obs = dict(doc)
        obs.pop("_id", None)
        return obs

    def get_field(self, field_id: str) -> dict | None:
        doc = self._fields.find_one({"_id": field_id})
        return self._field_out(doc) if doc else None

    def list_fields(self) -> list[dict]:
        return [self._field_out(d) for d in self._fields.find().sort("_id", 1)]

    def field_by_plot(self, plot_id: str) -> dict | None:
        doc = self._fields.find_one({"cadastral.plot_id": plot_id})
        return self._field_out(doc) if doc else None

    def put_field(self, field: dict) -> None:
        from pymongo.errors import DuplicateKeyError

        doc = {k: v for k, v in field.items() if k != "field_id"}
        doc.setdefault("scenario", "healthy")
        try:
            self._fields.update_one({"_id": field["field_id"]}, {"$set": doc}, upsert=True)
        except DuplicateKeyError as exc:
            # The partial unique index on cadastral.plot_id. Letting the index
            # decide means two farmers registering the same parcel in the same
            # instant cannot both win, which a read-then-write check cannot
            # promise.
            plot_id = (field.get("cadastral") or {}).get("plot_id")
            if plot_id:
                raise DuplicatePlotError(plot_id) from exc
            raise

        # Seeded ids (FARM-001…) are written directly rather than drawn from
        # the counter, so drag the counter past them or the first registration
        # would collide with a seed. $max is atomic and upsert-safe: a plain
        # $set with a "less than" filter would try to insert a second counter
        # document when the filter did not match.
        suffix = field["field_id"].rsplit("-", 1)[-1]
        if suffix.isdigit():
            self._counters.update_one(
                {"_id": "field_id"}, {"$max": {"seq": int(suffix)}}, upsert=True
            )

    def next_field_id(self) -> str:
        from pymongo import ReturnDocument

        doc = self._counters.find_one_and_update(
            {"_id": "field_id"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        return f"FARM-{int(doc['seq']):03d}"

    def put_observation(self, field_id: str, obs: dict) -> None:
        doc = {k: v for k, v in obs.items() if k not in ("field_id", "date")}
        self._observations.update_one(
            {"field_id": field_id, "date": obs["date"]},
            {"$set": doc, "$setOnInsert": {"field_id": field_id, "date": obs["date"]}},
            upsert=True,
        )

    def get_timeseries(
        self, field_id: str, start: str | None = None, end: str | None = None
    ) -> list[dict]:
        query: dict = {"field_id": field_id}
        if start or end:
            date_range: dict = {}
            if start:
                date_range["$gte"] = start
            if end:
                date_range["$lte"] = end
            query["date"] = date_range
        cursor = self._observations.find(query).sort("date", 1)
        return [self._obs_out(d) for d in cursor]

    def get_latest_observation(self, field_id: str) -> dict | None:
        doc = self._observations.find_one({"field_id": field_id}, sort=[("date", -1)])
        return self._obs_out(doc) if doc else None

    def delete_field(self, field_id: str) -> bool:
        # Observations go first. Mongo has no cascade, and doing it in this
        # order means a failure between the two leaves a field with no
        # readings — visibly wrong and fixed by retrying — rather than
        # observations with no field, which nothing would ever clean up.
        self._observations.delete_many({"field_id": field_id})
        return self._fields.delete_one({"_id": field_id}).deleted_count > 0


def create_storage() -> StorageAdapter:
    backend = os.getenv("STORAGE_BACKEND", "memory")
    if backend == "memory":
        return InMemoryAdapter(snapshot_path=DATA_DIR / "state.json")
    if backend == "mongo":
        return MongoAdapter()
    raise ValueError(
        f"Unknown STORAGE_BACKEND: {backend!r}. Expected 'mongo' or 'memory'."
    )
