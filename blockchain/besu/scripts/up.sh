#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BESU_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BLOCKCHAIN_DIR="$(cd "${BESU_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${BLOCKCHAIN_DIR}/.." && pwd)"

COMPOSE_FILE="${BLOCKCHAIN_DIR}/docker-compose.yml"
CONFIG_DIR="${BESU_DIR}/config"
KEYS_DIR="${BESU_DIR}/keys"
SMART_CONTRACT_DIR="${REPO_ROOT}/smart-contract"
MANIFEST_PATH="${SMART_CONTRACT_DIR}/deployments/besu.json"
RPC_URL="${BESU_RPC_URL:-http://127.0.0.1:8545}"

FORCE_DEPLOY=false
SKIP_DEPLOY=false

for arg in "$@"; do
  case "$arg" in
    --force-deploy)
      FORCE_DEPLOY=true
      ;;
    --no-deploy)
      SKIP_DEPLOY=true
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: $0 [--force-deploy | --no-deploy]" >&2
      exit 1
      ;;
  esac
done

# 1. Auto-initialize Besu keys, genesis, and static-nodes on a fresh machine
if [[ ! -f "${CONFIG_DIR}/genesis.json" || ! -f "${CONFIG_DIR}/static-nodes.json" || ! -f "${KEYS_DIR}/validator1/key" ]]; then
  echo "[chain:up] Besu config/keys not found. Running init.sh automatically..."
  bash "${SCRIPT_DIR}/init.sh"
fi

# 2. Start the 4-validator QBFT network
echo "[chain:up] Starting 4-validator Besu QBFT network..."
docker compose -f "${COMPOSE_FILE}" up -d

# 3. Wait until Besu RPC is responsive and QBFT is producing blocks (>= #1)
echo "[chain:up] Waiting for Besu RPC (${RPC_URL}) and QBFT quorum..."
READY=false
for _ in $(seq 1 45); do
  BLOCK_HEX="$(curl -sf -X POST "${RPC_URL}" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
    | node -e 'try { const d = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(d.result || ""); } catch {}' 2>/dev/null || true)"

  if [[ -n "${BLOCK_HEX}" && "${BLOCK_HEX}" =~ ^0x[0-9a-fA-F]+$ ]]; then
    BLOCK_NUM=$((BLOCK_HEX))
    if [[ "${BLOCK_NUM}" -ge 1 ]]; then
      echo "[chain:up] Besu QBFT is live (block #${BLOCK_NUM})."
      READY=true
      break
    fi
  fi
  sleep 2
done

if [[ "${READY}" != "true" ]]; then
  echo "[chain:up] ERROR: Besu RPC did not become ready within 90s." >&2
  exit 1
fi

if [[ "${SKIP_DEPLOY}" == "true" ]]; then
  echo "[chain:up] --no-deploy specified: skipping smart contract deployment."
  exit 0
fi

# 4. Check if contracts are already deployed on this live chain (idempotent restart)
ALREADY_DEPLOYED=false
if [[ "${FORCE_DEPLOY}" != "true" && -f "${MANIFEST_PATH}" ]]; then
  if node -e '
const fs = require("fs");
const rpcUrl = process.argv[1];
const manifestPath = process.argv[2];

async function check() {
  const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const required = ["Semaphore", "ElectionManager", "VotingContract", "ResultsRegistry"];
  for (const name of required) {
    const addr = m.contracts && m.contracts[name];
    if (!addr) process.exit(1);
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "eth_getCode", params: [addr, "latest"], id: 1 }),
    });
    const data = await res.json();
    if (!data.result || data.result === "0x" || data.result.length <= 2) {
      process.exit(1);
    }
  }
  console.log("[chain:up] Contracts already deployed on Besu (skipping redeploy):");
  for (const [k, v] of Object.entries(m.contracts)) {
    console.log(`  - ${k}: ${v}`);
  }
  process.exit(0);
}
check().catch(() => process.exit(1));
' "${RPC_URL}" "${MANIFEST_PATH}"; then
    ALREADY_DEPLOYED=true
  fi
fi

if [[ "${ALREADY_DEPLOYED}" == "true" ]]; then
  exit 0
fi

# 5. Ensure smart-contract dependencies are installed, compile, and deploy to Besu
if [[ ! -d "${SMART_CONTRACT_DIR}/node_modules" ]]; then
  echo "[chain:up] Installing smart-contract dependencies (npm ci)..."
  npm --prefix "${SMART_CONTRACT_DIR}" ci
fi

echo "[chain:up] Deploying smart contracts to Besu..."
CI=true npm --prefix "${SMART_CONTRACT_DIR}" run compile
CI=true npm --prefix "${SMART_CONTRACT_DIR}" run deploy:besu
