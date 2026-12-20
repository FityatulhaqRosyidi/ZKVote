import { createPublicClient, decodeEventLog, http, type Abi, type Hex } from "viem";
import {
  BESU_RPC_URL,
  CONTRACT_ADDRESSES,
  ELECTION_MANAGER_ABI,
  RESULTS_REGISTRY_ABI,
  SEMAPHORE_ABI,
  VOTING_CONTRACT_ABI,
  besuPrivateChain,
} from "@/lib/blockchain/config";
import type { OnChainEventRecord, ValidatorNode } from "@/lib/store/zkvote-store";

const client = createPublicClient({ chain: besuPrivateChain, transport: http(BESU_RPC_URL) });

const CONTRACTS: { name: OnChainEventRecord["contract"]; address: Hex; abi: Abi }[] = [
  { name: "ElectionManager", address: CONTRACT_ADDRESSES.electionManager, abi: ELECTION_MANAGER_ABI },
  { name: "VotingContract", address: CONTRACT_ADDRESSES.votingContract, abi: VOTING_CONTRACT_ABI },
  { name: "ResultsRegistry", address: CONTRACT_ADDRESSES.resultsRegistry, abi: RESULTS_REGISTRY_ABI },
  { name: "Semaphore", address: CONTRACT_ADDRESSES.semaphore, abi: SEMAPHORE_ABI },
];

// A validator is counted as active if it proposed one of the last two rounds of blocks.
const ACTIVE_WINDOW = 8;

const senders = new Map<Hex, string>();

const short = (value: unknown) => {
  const text = String(value);
  return text.length > 20 ? `${text.slice(0, 10)}...${text.slice(-6)}` : text;
};

async function senderOf(hash: Hex) {
  let sender = senders.get(hash);
  if (!sender) {
    sender = short((await client.getTransaction({ hash })).from);
    senders.set(hash, sender);
  }
  return sender;
}

export async function fetchLiveEvents(): Promise<OnChainEventRecord[]> {
  const logs = await client.getLogs({
    address: CONTRACTS.map((c) => c.address),
    fromBlock: 0n,
    toBlock: "latest",
  });

  const decoded = logs.flatMap((log) => {
    const contract = CONTRACTS.find((c) => c.address.toLowerCase() === log.address.toLowerCase());
    if (!contract) return [];
    try {
      const event = decodeEventLog({ abi: contract.abi, data: log.data, topics: log.topics });
      const eventName = String(event.eventName);
      // Role grants from deployment are noise in an election audit log.
      if (eventName.startsWith("Role")) return [];
      const args = (event.args ?? {}) as unknown as Record<string, unknown>;
      return [{ log, contract: contract.name, eventName, args }];
    } catch {
      return [];
    }
  });

  const electionByGroup = new Map<string, number>();
  for (const item of decoded) {
    if (item.contract === "ElectionManager" && item.eventName === "ElectionCreated") {
      electionByGroup.set(String(item.args.groupId), Number(item.args.electionId));
    }
  }

  const records = await Promise.all(
    decoded.map(async ({ log, contract, eventName, args }) => ({
      id: `${log.transactionHash}-${log.logIndex}`,
      blockNumber: Number(log.blockNumber),
      timestamp: "",
      contract,
      eventName,
      txHash: log.transactionHash as string,
      electionId:
        args.electionId !== undefined
          ? Number(args.electionId)
          : (electionByGroup.get(String(args.groupId)) ?? 0),
      summary: Object.entries(args)
        .filter(([key]) => !["electionId", "iv", "wrappedKey", "ciphertext", "points"].includes(key))
        .map(([key, value]) => `${key} ${short(value)}`)
        .join(" · "),
      actor: await senderOf(log.transactionHash as Hex),
    }))
  );

  return records.reverse();
}

export async function fetchLiveValidators(): Promise<ValidatorNode[]> {
  const rpc = (method: string, params: unknown[]) =>
    client.request({ method, params } as never) as Promise<unknown>;

  const [head, addresses, metrics] = await Promise.all([
    client.getBlockNumber(),
    rpc("qbft_getValidatorsByBlockNumber", ["latest"]) as Promise<Hex[]>,
    rpc("qbft_getSignerMetrics", []) as Promise<{ address: Hex; lastProposedBlockNumber: Hex }[]>,
  ]);

  return addresses.map((address) => {
    const metric = metrics.find((m) => m.address.toLowerCase() === address.toLowerCase());
    const lastBlock = metric ? Number(BigInt(metric.lastProposedBlockNumber)) : 0;
    return {
      id: address,
      name: `validator ${address.slice(0, 6)}`,
      address,
      status: lastBlock > 0 && Number(head) - lastBlock < ACTIVE_WINDOW ? "active" : "degraded",
      blockHeight: lastBlock,
      peers: null,
      latencyMs: null,
    };
  });
}
