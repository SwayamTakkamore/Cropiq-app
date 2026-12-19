"""One-shot import of the pre-database JSON snapshot into MongoDB.

The memory adapter persisted everything to `data/state.json`. Moving to
Postgres leaves that file orphaned — and any account whose fieldIds point at
those fields would find them missing. Run this once, after migrations, to carry
the existing fields and their observation history across:

    docker compose exec satellite-pipeline python scripts/import_snapshot.py

Idempotent: fields and observations are upserted by primary key, so running it
twice changes nothing. Existing rows win nothing and lose nothing — the
snapshot is the source of truth for the ids it contains.
"""

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.storage import MongoAdapter  # noqa: E402


def main() -> int:
    if os.getenv("STORAGE_BACKEND") != "mongo":
        print("STORAGE_BACKEND is not 'mongo' — nothing to import into.")
        return 1

    snapshot_path = Path(os.getenv("DATA_DIR", "/app/data")) / "state.json"
    if not snapshot_path.is_file():
        print(f"No snapshot at {snapshot_path} — nothing to import.")
        return 0

    with open(snapshot_path) as fh:
        data = json.load(fh)

    fields = data.get("fields", {})
    observations = data.get("observations", {})
    if not fields:
        print("Snapshot contains no fields.")
        return 0

    adapter = MongoAdapter()

    imported_fields = 0
    imported_obs = 0
    for field_id, field in sorted(fields.items()):
        # Older snapshots predate the scenario column.
        field.setdefault("scenario", "healthy")
        adapter.put_field(field)
        imported_fields += 1
        for obs in observations.get(field_id, []):
            adapter.put_observation(field_id, obs)
            imported_obs += 1
        print(f"  {field_id:10} {field.get('name', ''):20} {len(observations.get(field_id, []))} observations")

    # Drag the sequence past every imported id. put_field already does this per
    # field, but a snapshot that recorded a higher counter than any surviving
    # field (ids allocated then deleted) would otherwise hand one out again.
    recorded = data.get("field_seq")
    if isinstance(recorded, int) and recorded > 0:
        from app.mongo import get_db

        get_db().counters.update_one(
            {"_id": "field_id"}, {"$max": {"seq": recorded}}, upsert=True
        )
        print(f"field id counter advanced to at least {recorded}")

    print(f"\nImported {imported_fields} fields and {imported_obs} observations.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
