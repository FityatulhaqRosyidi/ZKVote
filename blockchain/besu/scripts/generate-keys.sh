#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BESU_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
KEYS_DIR="${BESU_DIR}/keys"
DATA_DIR="${BESU_DIR}/data"
CONFIG_DIR="${BESU_DIR}/config"
VALIDATOR_JSON="${CONFIG_DIR}/validator.json"

BESU_IMAGE="${BESU_IMAGE:-hyperledger/besu:24.12.2}"
VALIDATOR_COUNT="${VALIDATOR_COUNT:-4}"
SUBNET_PREFIX="${SUBNET_PREFIX:-172.28.0}"
IP_START="${IP_START:-11}"
P2P_PORT="${P2P_PORT:-30303}"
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

mkdir -p "${KEYS_DIR}" "${DATA_DIR}" "${CONFIG_DIR}"

if [[ "${FORCE}" == "true" ]]; then
  echo "[keys] --force specified: removing existing validator keys..."
  rm -rf "${KEYS_DIR}"/validator*
fi

for i in $(seq 1 "${VALIDATOR_COUNT}"); do
  NODE_NAME="validator${i}"
  NODE_KEY_DIR="${KEYS_DIR}/${NODE_NAME}"
  NODE_DATA_DIR="${DATA_DIR}/${NODE_NAME}"
  mkdir -p "${NODE_KEY_DIR}" "${NODE_DATA_DIR}"

  if [[ -f "${NODE_KEY_DIR}/key" && -f "${NODE_KEY_DIR}/key.pub" && -f "${NODE_KEY_DIR}/address" ]]; then
    echo "[keys] ${NODE_NAME}: existing keypair found, skipping (use --force to regenerate)."
    continue
  fi

  echo "[keys] Generating keypair for ${NODE_NAME}..."
  docker run --rm \
    --user "$(id -u):$(id -g)" \
    --entrypoint besu \
    -v "${NODE_KEY_DIR}:/keys" \
    "${BESU_IMAGE}" \
    --data-path=/keys public-key export --to=/keys/key.pub >/dev/null

  docker run --rm \
    --user "$(id -u):$(id -g)" \
    --entrypoint besu \
    -v "${NODE_KEY_DIR}:/keys" \
    "${BESU_IMAGE}" \
    --data-path=/keys public-key export-address --to=/keys/address >/dev/null

  chmod 600 "${NODE_KEY_DIR}/key"
done

echo "[keys] Writing validator metadata to ${VALIDATOR_JSON}..."
node -e '
const fs = require("fs");
const path = require("path");

const keysDir = process.argv[1];
const outputPath = process.argv[2];
const count = Number(process.argv[3]);
const subnetPrefix = process.argv[4];
const ipStart = Number(process.argv[5]);
const p2pPort = Number(process.argv[6]);

const validators = [];
for (let i = 1; i <= count; i++) {
  const name = `validator${i}`;
  const dir = path.join(keysDir, name);
  const address = fs.readFileSync(path.join(dir, "address"), "utf8").trim();
  const publicKey = fs.readFileSync(path.join(dir, "key.pub"), "utf8").trim();
  validators.push({
    name,
    address,
    publicKey,
    host: `${subnetPrefix}.${ipStart + i - 1}`,
    p2pPort,
  });
}

fs.writeFileSync(outputPath, JSON.stringify({ validators }, null, 2) + "\n");
' "${KEYS_DIR}" "${VALIDATOR_JSON}" "${VALIDATOR_COUNT}" "${SUBNET_PREFIX}" "${IP_START}" "${P2P_PORT}"

echo "[keys] Done. Generated/verified ${VALIDATOR_COUNT} validator keypairs."
