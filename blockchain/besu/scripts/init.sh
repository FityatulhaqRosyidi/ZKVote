#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BLOCKCHAIN_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${BLOCKCHAIN_DIR}/docker-compose.yml"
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
  if [[ -f "${COMPOSE_FILE}" ]]; then
    echo "[init] Stopping any running Besu containers before resetting..."
    docker compose -f "${COMPOSE_FILE}" down --remove-orphans >/dev/null 2>&1 || true
  fi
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
