# CropIQ — Satellite-verified crop insurance with zero-knowledge claims

Farmers prove a crop loss. Insurers verify it in seconds. Nobody learns anything else.

> **Predict early. Verify privately. Protect farmers.**

---

## What it does

1. **Watches the field.** A farmer gives their **survey number** — the गट क्रमांक on their 7/12
   extract — and the app draws the parcel the revenue department holds, over satellite imagery.
   Sentinel-2 is then read for exactly that patch and turned into three indices — **NDVI**
   (greenness), **EVI** (canopy vigour) and **NDMI** (leaf moisture). 29,138 parcels across the
   192 villages of Umred taluka are loaded, with owner, khata and area from the record; see [docs/cadastral.md](docs/cadastral.md).
2. **Warns early.** NDMI tracks plant water and falls roughly three satellite passes *before*
   NDVI does. That gap is the early-warning window.
3. **Predicts yield loss, and where it is heading.** An XGBoost model turns the three indices
   into a yield-impact percentage plus a deterministic hazard table. A separate GRU forecasts
   NDVI, EVI and NDMI 10–30 days out, trained on real Sentinel-2 observations of parcels in
   this taluka and held to beating a no-change baseline — see
   [imagery-and-forecasting.md](docs/imagery-and-forecasting.md).
4. **Proves the claim.** The measured loss is compared against the insured threshold **inside a
   zero-knowledge circuit**. The comparison result is published; the loss figure never is.
5. **Settles it.** The insurer pastes one reference and gets pay / decline. No documents, no
   inspection, no disclosure.

## Two front doors

| Role | Sees | Route |
|------|------|-------|
| **Farmer** | Risk map, index trends, early warnings, claim filing | `/dashboard` |
| **Insurer** | One input box and a clear verdict | `/verify` |

Sign-up asks which you are; everything after that differs. Insurers never see a dashboard —
they are settling claims, not evaluating a protocol.

**Demo accounts** (seeded on first run, shown on the sign-in page):

```
Farmer    farmer@cropiq.in                 harvest2026
Insurer   verify@bharatagri-insure.in      verify2026
```

## The zero-knowledge layer is real

`packages/zk-contracts/contracts/crop_insurance.compact` is a genuine Compact contract compiled
by the Midnight compiler (`compact 0.31`):

```
contracts/managed/crop_insurance/
  keys/{registerFarm,submitClaim,acknowledgeClaim}.prover      ~10 MB each
  keys/{...}.verifier                                          ~2 KB each
  zkir/*.bzkir
  contract/index.js                     generated TypeScript bindings
```

Those circuits are **executed** by `@midnight-ntwrk/compact-runtime` against real witnesses on
every claim. The contract's own `assert`s do the work, and the test suite proves it:

- a claim whose loss is below the insured threshold **cannot produce a proof** — the circuit
  throws and nothing is written;
- a second claim for the same farm and season is rejected by a **nullifier**;
- a caller who does not hold the registered secret key is rejected;
- the ledger is read back through the compiled bindings to confirm eligibility.

Recompile with:

```bash
cd packages/zk-contracts
compact compile contracts/crop_insurance.compact contracts/managed/crop_insurance
```

### What crosses the boundary

| Stays private (witness) | Goes on the ledger (public) |
|---|---|
| Land deed document and its hash | Farm id, deed **commitment** |
| Farmer's secret key | Owner public key |
| NDVI / EVI / NDMI values | Claim reference |
| **Size of the loss** | Eligible: yes / no |
| Policy terms | Timestamp |

The insurer's verification response has exactly three keys — `verified`, `payout_eligible`,
`timestamp` — and a test asserts that shape so it cannot quietly grow.

### Why the farmer cannot cheat

The loss figure is derived in `yieldLoss.ts` **on the verifier's side**, from satellite
observations fetched by the ZK service itself. It is never accepted from the claimant. The ML
prediction is advisory and is shown to the farmer, but is deliberately *not* the witness — a
model that drifts must never be able to mint a payout.

## Running it

```bash
make up        # build and start the four services
make health    # four ticks or don't demo
```

- Farmer + insurer app: <http://localhost:3000>
- Satellite API docs: <http://localhost:8001/docs> · ML: <http://localhost:8002/docs>

### Midnight localnet (for the proof server)

```bash
cd ~/.midnight/localnet && docker compose up -d   # node, indexer, proof server
```

The ZK service reports proof-server reachability at `GET /api/zk/status`, surfaced in the UI on
the Claims page.

### Real satellite imagery

`STUB_MODE=true` (default) uses a deterministic synthetic season, so the same drought appears on
every machine — the safe path for a live demo. For real imagery:

```bash
STUB_MODE=false make up
```

Sources are tried in order: a **local Copernicus SAFE product** under `SAFE_DIR` (real imagery
that needs no network — the venue wifi is not on the path of a judge's click), then the free AWS
Earth Search STAC catalogue, then the synthetic generator. Any failure degrades to the next
rather than erroring. See
[imagery-and-forecasting.md](docs/imagery-and-forecasting.md).

## Tests

```bash
make test    # no database needed; Mongo-backed tests skip
make test-db # everything, in a throwaway MongoDB
```

The ZK suite runs on Node's built-in test runner because the Midnight SDK ships as ESM.

## Security posture

- **Passwords** scrypt-hashed with per-account salts; login is constant-time and never reveals
  whether an email exists.
- **Sessions** are HMAC-signed httpOnly cookies; a tampered id or stretched expiry is rejected.
- **Documents** are hashed in the browser — the deed file is never uploaded anywhere.
- **Private state** is AES-256-GCM sealed at rest; a test asserts the raw files leak nothing.
- **Restricted data never logged** — a redaction filter catches deed/key/index patterns.
- **Rate limits**: one manual satellite refresh per field per hour, five claim attempts per hour.
- **Class-D discipline**: claim submission is never auto-retried, server or client.
- **Network**: only the dashboard is published; backends bind to `127.0.0.1`.

## Layout

```
packages/
  satellite-pipeline/   FastAPI · Sentinel-2 STAC, NDVI/EVI/NDMI, anomalies
  ml-engine/            FastAPI · XGBoost yield impact + hazard rules (advisory)
  zk-contracts/         Compact contract + circuit execution + claim ledger
  dashboard/            Next.js 16 · auth, farmer dashboard, insurer portal
config/thresholds.json  single source for cross-service constants
scripts/               importers and operational scripts
"data collection/"     raw land-records source (gitignored — 2.9 GB input, not app code)
```

Reference wireframes for every subsystem live in `Claude docs/files/` (00–07).
Operational docs: [database.md](docs/database.md) ·
[cadastral.md](docs/cadastral.md) ·
[imagery-and-forecasting.md](docs/imagery-and-forecasting.md) ·
[architecture.md](docs/architecture.md).
