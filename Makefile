.PHONY: up down clean logs health test test-db mongo users db-ping \
        watch-users reset-demo backup restore cadastral cadastral-import \
        cadastral-nudge cadastral-import-raster timeseries train-forecaster \
        forecast-info

# The database is MongoDB Atlas — MONGODB_URI comes from .env. There is no
# local database; `make test-db` starts a throwaway one for the duration of
# the run and removes it afterwards.

up:
	docker compose up --build -d

down:
	docker compose down

clean:  # destroys ledger + private state volumes (Atlas is untouched)
	docker compose down -v



logs:
	docker compose logs -f

health:
	./scripts/health.sh

test:  # no database needed; the Mongo-backed tests skip
	cd packages/satellite-pipeline && .venv/bin/python -m pytest -q
	cd packages/ml-engine && .venv/bin/python -m pytest -q
	cd packages/zk-contracts && npm test
	cd packages/dashboard && npm test

TEST_MONGO_URI = mongodb://localhost:27017

# Never points at Atlas: these tests drop their database. A throwaway server is
# started for the run and removed afterwards, so no database is kept around.
test-db:  # the full suite, including the tests that need a real database
	@docker rm -f cropiq-test-mongo >/dev/null 2>&1 || true
	@docker run -d --rm --name cropiq-test-mongo -p 127.0.0.1:27017:27017 mongo:8 >/dev/null
	@until docker exec cropiq-test-mongo mongosh --quiet --eval 'db.runCommand({ping:1})' \
		>/dev/null 2>&1; do sleep 1; done
	@echo "throwaway mongo up"
	-@cd packages/satellite-pipeline && TEST_MONGODB_URI="$(TEST_MONGO_URI)" .venv/bin/python -m pytest -q
	-@cd packages/ml-engine && .venv/bin/python -m pytest -q
	-@cd packages/zk-contracts && TEST_MONGODB_URI="$(TEST_MONGO_URI)" npm test
	-@cd packages/dashboard && TEST_MONGODB_URI="$(TEST_MONGO_URI)" npm test
	@docker rm -f cropiq-test-mongo >/dev/null 2>&1
	@echo "throwaway mongo removed"

# ── database ────────────────────────────────────────────────────────────────
# These run against whatever MONGODB_URI points at — Atlas or local — via a
# throwaway mongosh container, so nothing needs installing on the host and one
# command works in both modes. The container joins the compose network so a
# local `mongo` hostname resolves, and still has outbound internet for Atlas.

MONGO_URI = $(shell grep -E '^MONGODB_URI=' .env 2>/dev/null | head -1 | cut -d= -f2-)
MONGO_DB  = $(shell grep -E '^MONGODB_DB=' .env 2>/dev/null | head -1 | cut -d= -f2-)
MONGO_IMAGE = mongo:8
NET = $(shell docker network ls --format '{{.Name}}' | grep -x 'cropiq_default' || echo bridge)
# The database name belongs in the URI *path*, before any query string.
# Appending it to the end instead yields a URI mongosh silently accepts while
# connecting to `test` — which looks like it worked and is not.
MONGO_DB_NAME = $(if $(MONGO_DB),$(MONGO_DB),cropiq)
MONGO_TARGET = $(shell base='$(MONGO_URI)'; base=$${base%%\?*}; \
	query=$$(printf '%s' '$(MONGO_URI)' | sed "s|^$$(printf '%s' "$$base" | sed 's/[|&\\]/\\&/g')||"); \
	printf '%s/%s%s' "$${base%/}" '$(MONGO_DB_NAME)' "$$query")
MONGOSH = docker run --rm -i --network $(NET) $(MONGO_IMAGE) mongosh --quiet "$(MONGO_TARGET)"
MONGOSH_TTY = docker run --rm -it --network $(NET) $(MONGO_IMAGE) mongosh "$(MONGO_TARGET)"

require-mongo-uri:
	@test -n "$(MONGO_URI)" || { \
		echo "MONGODB_URI is not set. Copy .env.example to .env and fill it in."; \
		exit 1; }

