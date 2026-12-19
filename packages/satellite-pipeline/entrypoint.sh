#!/bin/sh
# MongoDB is schemaless, so there is no migration step — collections appear on
# first write and the indexes are declared at startup in app/main.py.
exec uvicorn app.main:app --host 0.0.0.0 --port 8000
