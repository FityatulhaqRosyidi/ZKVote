import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";

dotenv.config();

// Local dev accounts matching blockchain/besu/config/qbftConfigFile.json alloc,
// backend/.env.example (RELAYER_PRIVATE_KEY), and oracle/.env.example (ORACLE_PRIVATE_KEY).
const DEFAULT_ADMIN_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // Account #0
const DEFAULT_RELAYER_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // Account #1
const DEFAULT_ORACLE_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"; // Account #2

const besuAccounts = [
  process.env.DEPLOYER_PRIVATE_KEY || DEFAULT_ADMIN_KEY,
  process.env.RELAYER_PRIVATE_KEY || DEFAULT_RELAYER_KEY,
  process.env.ORACLE_PRIVATE_KEY || DEFAULT_ORACLE_KEY,
];

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      evmVersion: "cancun",
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    besu: {
      url: process.env.BESU_RPC_URL || "http://127.0.0.1:8545",
      chainId: Number(process.env.CHAIN_ID || 20261112),
      accounts: besuAccounts,
      gasPrice: 0,
    },
  },
};

export default config;
