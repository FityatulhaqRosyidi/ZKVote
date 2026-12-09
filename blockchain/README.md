# ZKVote Private Blockchain (Hyperledger Besu + QBFT)

4-validator private EVM network running **Hyperledger Besu** with **QBFT** consensus (instant finality, Byzantine fault tolerant up to 1 faulty validator out of 4, zero-gas transactions, Cancun EVM).

## Quick Start (Local Development)

No local Besu/Java installation is required — only **Docker** and **Node.js**.

```bash
# Single command: auto-initializes Besu (if needed), starts 4 validators,
# waits for QBFT quorum, and deploys all smart contracts automatically!
npm run chain:up

# View logs (optional)
npm run chain:logs
```

To wipe keys + chain state and bootstrap a completely fresh chain (including fresh contract deployment):

```bash
npm run chain:reset
npm run chain:up
```

## Connection Details (For Smart Contracts / Backend / Frontend)

| Setting | Value |
|---|---|
| HTTP JSON-RPC | `http://localhost:8545` |
| WebSocket RPC | `ws://localhost:8546` |
| Chain ID | `20261112` (`0x13528f8`) |
| EVM Version | `cancun` (Berlin + London + Shanghai + Cancun at block 0) |
| Gas Price | `0` (`zeroBaseFee: true`, `--min-gas-price=0`) |
| Block Period | `2` seconds |
| Block Gas Limit | `30,000,000` (`0x1c9c380`) |

### Pre-Funded Local Dev Accounts (`alloc`)

The blueprint (`besu/config/qbftConfigFile.json`) pre-funds three standard local-dev accounts (Hardhat accounts `#0`, `#1`, `#2`) matching Admin/Deployer, Backend Relayer/Tally, and Eligibility Oracle. **Never use these keys on public networks or production.**

- Account 0 (Admin / Deployer / Registry Signer): `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`
- Account 1 (Relayer / Tally): `0x70997970C51812dc3A010C7d01b50e0d17dc79C8`
- Account 2 (Eligibility Oracle): `0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC`

> **Besu RPC note (`eth_estimateGas`):** On Besu 24.12, calling `eth_estimateGas` with the `"pending"` block tag simulates with a sentinel timestamp. Standard `ethers.JsonRpcProvider` and `viem` default to `"latest"` and work cleanly; avoid forcing `"pending"` on timestamp-checked calls.

## Verify the Network

```bash
# Check Chain ID (expected: 0x13528f8 = 20261112)
curl -s -X POST http://localhost:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'

# Check Peer Count (expected: 0x3)
curl -s -X POST http://localhost:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"net_peerCount","params":[],"id":1}'

# Check Active QBFT Validators (expected: 4 addresses)
curl -s -X POST http://localhost:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"qbft_getValidatorsByBlockNumber","params":["latest"],"id":1}'

# Check Block Height (run twice 3s apart — must keep increasing)
curl -s -X POST http://localhost:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}'
```

### Fault-Tolerance Test (BFT $N = 3f + 1$)

```bash
# Stopping 1 of 4 validators: blocks keep finalizing (3/4 >= quorum)
docker compose -f blockchain/docker-compose.yml stop validator4

# Stopping a 2nd validator: blocks pause cleanly with no forks (2/4 < quorum)
docker compose -f blockchain/docker-compose.yml stop validator3

# Bringing them back: consensus resumes automatically
docker compose -f blockchain/docker-compose.yml start validator3 validator4
```

## What Is Tracked vs. Generated

| File / Directory | Tracked in Git? | Purpose |
|---|---|---|
| `besu/config/qbftConfigFile.json` | Yes | Network blueprint (chainId, forks, QBFT settings, dev `alloc`) |
| `besu/scripts/*.sh` | Yes | Bootstrap scripts (`init.sh`, `generate-keys.sh`, `generate-genesis.sh`) |
| `docker-compose.yml` | Yes | 4-validator local Docker setup |
| `besu/keys/` | **No (gitignored)** | Generated validator private/public keys |
| `besu/data/` | **No (gitignored)** | Besu RocksDB chain data |
| `besu/config/validator.json` | **No (gitignored)** | Generated validator metadata (addresses, pubkeys, hosts) |
| `besu/config/genesis.json` | **No (gitignored)** | Generated genesis file with RLP-encoded QBFT `extraData` |
| `besu/config/static-nodes.json` | **No (gitignored)** | Generated enode peer list |

## Production / Multi-Server Deployment

Because key generation and genesis generation are separated:

1. Each validator operator generates their **own** keypair on their own server (`besu --data-path=/keys public-key export` and `export-address`) — private keys never leave their host.
2. Remove the local dev accounts from `alloc` in `qbftConfigFile.json` (or replace with production admin/relayer addresses).
3. Assemble `besu/config/validator.json` with each operator's **public** `address`, `publicKey`, server `host` (IP), and `p2pPort`.
4. Run `bash blockchain/besu/scripts/generate-genesis.sh` to produce the shared `genesis.json` and `static-nodes.json`, and distribute those two non-secret files to all validator nodes.
