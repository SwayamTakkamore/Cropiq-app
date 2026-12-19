#!/usr/bin/env bash
# Health gate (doc 05 §7): anything other than all ticks means do not demo.
set -u

FAIL=0

check() {
  local name="$1" url="$2"
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$url" 2>/dev/null)
  if [ "$code" = "200" ]; then
    printf '  %-22s %-30s ✓ 200\n' "$name" "$url"
  else
    printf '  %-22s %-30s ✗ %s\n' "$name" "$url" "${code:-unreachable}"
    FAIL=1
  fi
}

echo "CropIQ health gate"
check "satellite-pipeline" "http://localhost:8001/health"
check "ml-engine" "http://localhost:8002/health"
check "zk-contracts" "http://localhost:8003/health"
check "dashboard" "http://localhost:3000/"

if [ "$FAIL" -ne 0 ]; then
  echo "UNHEALTHY — do not demo."
  exit 1
fi
echo "All services healthy."