mongo: require-mongo-uri  # interactive mongosh against the configured database
	@$(MONGOSH_TTY)

# Worth running the moment you paste a connection string, rather than finding
# out from four services failing to start.
# The eval stays on one line on purpose: make's backslash continuations inside
# a quoted JS argument produce a script mongosh will not parse.
PING_JS = print("connected to MongoDB " + db.version() + " (" + db.getName() + ")"); var n = db.getCollectionNames(); print(n.length ? "collections: " + n.join(", ") : "collections: (none yet)");

db-ping: require-mongo-uri  # can we reach the configured database?
	@$(MONGOSH) --eval '$(PING_JS)' || { \
		echo; \
		echo "Could not connect. Most likely causes, in order:"; \
		echo "  1. This machine's IP is not in the Atlas Network Access allow-list."; \
		echo "     Atlas -> Network Access -> Add IP Address."; \
		echo "  2. An unencoded special character in the password"; \
		echo "     (@ -> %40, # -> %23, / -> %2F)."; \
		echo "  3. Quotes around the value in .env - there should be none."; \
		exit 1; }

# Everyone who has registered, newest first, with how many fields they own.
USERS_QUERY = db.accounts.find({}, {email:1, name:1, role:1, onboarded:1, "fields.fieldId":1, createdAt:1, _id:0}) \
	.sort({createdAt:-1}).toArray().forEach(a => print( \
		String(a.role).padEnd(8) + " " + String(a.email).padEnd(30) + \
		" onboarded=" + (a.onboarded ? "yes" : "no ") + \
		" fields=" + String((a.fields||[]).length).padStart(2) + \
		" " + new Date(a.createdAt).toISOString().slice(0,16).replace("T"," ")))

users: require-mongo-uri  # who has signed up
	@$(MONGOSH) --eval '$(USERS_QUERY)'

watch-users: require-mongo-uri  # the same, refreshing every 2s — Ctrl-C to stop
	@while true; do \
		clear; \
		date "+%Y-%m-%d %H:%M:%S  (every 2s, Ctrl-C to stop)"; echo; \
		$(MONGOSH) --eval '$(USERS_QUERY)'; \
		sleep 2; \
	done

backup: require-mongo-uri  # snapshot before you demo, so a bad click is recoverable
	@mkdir -p backups
	@f=backups/cropiq-$$(date +%Y%m%d-%H%M%S).archive; \
	docker run --rm --network $(NET) $(MONGO_IMAGE) \
		mongodump --uri="$(MONGO_URI)" --archive > $$f; \
	echo "wrote $$f ($$(du -h $$f | cut -f1))"

reset-demo:  # wipe every stateful volume and rebuild the demo from seed
	./scripts/reset-demo.sh

# ── land records ───────────────────────────────────────────────────────────
# Plot geometry comes from the vidarbha-cadastral project, which vectorises
# the Maharashtra Bhunaksha portal. Its virtualenv has geopandas; ours does
# not, so the importer runs from there.
CADASTRAL_DIR ?= data collection/vidarbha-cadastral
CADASTRAL_PY  := $(CADASTRAL_DIR)/.venv/bin/python
CADASTRAL_GPKG ?= $(CADASTRAL_DIR)/data/umred_taluka.gpkg

CADASTRAL_FARMS ?= $(CADASTRAL_DIR)/data/farms

# The per-farm export: the portal's own vector geometry plus the record detail
# — official area, pot kharaba, khata numbers, owner names. Needs no geopandas,
# so it runs on plain python3.
cadastral-import: require-mongo-uri  # load the land records into Atlas
	@test -f "$(CADASTRAL_FARMS)/_index.json" || { \
		echo "No farm export at $(CADASTRAL_FARMS)."; \
		echo "Produce it with:  .venv/bin/python -m src.cli export-farms --district 09 --taluka 12"; \
		echo "(from $(CADASTRAL_DIR))"; \
		exit 1; }
	python3 scripts/import-farms.py --farms "$(CADASTRAL_FARMS)"

