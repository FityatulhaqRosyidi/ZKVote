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
import { resolveRequiredSecret } from '../common/config/security-config.util';

export const ELECTION_MANAGER_ABI = parseAbi([
  'function getElection(uint256 electionId) view returns (string title, uint8 status, uint256 groupId, bytes32 frozenMerkleRoot, bytes32 encryptionKeyId, uint256 startTime, uint256 endTime)',
  'event ElectionCreated(uint256 indexed electionId, uint256 indexed groupId, string title, uint256 startTime, uint256 endTime)',
  'event ElectionClosed(uint256 indexed electionId, uint256 timestamp)',
]);

export const ELECTION_MANAGER_STRUCT_ABI = parseAbi([
  'function getElection(uint256 electionId) view returns ((uint256 id, bytes32 keyId, uint256 merkleRoot, uint256 merkleTreeDepth, uint256 startTime, uint256 endTime, uint8 status, bool exists))',
]);

export const SEMAPHORE_ABI = parseAbi([
  'function getMerkleTreeRoot(uint256 groupId) view returns (uint256)',
  'event MemberAdded(uint256 indexed groupId, uint256 index, uint256 identityCommitment, uint256 merkleTreeRoot)',
]);

export const VOTING_CONTRACT_ABI = parseAbi([
  'function castVote(uint256 electionId, (uint8 version, bytes32 keyId, bytes iv, bytes wrappedKey, bytes ciphertext) ballot, (uint256 merkleTreeDepth, uint256 merkleTreeRoot, uint256 nullifier, uint256 message, uint256 scope, uint256[8] points) proof) external',
  'function nullifierUsed(uint256 electionId, uint256 nullifier) view returns (bool)',
  'event VoteCast(uint256 indexed electionId, uint256 indexed nullifier, bytes32 ballotHash, uint256 message, uint8 version, bytes32 keyId, bytes iv, bytes wrappedKey, bytes ciphertext)',
]);

export const RESULTS_REGISTRY_ABI = parseAbi([
  'function publishResults(uint256 electionId, uint256[] candidateIds, uint256[] voteCounts, uint256 invalidBallots, bytes32 auditHash) external',
  'function getResults(uint256 electionId) view returns ((uint256 electionId, uint256 totalBallots, uint256 invalidBallots, bytes32 auditHash, uint64 publishedAt, bool published, uint256[] candidateIds, uint256[] voteCounts))',
  'event ResultsPublished(uint256 indexed electionId, uint256 totalBallots, uint256 invalidBallots, bytes32 auditHash, uint64 publishedAt)',
]);

export interface OnChainElectionState {
  title: string;
  statusIndex: number;
  groupId: string;
  frozenMerkleRoot: string | null;
  merkleTreeDepth?: number;
  encryptionKeyId: string | null;
  startTime: Date;
  endTime: Date;
}

export interface OnChainPublishedResult {
  electionId: number;
  candidateCounts: bigint[];
  auditBundleHash: Hex;
  publishedAt?: number;
  published: boolean;
}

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
    const chainId = Number(this.configService.get<string>('CHAIN_ID') ?? 20261112);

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

    const rawRelayerKey = resolveRequiredSecret(
      this.configService,
      'RELAYER_PRIVATE_KEY',
      { minLength: 66 },
    ) as Hex;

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
   * Mendukung tuple ABI maupun struct ABI dari ElectionManager.sol (SC-04).
   * Mengembalikan null apabila node RPC belum aktif atau kontrak belum tersedia.
   */
  async readOnChainElection(
    electionId: number,
  ): Promise<OnChainElectionState | null> {
    const { electionManager } = this.getContractAddresses();
    const zeroBytes32 =
      '0x0000000000000000000000000000000000000000000000000000000000000000';

    try {
      const result = await this.publicClient.readContract({
        address: electionManager,
        abi: ELECTION_MANAGER_ABI,
        functionName: 'getElection',
        args: [BigInt(electionId)],
      });

      if (Array.isArray(result)) {
        const [
          title,
          statusIndex,
          groupId,
          frozenMerkleRoot,
          encryptionKeyId,
          startTime,
          endTime,
        ] = result;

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
      }
    } catch {
      // Lanjutkan ke fallback struct ABI
    }

    try {
      const structResult = (await this.publicClient.readContract({
        address: electionManager,
        abi: ELECTION_MANAGER_STRUCT_ABI,
        functionName: 'getElection',
        args: [BigInt(electionId)],
      })) as {
        id: bigint;
        keyId: Hex;
        merkleRoot: bigint;
        merkleTreeDepth: bigint;
        startTime: bigint;
        endTime: bigint;
        status: number;
        exists: boolean;
      };

      if (!structResult || !structResult.exists) {
        return null;
      }

      return {
        title: `Pemilihan #${electionId}`,
        statusIndex: Number(structResult.status),
        groupId: structResult.id.toString(),
        frozenMerkleRoot:
          structResult.merkleRoot && structResult.merkleRoot > 0n
            ? structResult.merkleRoot.toString()
            : null,
        merkleTreeDepth: Number(structResult.merkleTreeDepth),
        encryptionKeyId:
          structResult.keyId && structResult.keyId !== zeroBytes32
            ? structResult.keyId
            : null,
        startTime: new Date(Number(structResult.startTime) * 1000),
        endTime: new Date(Number(structResult.endTime) * 1000),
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

  /**
   * Membaca hasil perhitungan suara yang telah dipublikasikan di ResultsRegistry.sol (jika tersedia).
   */
  async readOnChainPublishedResult(
    electionId: number,
  ): Promise<OnChainPublishedResult | null> {
    const { resultsRegistry } = this.getContractAddresses();
    const zeroBytes32 =
      '0x0000000000000000000000000000000000000000000000000000000000000000';

    try {
      const result = (await this.publicClient.readContract({
        address: resultsRegistry,
        abi: RESULTS_REGISTRY_ABI,
        functionName: 'getResults',
        args: [BigInt(electionId)],
      })) as {
        electionId: bigint;
        totalBallots: bigint;
        invalidBallots: bigint;
        auditHash: Hex;
        publishedAt: bigint;
        published: boolean;
        candidateIds: readonly bigint[];
        voteCounts: readonly bigint[];
      };

      if (
        !result ||
        !result.published ||
        !result.auditHash ||
        result.auditHash === zeroBytes32
      ) {
        return null;
      }

      return {
        electionId,
        candidateCounts: [...result.voteCounts],
        auditBundleHash: result.auditHash,
        publishedAt: Number(result.publishedAt),
        published: result.published,
      };
    } catch {
      return null;
    }
  }
}

