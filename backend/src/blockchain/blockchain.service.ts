import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Address,
  Chain,
  Hex,
  PublicClient,
  WalletClient,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
} from 'viem';
import { privateKeyToAccount, PrivateKeyAccount } from 'viem/accounts';

export const ELECTION_MANAGER_ABI = parseAbi([
  'function getElection(uint256 electionId) view returns (string title, uint8 status, uint256 groupId, bytes32 frozenMerkleRoot, bytes32 encryptionKeyId, uint256 startTime, uint256 endTime)',
  'event ElectionCreated(uint256 indexed electionId, uint256 indexed groupId, string title, uint256 startTime, uint256 endTime)',
  'event ElectionClosed(uint256 indexed electionId, uint256 timestamp)',
]);

export const SEMAPHORE_ABI = parseAbi([
  'function getMerkleTreeRoot(uint256 groupId) view returns (uint256)',
  'event MemberAdded(uint256 indexed groupId, uint256 index, uint256 identityCommitment, uint256 merkleTreeRoot)',
]);

export const VOTING_CONTRACT_ABI = parseAbi([
  'function castVote(uint256 electionId, bytes encryptedBallot, uint256 merkleTreeDepth, uint256 merkleTreeRoot, uint256 nullifier, uint256 message, uint256 scope, uint256[8] points) external',
  'function nullifierUsed(uint256 electionId, uint256 nullifier) view returns (bool)',
  'event VoteCast(uint256 indexed electionId, uint256 indexed nullifier, bytes encryptedBallot, uint256 message)',
]);

export const RESULTS_REGISTRY_ABI = parseAbi([
  'function publishResult(uint256 electionId, uint256[] candidateCounts, bytes32 auditBundleHash) external',
  'event ResultPublished(uint256 indexed electionId, bytes32 auditBundleHash, uint256 timestamp)',
]);

export interface OnChainElectionState {
  title: string;
  statusIndex: number;
  groupId: string;
  frozenMerkleRoot: string | null;
  encryptionKeyId: string | null;
  startTime: Date;
  endTime: Date;
}

const DEFAULT_RELAYER_KEY: Hex =
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';

@Injectable()
export class BlockchainService {
  private readonly logger = new Logger(BlockchainService.name);
  private readonly chain: Chain;
  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient;
  private readonly relayerAccount: PrivateKeyAccount;

  constructor(private readonly configService: ConfigService) {
    const rpcUrl =
      this.configService.get<string>('BESU_RPC_URL') ?? 'http://127.0.0.1:8545';
    const chainId = Number(this.configService.get<string>('CHAIN_ID') ?? 1337);

    this.chain = defineChain({
      id: chainId,
      name: 'ZKVote Besu QBFT',
      nativeCurrency: {
        name: 'Ether',
        symbol: 'ETH',
        decimals: 18,
      },
      rpcUrls: {
        default: { http: [rpcUrl] },
      },
    });

    this.publicClient = createPublicClient({
      chain: this.chain,
      transport: http(rpcUrl),
    });

    const rawRelayerKey = (this.configService.get<string>(
      'RELAYER_PRIVATE_KEY',
    ) ?? DEFAULT_RELAYER_KEY) as Hex;

    this.relayerAccount = privateKeyToAccount(rawRelayerKey);

    this.walletClient = createWalletClient({
      account: this.relayerAccount,
      chain: this.chain,
      transport: http(rpcUrl),
    });
  }

  getPublicClient(): PublicClient {
    return this.publicClient;
  }

  getWalletClient(): WalletClient {
    return this.walletClient;
  }

  getRelayerAccount(): PrivateKeyAccount {
    return this.relayerAccount;
  }

  getChain(): Chain {
    return this.chain;
  }

  getChainId(): number {
    return this.chain.id;
  }

  getContractAddresses(): {
    electionManager: Address;
    votingContract: Address;
    resultsRegistry: Address;
    semaphoreContract: Address;
  } {
    return {
      electionManager: (this.configService.get<string>(
        'ELECTION_MANAGER_ADDRESS',
      ) ?? '0x0000000000000000000000000000000000000001') as Address,
      votingContract: (this.configService.get<string>(
        'VOTING_CONTRACT_ADDRESS',
      ) ?? '0x0000000000000000000000000000000000000002') as Address,
      resultsRegistry: (this.configService.get<string>(
        'RESULTS_REGISTRY_ADDRESS',
      ) ?? '0x0000000000000000000000000000000000000003') as Address,
      semaphoreContract: (this.configService.get<string>(
        'SEMAPHORE_CONTRACT_ADDRESS',
      ) ?? '0x0000000000000000000000000000000000000004') as Address,
    };
  }

  /**
   * Membaca konfigurasi pemilihan dari ElectionManager.sol jika kontrak sudah ter-deploy.
   * Mengembalikan null apabila node RPC belum aktif atau kontrak belum tersedia.
   */
  async readOnChainElection(
    electionId: number,
  ): Promise<OnChainElectionState | null> {
    const { electionManager } = this.getContractAddresses();
    try {
      const result = await this.publicClient.readContract({
        address: electionManager,
        abi: ELECTION_MANAGER_ABI,
        functionName: 'getElection',
        args: [BigInt(electionId)],
      });

      const [
        title,
        statusIndex,
        groupId,
        frozenMerkleRoot,
        encryptionKeyId,
        startTime,
        endTime,
      ] = result;

      const zeroBytes32 =
        '0x0000000000000000000000000000000000000000000000000000000000000000';

      return {
        title,
        statusIndex: Number(statusIndex),
        groupId: groupId.toString(),
        frozenMerkleRoot:
          frozenMerkleRoot && frozenMerkleRoot !== zeroBytes32
            ? BigInt(frozenMerkleRoot).toString()
            : null,
        encryptionKeyId:
          encryptionKeyId && encryptionKeyId !== zeroBytes32
            ? encryptionKeyId
            : null,
        startTime: new Date(Number(startTime) * 1000),
        endTime: new Date(Number(endTime) * 1000),
      };
    } catch (error) {
      this.logger.debug(
        `readOnChainElection(${electionId}) fallback ke konfigurasi lokal: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}

