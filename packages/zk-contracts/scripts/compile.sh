#!/usr/bin/env bash
# Compiles the Compact contract with the Midnight `compactc` compiler when it
# is installed. Produces ZK circuit artifacts (prover/verifier keys + IR) in build/.
#
# Install the compiler: https://docs.midnight.network/develop/tutorial/building/
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v compactc >/dev/null 2>&1; then
  mkdir -p build
  compactc contracts/crop_insurance.compact -o build/
  echo "Compiled crop_insurance.compact -> build/"
else
  echo "compactc not found — skipping circuit compilation."
  echo "The REST API runs in devnet-simulation mode without compiled circuits."
  exit 0
fi
