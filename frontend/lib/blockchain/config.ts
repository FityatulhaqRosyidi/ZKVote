import { defineChain } from "viem";
import { createConfig, http, injected } from "wagmi";
import type { Abi } from "viem";
import ElectionManagerAbiJson from "../../../packages/contracts/abis/ElectionManager.json";
import VotingContractAbiJson from "../../../packages/contracts/abis/VotingContract.json";
import ResultsRegistryAbiJson from "../../../packages/contracts/abis/ResultsRegistry.json";
import SemaphoreAbiJson from "../../../packages/contracts/abis/Semaphore.json";
import SemaphoreVerifierAbiJson from "../../../packages/contracts/abis/SemaphoreVerifier.json";

export const ELECTION_MANAGER_ABI = ElectionManagerAbiJson as Abi;
export const VOTING_CONTRACT_ABI = VotingContractAbiJson as Abi;
export const RESULTS_REGISTRY_ABI = ResultsRegistryAbiJson as Abi;
export const SEMAPHORE_ABI = SemaphoreAbiJson as Abi;
export const SEMAPHORE_VERIFIER_ABI = SemaphoreVerifierAbiJson as Abi;

/**
 * Private Hyperledger Besu QBFT chain definition (BC-01).
 * Genesis defines Chain ID 20261112 across 4 QBFT validator nodes.
 */
export const BESU_CHAIN_ID = Number(
  process.env.NEXT_PUBLIC_BESU_CHAIN_ID ?? 20261112
);

export const BESU_RPC_URL =
  process.env.NEXT_PUBLIC_BESU_RPC_URL ?? "http://127.0.0.1:8545";

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:3001/api"
).replace(/\/$/, "");

export const besuPrivateChain = defineChain({
  id: BESU_CHAIN_ID,
  name: "ZKVote Besu QBFT",
  nativeCurrency: {
    name: "Besu Ether",
    symbol: "ETH",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [BESU_RPC_URL],
    },
  },
  testnet: true,
});

export const CONTRACT_ADDRESSES = {
  electionManager: (process.env.NEXT_PUBLIC_ELECTION_MANAGER_ADDRESS ??
    "0x0000000000000000000000000000000000000001") as `0x${string}`,
  votingContract: (process.env.NEXT_PUBLIC_VOTING_CONTRACT_ADDRESS ??
    "0x0000000000000000000000000000000000000002") as `0x${string}`,
  resultsRegistry: (process.env.NEXT_PUBLIC_RESULTS_REGISTRY_ADDRESS ??
    "0x0000000000000000000000000000000000000003") as `0x${string}`,
  semaphore: (process.env.NEXT_PUBLIC_SEMAPHORE_CONTRACT_ADDRESS ??
    "0x0000000000000000000000000000000000000004") as `0x${string}`,
} as const;

export const wagmiConfig = createConfig({
  chains: [besuPrivateChain],
  connectors: [
    injected({
      target: "metaMask",
    }),
  ],
  transports: {
    [besuPrivateChain.id]: http(BESU_RPC_URL),
  },
  ssr: true,
});
