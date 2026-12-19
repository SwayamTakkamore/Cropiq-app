#!/usr/bin/env python3
"""One-shot migration of the Postgres data into MongoDB.

Reads through `psql` inside the running Postgres container — so no Postgres
driver has to be installed anywhere — and writes with pymongo.

    packages/satellite-pipeline/.venv/bin/python scripts/postgres-to-mongo.py \
        --mongo-uri mongodb://localhost:27017

Idempotent: every write is an upsert keyed on the same identity the
application uses (account id, field id, field+date), so running it twice
changes nothing.

Two things it deliberately carries across rather than regenerating:
  * account ids, so signed session cookies still resolve;
  * password hashes and salts, so everyone's existing password still works.
"""

import argparse
import json
import subprocess
import sys

FIELDS_SQL = """
SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (
  SELECT field_id, name, crop, geometry, bbox, area_ha,
         planting_date, owner_pk, scenario
  FROM satellite.fields ORDER BY field_id
) t;
"""

OBSERVATIONS_SQL = """
SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (
  SELECT field_id, to_char(obs_date, 'YYYY-MM-DD') AS date,
         ndvi, evi, ndmi, bands, cloud_cover_pct, pixel_count,
         scene_id, source, anomaly_z, stale, low_confidence
  FROM satellite.observations ORDER BY field_id, obs_date
) t;
"""

ACCOUNTS_SQL = """
SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (
  SELECT a.id, a.email, a.name, a.role, a.organisation,
         a.password_hash, a.salt, a.created_at, a.onboarded,
         a.wallet_address, a.deed_commitment,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'fieldId', f.field_id,
                    'deedCommitment', f.deed_commitment,
                    'addedAt', f.added_at) ORDER BY f.field_id)
           FROM app.account_fields f WHERE f.account_id = a.id
         ), '[]'::json) AS fields,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'kind', d.kind,
                    'filename', d.filename,
                    'sha256', d.sha256,
                    'fieldId', d.field_id,
                    'uploadedAt', d.uploaded_at) ORDER BY d.uploaded_at)
           FROM app.documents d WHERE d.account_id = a.id
         ), '[]'::json) AS documents
  FROM app.accounts a ORDER BY a.created_at
) t;
"""

COUNTER_SQL = "SELECT last_value FROM satellite.field_id_seq;"


def query(container: str, user: str, database: str, sql: str) -> str:
    result = subprocess.run(
        ["docker", "exec", "-i", container, "psql", "-U", user, "-d", database, "-tAc", sql],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise SystemExit(f"psql failed:\n{result.stderr.strip()}")
    return result.stdout.strip()


def iso_to_datetime(value):
    from datetime import datetime

    if not value:
        return None
    text = str(value).replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mongo-uri", required=True)
    parser.add_argument("--mongo-db", default="cropiq")
    parser.add_argument("--pg-container", default="cropiq-postgres-1")
    parser.add_argument("--pg-user", default="cropiq")
    parser.add_argument("--pg-database", default="cropiq")
    args = parser.parse_args()

    from pymongo import MongoClient

    print(f"→ reading from Postgres ({args.pg_container})")
    fields = json.loads(query(args.pg_container, args.pg_user, args.pg_database, FIELDS_SQL))
    observations = json.loads(
        query(args.pg_container, args.pg_user, args.pg_database, OBSERVATIONS_SQL)
    )
    accounts = json.loads(query(args.pg_container, args.pg_user, args.pg_database, ACCOUNTS_SQL))
    counter = int(query(args.pg_container, args.pg_user, args.pg_database, COUNTER_SQL) or 0)
    print(
        f"  {len(fields)} fields, {len(observations)} observations, "
        f"{len(accounts)} accounts, counter at {counter}"
    )

    client = MongoClient(args.mongo_uri, serverSelectionTimeoutMS=10_000)
    db = client[args.mongo_db]
    client.admin.command("ping")

    # Indexes first, deliberately. Built afterwards, a source row that owns a
    # field twice would import cleanly and only fail later at index build,
    # with the bad data already written. Built first, the offending write
    # fails at the row that causes it.
    print("→ declaring indexes")
    db.accounts.create_index("email", unique=True, name="email_unique")
    db.accounts.create_index(
        "fields.fieldId",
        unique=True,
        name="field_owner_unique",
        partialFilterExpression={"fields.fieldId": {"$exists": True}},
    )
    db.observations.create_index(
        [("field_id", 1), ("date", 1)], unique=True, name="field_date_unique"
    )
    db.observations.create_index([("field_id", 1), ("date", -1)], name="field_date_desc")
    db.fields.create_index([("geometry", "2dsphere")], name="geometry_2dsphere")

    print(f"→ writing to MongoDB ({args.mongo_db})")

    for field in fields:
        field_id = field.pop("field_id")
        field.setdefault("scenario", "healthy")
        db.fields.update_one({"_id": field_id}, {"$set": field}, upsert=True)

    for obs in observations:
        field_id, date = obs["field_id"], obs["date"]
        body = {k: v for k, v in obs.items() if k not in ("field_id", "date")}
        db.observations.update_one(
            {"field_id": field_id, "date": date},
            {"$set": body, "$setOnInsert": {"field_id": field_id, "date": date}},
            upsert=True,
        )

    for account in accounts:
        doc = {
            "email": account["email"],
            "name": account["name"],
            "role": account["role"],
            "organisation": account.get("organisation"),
            # Carried across verbatim so existing passwords keep working.
            "passwordHash": account["password_hash"],
            "salt": account["salt"],
            "createdAt": iso_to_datetime(account.get("created_at")),
            "onboarded": bool(account.get("onboarded")),
            "walletAddress": account.get("wallet_address"),
            "deedCommitment": account.get("deed_commitment"),
            "fields": [
                {
                    "fieldId": f["fieldId"],
                    "deedCommitment": f.get("deedCommitment"),
                    "addedAt": iso_to_datetime(f.get("addedAt")),
                }
                for f in account.get("fields") or []
            ],
            "documents": [
                {
                    "kind": d.get("kind", "land_deed"),
                    "filename": d.get("filename", "document"),
                    "sha256": d["sha256"],
                    "fieldId": d.get("fieldId"),
                    "uploadedAt": iso_to_datetime(d.get("uploadedAt")),
                }
                for d in account.get("documents") or []
            ],
        }
        # The original id becomes the _id, so session cookies issued before
        # the move still resolve to the same account.
        #
        # The service seeds farmer@cropiq.in on first boot with a fresh id, so
        # by the time this runs that email may already exist under a different
        # _id. Upserting by _id would then collide on the unique email index.
        # Mongo will not let an _id be changed, so the seeded row is removed
        # and rewritten — the imported account is the one with the history.
        existing = db.accounts.find_one({"email": doc["email"]}, {"_id": 1})
        if existing and existing["_id"] != account["id"]:
            db.accounts.delete_one({"_id": existing["_id"]})
            print(f"  replaced seeded {doc['email']} to keep its original id")
        db.accounts.update_one({"_id": account["id"]}, {"$set": doc}, upsert=True)

    if counter > 0:
        db.counters.update_one({"_id": "field_id"}, {"$max": {"seq": counter}}, upsert=True)

    print("→ verifying")
    print(f"  fields:       {db.fields.count_documents({})}")
    print(f"  observations: {db.observations.count_documents({})}")
    print(f"  accounts:     {db.accounts.count_documents({})}")
    seq = db.counters.find_one({"_id": "field_id"})
    print(f"  id counter:   {seq['seq'] if seq else 'unset'}")
    client.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