# The original raster-traced import. Superseded by cadastral-import, kept
# because it is the only source of the unnumbered polygons — roads, streams,
# gairan — which the farm export omits.
cadastral-import-raster: require-mongo-uri  # re-derive parcels from the GeoPackage
	@test -x "$(CADASTRAL_PY)" || { \
		echo "No virtualenv at $(CADASTRAL_PY)."; \
		echo "Create it:  python3 -m venv '$(CADASTRAL_DIR)/.venv' && \\"; \
		echo "            '$(CADASTRAL_PY)' -m pip install -r '$(CADASTRAL_DIR)/requirements.txt' pymongo"; \
		exit 1; }
	@test -f "$(CADASTRAL_GPKG)" || { echo "No GeoPackage at $(CADASTRAL_GPKG)"; exit 1; }
	"$(CADASTRAL_PY)" scripts/import-cadastral.py --gpkg "$(CADASTRAL_GPKG)" --drop

# Each village sheet is georeferenced by the government separately, so each
# carries its own registration error — measured at 24-55 m against OSM roads,
# pointing a different way in each village. No single shift fixes the taluka;
# nudge the villages you actually demonstrate.
#   make cadastral-nudge ARGS="--village pachgaon --north -20 --east 12"
#   make cadastral-nudge ARGS="--list"
cadastral-nudge: require-mongo-uri  # line one village up with the imagery
	@python3 scripts/nudge-cadastral.py $(ARGS)

# One line on purpose — see the PING_JS note above.
CADASTRAL_JS = const d=db.getSiblingDB("$(MONGO_DB_NAME)"); const p=d.cadastral_plots.countDocuments({kind:{$$ne:"context"}}); if(!p){print("No cadastral data. Run: make cadastral-import");} else {print(p.toLocaleString()+" parcels, "+d.cadastral_villages.countDocuments({})+" villages, "+d.cadastral_plots.countDocuments({n_owners:{$$gt:0}}).toLocaleString()+" with owner detail, "+d.cadastral_plots.countDocuments({kind:"context"}).toLocaleString()+" context polygons"); d.cadastral_villages.aggregate([{$$group:{_id:"$$taluka_name_en",n:{$$sum:1}}}]).forEach(t=>print("  "+t._id+": "+t.n+" villages"));}

cadastral: require-mongo-uri  # what land-records data is loaded
	@$(MONGOSH) --eval '$(CADASTRAL_JS)'

# ── imagery and the forecaster ─────────────────────────────────────────────
# Copernicus products live under "data collection/copernicus data" and are
# mounted read-only into the pipeline. With STUB_MODE=false a local product is
# preferred over the network, so a demo needs no connectivity to show real
# imagery.
SAT_PY := packages/satellite-pipeline/.venv/bin/python
ML_PY  := packages/ml-engine/.venv/bin/python
TS_CSV ?= data/ml/timeseries.csv

timeseries:  # pull a season of real per-parcel NDVI/EVI/NDMI from Copernicus
	@mkdir -p data/ml
	$(SAT_PY) scripts/build-index-timeseries.py --out "$(TS_CSV)" $(ARGS)

train-forecaster:  # train the index forecaster on that series
	@test -f "$(TS_CSV)" || { echo "No $(TS_CSV). Run: make timeseries"; exit 1; }
	@mkdir -p data/ml/models
	cd packages/ml-engine && ../../$(ML_PY) training/train_forecaster.py \
		--data ../../$(TS_CSV) --out ../../data/ml/models/forecaster.pt $(ARGS)

forecast-info:  # what the running service has loaded
	@curl -s http://localhost:8002/forecast/info | python3 -m json.tool

restore: require-mongo-uri  # restore the newest backup into Atlas (destructive)
	@latest=$$(ls -t backups/*.archive 2>/dev/null | head -1); \
	test -n "$$latest" || { echo "No archive in backups/."; exit 1; }; \
	echo "restoring $$latest into $(MONGO_DB_NAME) — this replaces its collections"; \
	docker run --rm -i --network $(NET) $(MONGO_IMAGE) \
		mongorestore --uri="$(MONGO_URI)" --drop --archive < $$latest
