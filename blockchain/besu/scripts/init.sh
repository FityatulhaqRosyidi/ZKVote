#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FORCE=false

for arg in "$@"; do
  case "$arg" in
    --force|-f)
      FORCE=true
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: $0 [--force]" >&2
      exit 1
      ;;
  esac
done

echo "=== ZKVote Besu QBFT Initialization ==="

if [[ "${FORCE}" == "true" ]]; then
  bash "${SCRIPT_DIR}/generate-keys.sh" --force
  bash "${SCRIPT_DIR}/generate-genesis.sh" --reset-data
else
  bash "${SCRIPT_DIR}/generate-keys.sh"
  bash "${SCRIPT_DIR}/generate-genesis.sh"
fi

echo ""
echo "=== Initialization Complete ==="
echo "Start the 4-validator network with:"
echo "  docker compose -f blockchain/docker-compose.yml up -d"
echo "  (or: npm run chain:up)"
