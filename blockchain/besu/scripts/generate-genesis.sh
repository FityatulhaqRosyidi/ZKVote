#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BESU_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONFIG_DIR="${BESU_DIR}/config"
DATA_DIR="${BESU_DIR}/data"

BLUEPRINT_JSON="${CONFIG_DIR}/qbftConfigFile.json"
VALIDATOR_JSON="${CONFIG_DIR}/validator.json"
GENESIS_JSON="${CONFIG_DIR}/genesis.json"
STATIC_NODES_JSON="${CONFIG_DIR}/static-nodes.json"

BESU_IMAGE="${BESU_IMAGE:-hyperledger/besu:24.12.2}"
RESET_DATA=false

for arg in "$@"; do
  case "$arg" in
    --reset-data)
      RESET_DATA=true
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: $0 [--reset-data]" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "${BLUEPRINT_JSON}" ]]; then
  echo "Error: Blueprint not found at ${BLUEPRINT_JSON}" >&2
  exit 1
fi

if [[ ! -f "${VALIDATOR_JSON}" ]]; then
  echo "Error: ${VALIDATOR_JSON} not found. Run generate-keys.sh first (or provide validator.json for production)." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

echo "[genesis] Extracting validator addresses from ${VALIDATOR_JSON}..."
node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
if (!Array.isArray(data.validators) || data.validators.length < 4) {
  throw new Error("QBFT requires at least 4 validators in validator.json for Byzantine fault tolerance.");
}
const addresses = data.validators.map((v) => v.address);
fs.writeFileSync(process.argv[2], JSON.stringify(addresses, null, 2) + "\n");
' "${VALIDATOR_JSON}" "${TMP_DIR}/toEncode.json"

echo "[genesis] Encoding QBFT extraData via Besu RLP encoder..."
docker run --rm \
  --user "$(id -u):$(id -g)" \
  --entrypoint besu \
  -v "${TMP_DIR}:/work" \
  "${BESU_IMAGE}" \
  rlp encode --type=QBFT_EXTRA_DATA --from=/work/toEncode.json --to=/work/extraData.txt >/dev/null

echo "[genesis] Writing ${GENESIS_JSON} and ${STATIC_NODES_JSON}..."
node -e '
const fs = require("fs");

const blueprint = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const validatorData = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const extraData = fs.readFileSync(process.argv[3], "utf8").trim();
const genesisOut = process.argv[4];
const staticNodesOut = process.argv[5];

const genesis = {
  ...blueprint.genesis,
  extraData,
};

const staticNodes = validatorData.validators.map((v) => {
  const pubKeyNoPrefix = v.publicKey.replace(/^0x/i, "");
  return `enode://${pubKeyNoPrefix}@${v.host}:${v.p2pPort}`;
});

fs.writeFileSync(genesisOut, JSON.stringify(genesis, null, 2) + "\n");
fs.writeFileSync(staticNodesOut, JSON.stringify(staticNodes, null, 2) + "\n");
' "${BLUEPRINT_JSON}" "${VALIDATOR_JSON}" "${TMP_DIR}/extraData.txt" "${GENESIS_JSON}" "${STATIC_NODES_JSON}"

if [[ "${RESET_DATA}" == "true" ]]; then
  echo "[genesis] --reset-data specified: clearing existing chain data in ${DATA_DIR}..."
  for dir in "${DATA_DIR}"/validator*; do
    if [[ -d "${dir}" ]]; then
      rm -rf "${dir:?}"/*
    fi
  done
fi

echo "[genesis] Done."
echo "  - Genesis:      ${GENESIS_JSON}"
echo "  - Static nodes: ${STATIC_NODES_JSON}"
