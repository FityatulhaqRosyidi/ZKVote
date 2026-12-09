#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BLOCKCHAIN_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${BLOCKCHAIN_DIR}/docker-compose.yml"
RPC_URL="${BESU_RPC_URL:-http://127.0.0.1:8545}"

rpc_call() {
  local method="$1"
  curl -sf -X POST "${RPC_URL}" \
    -H "Content-Type: application/json" \
    -d "{\"jsonrpc\":\"2.0\",\"method\":\"${method}\",\"params\":[],\"id\":1}" \
    | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(d.result);'
}

block_num() {
  local hex
  hex="$(rpc_call eth_blockNumber)"
  echo $((hex))
}

peer_count() {
  local hex
  hex="$(rpc_call net_peerCount)"
  echo $((hex))
}

cleanup() {
  docker compose -f "${COMPOSE_FILE}" start validator3 validator4 >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== T12: Besu QBFT BFT Resilience Test (N=4, f=1) ==="

echo "[1/4] Baseline check (4/4 validators online)..."
B0="$(block_num)"
P0="$(peer_count)"
echo "  Initial block=#${B0}, peers=${P0}"
if [[ "${P0}" -lt 3 ]]; then
  echo "FAIL: expected at least 3 peers at baseline, got ${P0}" >&2
  exit 1
fi

echo "[2/4] Stopping 1 validator (validator4) -> 3/4 quorum must keep finalizing..."
docker compose -f "${COMPOSE_FILE}" stop validator4 >/dev/null
B1="$(block_num)"
sleep 6
B2="$(block_num)"
echo "  Blocks with 3/4 online: #${B1} -> #${B2}"
if [[ "${B2}" -le "${B1}" ]]; then
  echo "FAIL: chain stalled when only 1 of 4 validators was stopped!" >&2
  exit 1
fi
echo "  PASS: Finality maintained with 1 faulty validator (3/4 >= quorum)"

echo "[3/4] Stopping 2nd validator (validator3) -> 2/4 < quorum must pause safely..."
docker compose -f "${COMPOSE_FILE}" stop validator3 >/dev/null
sleep 4
B3="$(block_num)"
sleep 6
B4="$(block_num)"
echo "  Blocks with 2/4 online: #${B3} -> #${B4}"
if [[ "${B4}" -ne "${B3}" ]]; then
  echo "FAIL: chain unexpectedly advanced with only 2/4 validators!" >&2
  exit 1
fi
echo "  PASS: Safety preserved — block production paused without forks"

echo "[4/4] Restarting validator3 & validator4 -> quorum and sync must recover..."
docker compose -f "${COMPOSE_FILE}" start validator3 validator4 >/dev/null
RECOVERED=false
for _ in $(seq 1 45); do
  sleep 2
  B5="$(block_num)"
  P5="$(peer_count)"
  if [[ "${B5}" -gt "${B4}" && "${P5}" -ge 3 ]]; then
    RECOVERED=true
    echo "  Recovered: block=#${B5}, peers=${P5}"
    break
  fi
done

if [[ "${RECOVERED}" != "true" ]]; then
  echo "FAIL: network did not recover within timeout!" >&2
  exit 1
fi

echo "=== T12 PASSED: QBFT BFT RESILIENCE VERIFIED ==="
