#!/usr/bin/env bash
# Hard reset to a known-good demo state.
#
# In an offline round you will corrupt state at the worst possible moment — a
# half-filed claim, or a nullifier already burned so the flow cannot be run
# again for the next panel. This gets you back to a clean, seeded system
# without a rebuild. Destroys all data: fields, accounts, ledger, private state.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ "${1:-}" != "--yes" ]; then
  echo "This destroys every field, account, claim and ledger entry."
  printf 'Type RESET to continue: '
  read -r reply
  [ "$reply" = "RESET" ] || { echo "Aborted."; exit 1; }
fi

echo "→ dropping the Atlas collections and removing local volumes"
docker compose down -v --remove-orphans
uri=$(grep -E '^MONGODB_URI=' .env | head -1 | cut -d= -f2-)
dbname=$(grep -E '^MONGODB_DB=' .env | head -1 | cut -d= -f2-)
docker run --rm mongo:8 mongosh --quiet "$uri" --eval \
  "db.getSiblingDB('${dbname:-cropiq}').dropDatabase()" >/dev/null

echo "→ starting stack (migrations run on boot)"
docker compose up -d

echo "→ waiting for services to report healthy"
deadline=$(( $(date +%s) + 180 ))
while :; do
  if ./scripts/health.sh >/dev/null 2>&1; then
    break
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "Timed out. Last health output:"
    ./scripts/health.sh || true
    exit 1
  fi
  sleep 3
done

./scripts/health.sh
echo
echo "Demo state restored. Sign in as:"
echo "  farmer   farmer@cropiq.in / harvest2026"
echo "  insurer  verify@bharatagri-insure.in / verify2026"
