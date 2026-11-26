import {
  Address,
  Chain,
  Hex,
  Log,
  PublicClient,
  TransactionReceipt,
  WalletClient,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  http,
  parseAbi,
} from 'viem';
import { PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { OracleEnv, env as defaultEnv } from '../config/env';
import {
  ElectionOnChainState,
  ElectionPhaseStatus,
} from '../types/snapshot';
import { validateIdentityCommitmentBound } from '../verifier/snapshot-verifier';

export const ELECTION_MANAGER_ABI = parseAbi([
  'function getElection(uint256 electionId) view returns (string title, uint8 status, uint256 groupId, bytes32 frozenMerkleRoot, bytes32 encryptionKeyId, uint256 startTime, uint256 endTime)',
  'function setMerkleRoot(uint256 electionId, uint256 merkleRoot, uint256 merkleTreeDepth) external',
  'function freezeMerkleRoot(uint256 electionId, bytes32 merkleRoot) external',
  'event ElectionCreated(uint256 indexed electionId, uint256 indexed groupId, string title, uint256 startTime, uint256 endTime)',
  'event ElectionClosed(uint256 indexed electionId, uint256 timestamp)',
  'event MerkleRootUpdated(uint256 indexed electionId, uint256 merkleRoot, uint256 merkleTreeDepth)',
]);

export const ELECTION_MANAGER_STRUCT_ABI = parseAbi([
  'function getElection(uint256 electionId) view returns ((uint256 id, bytes32 keyId, uint256 merkleRoot, uint256 merkleTreeDepth, uint256 startTime, uint256 endTime, uint8 status, bool exists))',
  'function setMerkleRoot(uint256 electionId, uint256 merkleRoot, uint256 merkleTreeDepth) external',
]);

export const SEMAPHORE_GROUP_ABI = parseAbi([
  'function addMember(uint256 groupId, uint256 identityCommitment) external',
  'function addMembers(uint256 groupId, uint256[] identityCommitments) external',
  'function getMerkleTreeRoot(uint256 groupId) view returns (uint256)',
  'function getMerkleTreeSize(uint256 groupId) view returns (uint256)',
  'event MemberAdded(uint256 indexed groupId, uint256 index, uint256 identityCommitment, uint256 merkleTreeRoot)',
  'event MembersAdded(uint256 indexed groupId, uint256 startIndex, uint256[] identityCommitments, uint256 merkleTreeRoot)',
  'function getMerkleTreeDepth(uint256 groupId) view returns (uint256)',
]);

const ONCHAIN_PHASE_MAP: Record<number, ElectionPhaseStatus> = {
  0: 'DRAFT',
  1: 'REGISTRATION',
  2: 'VOTING',
  3: 'CLOSED',
  4: 'FINALIZED',
};

const ZERO_BYTES32 =
  '0x0000000000000000000000000000000000000000000000000000000000000000';

export interface OnChainMemberAddedRecord {
  groupId: string;
  leafIndex: number;
  identityCommitment: string;
  newMerkleRoot: string;
  txHash: string;
  blockNumber: number;
}

export interface AddMemberTxResult {
  groupId: string;
  identityCommitment: string;
  txHash: string;
  blockNumber: number;
  leafIndex: number;
  newMerkleRoot: string;
  alreadyOnChain: boolean;
}

export interface SetMerkleRootTxResult {
  electionId: number;
  groupId: string;
  merkleRoot: string;
  merkleTreeDepth: number;
  txHash: string | null;
  blockNumber: number | null;
  alreadySynced: boolean;
}

export interface OracleBlockchainClientDependencies {
  config?: OracleEnv;
  publicClient?: Pick<
    PublicClient,
    'readContract' | 'waitForTransactionReceipt' | 'getLogs'
  >;
  walletClient?: Pick<WalletClient, 'writeContract'>;
  oracleAccount?: PrivateKeyAccount;
}

/**
 * Client blockchain berbasis viem untuk berinteraksi dengan ElectionManager
 * dan Semaphore Group Contract pada jaringan Hyperledger Besu QBFT.
 */
export class OracleBlockchainClient {
  private readonly config: OracleEnv;
  private readonly chain: Chain;
  private readonly publicClient: Pick<
    PublicClient,
    'readContract' | 'waitForTransactionReceipt' | 'getLogs'
  >;
  private readonly walletClient: Pick<WalletClient, 'writeContract'>;
  private readonly oracleAccount: PrivateKeyAccount;
  private readonly electionManagerAddress: Address;
  private readonly semaphoreContractAddress: Address;

  constructor(deps: OracleBlockchainClientDependencies = {}) {
    this.config = deps.config ?? defaultEnv;

    this.chain = defineChain({
      id: this.config.CHAIN_ID,
      name: 'ZKVote Besu QBFT',
      nativeCurrency: {
        name: 'Ether',
        symbol: 'ETH',
        decimals: 18,
      },
      rpcUrls: {
        default: { http: [this.config.BESU_RPC_URL] },
      },
    });

    this.oracleAccount =
      deps.oracleAccount ??
      privateKeyToAccount(this.config.ORACLE_PRIVATE_KEY as Hex);

    this.publicClient =
      deps.publicClient ??
      createPublicClient({
        chain: this.chain,
        transport: http(this.config.BESU_RPC_URL),
      });

    this.walletClient =
      deps.walletClient ??
      createWalletClient({
        account: this.oracleAccount,
        chain: this.chain,
        transport: http(this.config.BESU_RPC_URL),
      });

    this.electionManagerAddress = this.config
      .ELECTION_MANAGER_ADDRESS as Address;
    this.semaphoreContractAddress = this.config
      .SEMAPHORE_CONTRACT_ADDRESS as Address;
  }

  getOracleAddress(): Address {
    return this.oracleAccount.address;
  }

  getContractAddresses(): {
    electionManager: Address;
    semaphoreContract: Address;
  } {
    return {
      electionManager: this.electionManagerAddress,
      semaphoreContract: this.semaphoreContractAddress,
    };
  }

  /**
   * Membaca status pemilihan dari ElectionManager.sol untuk memvalidasi apakah
   * pemilihan masih dalam fase REGISTRATION dan Merkle root belum dibekukan.
   * Mendukung baik format tuple ABI maupun struct ABI dari ElectionManager.sol.
   */
  async getElectionOnChainState(
    electionId: number,
  ): Promise<ElectionOnChainState | null> {
    try {
      const result = await this.publicClient.readContract({
        address: this.electionManagerAddress,
        abi: ELECTION_MANAGER_ABI,
        functionName: 'getElection',
        args: [BigInt(electionId)],
      });

      if (Array.isArray(result)) {
        const [
          ,
          statusIndex,
          groupId,
          frozenMerkleRoot,
          ,
          startTime,
          endTime,
        ] = result as unknown as readonly [
          string,
          number,
          bigint,
          Hex,
          Hex,
          bigint,
          bigint,
        ];
        const phase = ONCHAIN_PHASE_MAP[Number(statusIndex)] ?? 'DRAFT';

        const normalizedFrozenRoot =
          frozenMerkleRoot &&
          String(frozenMerkleRoot) !== '0' &&
          String(frozenMerkleRoot).toLowerCase() !== ZERO_BYTES32
            ? BigInt(frozenMerkleRoot).toString()
            : null;

        return {
          electionId,
          groupId: groupId.toString(),
          phase,
          frozenMerkleRoot: normalizedFrozenRoot,
          startTime: startTime ? Number(startTime) : undefined,
          endTime: endTime ? Number(endTime) : undefined,
        };
      }
    } catch {
      // Fallback ke pembacaan struct ABI ElectionManager.sol (SC-04)
    }

    try {
      const structResult = (await this.publicClient.readContract({
        address: this.electionManagerAddress,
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

      const phase = ONCHAIN_PHASE_MAP[Number(structResult.status)] ?? 'DRAFT';
      const normalizedFrozenRoot =
        structResult.merkleRoot && structResult.merkleRoot > 0n
          ? structResult.merkleRoot.toString()
          : null;

      return {
        electionId,
        groupId: structResult.id.toString(),
        phase,
        frozenMerkleRoot: normalizedFrozenRoot,
        merkleTreeDepth: Number(structResult.merkleTreeDepth),
        startTime: Number(structResult.startTime),
        endTime: Number(structResult.endTime),
      };
    } catch {
      return null;
    }
  }

  /**
   * Membaca Merkle tree root aktif dari Semaphore Group Contract untuk groupId tertentu.
   */
  async getOnChainMerkleTreeRoot(groupId: string | bigint): Promise<string> {
    const root = (await this.publicClient.readContract({
      address: this.semaphoreContractAddress,
      abi: SEMAPHORE_GROUP_ABI,
      functionName: 'getMerkleTreeRoot',
      args: [BigInt(groupId)],
    })) as bigint;

    return root.toString();
  }

  /**
   * Membaca kedalaman (depth) Merkle tree dari Semaphore Group Contract untuk groupId tertentu.
   * Mengembalikan null apabila kontrak belum menyediakan view getMerkleTreeDepth.
   */
  async getOnChainMerkleTreeDepth(
    groupId: string | bigint,
  ): Promise<number | null> {
    try {
      const depth = (await this.publicClient.readContract({
        address: this.semaphoreContractAddress,
        abi: SEMAPHORE_GROUP_ABI,
        functionName: 'getMerkleTreeDepth',
        args: [BigInt(groupId)],
      })) as bigint;

      return Number(depth);
    } catch {
      return null;
    }
  }

  /**
   * Menetapkan dan membekukan Merkle tree root beserta depth pada ElectionManager.sol (OR-02).
   * Bersifat idempoten apabila root dan depth di ElectionManager sudah sama dengan nilai target.
   */
  async setElectionMerkleRootOnChain(params: {
    electionId: number;
    groupId: string | bigint;
    merkleRoot: string | bigint;
    merkleTreeDepth: number;
  }): Promise<SetMerkleRootTxResult> {
    const normalizedRoot = BigInt(params.merkleRoot);
    if (normalizedRoot <= 0n) {
      throw new Error(
        `Tidak dapat menetapkan Merkle root kosong/nol pada ElectionManager untuk electionId=${params.electionId}`,
      );
    }

    if (
      !Number.isInteger(params.merkleTreeDepth) ||
      params.merkleTreeDepth < 1 ||
      params.merkleTreeDepth > 32
    ) {
      throw new Error(
        `merkleTreeDepth tidak valid (${params.merkleTreeDepth}): harus berada pada rentang 1..32`,
      );
    }

    const currentState = await this.getElectionOnChainState(params.electionId);
    if (
      currentState &&
      currentState.frozenMerkleRoot === normalizedRoot.toString() &&
      (currentState.merkleTreeDepth === undefined ||
        currentState.merkleTreeDepth === params.merkleTreeDepth)
    ) {
      return {
        electionId: params.electionId,
        groupId: BigInt(params.groupId).toString(),
        merkleRoot: normalizedRoot.toString(),
        merkleTreeDepth: params.merkleTreeDepth,
        txHash: null,
        blockNumber: null,
        alreadySynced: true,
      };
    }

    const txHash = await this.walletClient.writeContract({
      account: this.oracleAccount,
      chain: this.chain,
      address: this.electionManagerAddress,
      abi: ELECTION_MANAGER_ABI,
      functionName: 'setMerkleRoot',
      args: [
        BigInt(params.electionId),
        normalizedRoot,
        BigInt(params.merkleTreeDepth),
      ],
    });

    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
    });

    if (receipt.status === 'reverted') {
      throw new Error(
        `Transaksi setMerkleRoot revert di ElectionManager (txHash=${txHash}, electionId=${params.electionId})`,
      );
    }

    return {
      electionId: params.electionId,
      groupId: BigInt(params.groupId).toString(),
      merkleRoot: normalizedRoot.toString(),
      merkleTreeDepth: params.merkleTreeDepth,
      txHash,
      blockNumber: Number(receipt.blockNumber),
      alreadySynced: false,
    };
  }

  /**
   * Menemukan daftar electionId yang aktif pada fase REGISTRATION dari event ElectionCreated on-chain (OR-03).
   */
  async discoverOnChainActiveElections(
    fromBlock: bigint = 0n,
  ): Promise<number[]> {
    try {
      const logs = await this.publicClient.getLogs({
        address: this.electionManagerAddress,
        event: ELECTION_MANAGER_ABI[3], // event ElectionCreated
        fromBlock,
        toBlock: 'latest',
      });

      const discoveredIds = new Set<number>();
      for (const log of logs) {
        try {
          const decoded = decodeEventLog({
            abi: ELECTION_MANAGER_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === 'ElectionCreated') {
            const id = Number(decoded.args.electionId);
            if (Number.isInteger(id) && id > 0) {
              discoveredIds.add(id);
            }
          }
        } catch {
          // Abaikan log yang tidak cocok
        }
      }

      const activeIds: number[] = [];
      for (const id of discoveredIds) {
        const state = await this.getElectionOnChainState(id);
        if (
          !state ||
          (state.phase === 'REGISTRATION' && !state.frozenMerkleRoot)
        ) {
          activeIds.push(id);
        }
      }
      return activeIds.sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  /**
   * Mengambil seluruh histori event MemberAdded untuk groupId tertentu dari smart contract.
   */
  async getMemberAddedEvents(
    groupId: string | bigint,
    fromBlock: bigint = 0n,
  ): Promise<OnChainMemberAddedRecord[]> {
    const normalizedGroupId = BigInt(groupId);
    const logs = await this.publicClient.getLogs({
      address: this.semaphoreContractAddress,
      event: SEMAPHORE_GROUP_ABI[4], // event MemberAdded
      args: {
        groupId: normalizedGroupId,
      },
      fromBlock,
      toBlock: 'latest',
    });

    const records: OnChainMemberAddedRecord[] = [];

    for (const log of logs) {
      const parsed = this.tryDecodeMemberAddedLog(log);
      if (parsed && BigInt(parsed.groupId) === normalizedGroupId) {
        records.push(parsed);
      }
    }

    records.sort((a, b) => a.leafIndex - b.leafIndex);
    return records;
  }

  /**
   * Pemeriksaan idempotensi: mengecek apakah identityCommitment sudah pernah
   * tercatat pada event MemberAdded di blockchain untuk groupId terkait.
   */
  async findExistingMemberOnChain(
    groupId: string | bigint,
    identityCommitment: string | bigint,
    fromBlock: bigint = 0n,
  ): Promise<OnChainMemberAddedRecord | null> {
    const normalizedCommitment = validateIdentityCommitmentBound(
      identityCommitment.toString(),
    );
    const events = await this.getMemberAddedEvents(groupId, fromBlock);
    return (
      events.find((e) => e.identityCommitment === normalizedCommitment) ?? null
    );
  }

  /**
   * Mendaftarkan satu identityCommitment ke Semaphore Group Contract.
   * Bersifat idempoten: jika komitmen sudah tercatat di event MemberAdded on-chain,
   * fungsi ini langsung mengembalikan data transaksi historisnya tanpa mengirim transaksi baru.
   */
  async registerCommitmentOnChain(
    groupId: string | bigint,
    identityCommitment: string | bigint,
    options: { fromBlock?: bigint } = {},
  ): Promise<AddMemberTxResult> {
    const normalizedGroupId = BigInt(groupId);
    const normalizedCommitment = validateIdentityCommitmentBound(
      identityCommitment.toString(),
    );

    // 1. Cek idempotensi terhadap event MemberAdded on-chain
    const existing = await this.findExistingMemberOnChain(
      normalizedGroupId,
      normalizedCommitment,
      options.fromBlock ?? 0n,
    );

    if (existing) {
      return {
        groupId: existing.groupId,
        identityCommitment: existing.identityCommitment,
        txHash: existing.txHash,
        blockNumber: existing.blockNumber,
        leafIndex: existing.leafIndex,
        newMerkleRoot: existing.newMerkleRoot,
        alreadyOnChain: true,
      };
    }

    // 2. Kirim transaksi addMember(groupId, identityCommitment)
    const txHash = await this.walletClient.writeContract({
      account: this.oracleAccount,
      chain: this.chain,
      address: this.semaphoreContractAddress,
      abi: SEMAPHORE_GROUP_ABI,
      functionName: 'addMember',
      args: [normalizedGroupId, BigInt(normalizedCommitment)],
    });

    // 3. Tunggu konfirmasi blok pada jaringan Besu QBFT
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
    });

    if (receipt.status === 'reverted') {
      throw new Error(
        `Transaksi addMember revert di blockchain (txHash=${txHash}, commitment=${normalizedCommitment})`,
      );
    }

    // 4. Ekstrak leafIndex & merkleTreeRoot dari log event MemberAdded
    const extracted = this.extractMemberAddedFromReceipt(
      receipt,
      normalizedGroupId,
      normalizedCommitment,
    );

    if (extracted) {
      return {
        groupId: normalizedGroupId.toString(),
        identityCommitment: normalizedCommitment,
        txHash,
        blockNumber: Number(receipt.blockNumber),
        leafIndex: extracted.leafIndex,
        newMerkleRoot: extracted.newMerkleRoot,
        alreadyOnChain: false,
      };
    }

    // Fallback apabila kontrak tidak memancarkan log standar: baca Merkle root terbaru
    const fallbackRoot = await this.getOnChainMerkleTreeRoot(normalizedGroupId);
    return {
      groupId: normalizedGroupId.toString(),
      identityCommitment: normalizedCommitment,
      txHash,
      blockNumber: Number(receipt.blockNumber),
      leafIndex: 0,
      newMerkleRoot: fallbackRoot,
      alreadyOnChain: false,
    };
  }

  /**
   * Mendaftarkan sekumpulan identityCommitment secara batch atau sekuensial dengan dukungan idempotensi.
   * Komitmen yang sudah tercatat on-chain tidak akan dikirim ulang ke smart contract.
   */
  async registerCommitmentsBatchOnChain(
    groupId: string | bigint,
    identityCommitments: Array<string | bigint>,
    options: {
      useBatchContractCall?: boolean;
      fromBlock?: bigint;
    } = {},
  ): Promise<AddMemberTxResult[]> {
    const normalizedGroupId = BigInt(groupId);
    const normalizedCommitments = identityCommitments.map((c, idx) =>
      validateIdentityCommitmentBound(c.toString(), idx),
    );

    if (normalizedCommitments.length === 0) {
      return [];
    }

    const existingEvents = await this.getMemberAddedEvents(
      normalizedGroupId,
      options.fromBlock ?? 0n,
    );
    const existingByCommitment = new Map<string, OnChainMemberAddedRecord>(
      existingEvents.map((e) => [e.identityCommitment, e]),
    );

    const resultsByCommitment = new Map<string, AddMemberTxResult>();
    const pendingCommitments: string[] = [];

    for (const commitment of normalizedCommitments) {
      const existing = existingByCommitment.get(commitment);
      if (existing) {
        resultsByCommitment.set(commitment, {
          groupId: existing.groupId,
          identityCommitment: existing.identityCommitment,
          txHash: existing.txHash,
          blockNumber: existing.blockNumber,
          leafIndex: existing.leafIndex,
          newMerkleRoot: existing.newMerkleRoot,
          alreadyOnChain: true,
        });
      } else if (!pendingCommitments.includes(commitment)) {
        pendingCommitments.push(commitment);
      }
    }

    if (pendingCommitments.length === 0) {
      return normalizedCommitments.map((c) => resultsByCommitment.get(c)!);
    }

    if (options.useBatchContractCall && pendingCommitments.length > 1) {
      const txHash = await this.walletClient.writeContract({
        account: this.oracleAccount,
        chain: this.chain,
        address: this.semaphoreContractAddress,
        abi: SEMAPHORE_GROUP_ABI,
        functionName: 'addMembers',
        args: [
          normalizedGroupId,
          pendingCommitments.map((c) => BigInt(c)),
        ],
      });

      const receipt = await this.publicClient.waitForTransactionReceipt({
        hash: txHash,
      });

      if (receipt.status === 'reverted') {
        throw new Error(
          `Transaksi batch addMembers revert di blockchain (txHash=${txHash})`,
        );
      }

      const parsedLogs = this.extractAllMembersFromBatchReceipt(
        receipt,
        normalizedGroupId,
        pendingCommitments,
      );

      for (const item of parsedLogs) {
        resultsByCommitment.set(item.identityCommitment, item);
      }
    } else {
      for (const commitment of pendingCommitments) {
        const singleResult = await this.registerCommitmentOnChain(
          normalizedGroupId,
          commitment,
          options,
        );
        resultsByCommitment.set(commitment, singleResult);
      }
    }

    return normalizedCommitments.map((c) => {
      const found = resultsByCommitment.get(c);
      if (!found) {
        throw new Error(
          `Gagal memperoleh hasil konfirmasi on-chain untuk identityCommitment=${c}`,
        );
      }
      return found;
    });
  }

  private extractMemberAddedFromReceipt(
    receipt: TransactionReceipt,
    expectedGroupId: bigint,
    expectedCommitment: string,
  ): { leafIndex: number; newMerkleRoot: string } | null {
    for (const log of receipt.logs) {
      const decoded = this.tryDecodeMemberAddedLog(log, receipt);
      if (
        decoded &&
        BigInt(decoded.groupId) === expectedGroupId &&
        decoded.identityCommitment === expectedCommitment
      ) {
        return {
          leafIndex: decoded.leafIndex,
          newMerkleRoot: decoded.newMerkleRoot,
        };
      }
    }
    return null;
  }

  private extractAllMembersFromBatchReceipt(
    receipt: TransactionReceipt,
    expectedGroupId: bigint,
    pendingCommitments: string[],
  ): AddMemberTxResult[] {
    const results: AddMemberTxResult[] = [];
    const blockNumber = Number(receipt.blockNumber);
    const txHash = receipt.transactionHash;

    // 1. Cek apakah kontrak memancarkan event MemberAdded individual
    for (const log of receipt.logs) {
      const decoded = this.tryDecodeMemberAddedLog(log, receipt);
      if (decoded && BigInt(decoded.groupId) === expectedGroupId) {
        results.push({
          groupId: expectedGroupId.toString(),
          identityCommitment: decoded.identityCommitment,
          txHash,
          blockNumber,
          leafIndex: decoded.leafIndex,
          newMerkleRoot: decoded.newMerkleRoot,
          alreadyOnChain: false,
        });
      }
    }

    if (results.length === pendingCommitments.length) {
      return results;
    }

    // 2. Cek apakah kontrak memancarkan event MembersAdded kolektif
    for (const log of receipt.logs) {
      try {
        const decoded = decodeEventLog({
          abi: SEMAPHORE_GROUP_ABI,
          data: log.data,
          topics: log.topics,
        });

        if (
          decoded.eventName === 'MembersAdded' &&
          decoded.args.groupId === expectedGroupId
        ) {
          const startIndex = Number(decoded.args.startIndex);
          const merkleRoot = decoded.args.merkleTreeRoot.toString();
          const commitments = decoded.args.identityCommitments;

          return commitments.map((c, idx) => ({
            groupId: expectedGroupId.toString(),
            identityCommitment: c.toString(),
            txHash,
            blockNumber,
            leafIndex: startIndex + idx,
            newMerkleRoot: merkleRoot,
            alreadyOnChain: false,
          }));
        }
      } catch {
        // Lanjutkan ke log berikutnya
      }
    }

    return results;
  }

  private tryDecodeMemberAddedLog(
    log: Log,
    receipt?: TransactionReceipt,
  ): OnChainMemberAddedRecord | null {
    try {
      const decoded = decodeEventLog({
        abi: SEMAPHORE_GROUP_ABI,
        data: log.data,
        topics: log.topics,
      });

      if (decoded.eventName !== 'MemberAdded') {
        return null;
      }

      const txHash =
        log.transactionHash ?? receipt?.transactionHash ?? '0x';
      const blockNumber = Number(
        log.blockNumber ?? receipt?.blockNumber ?? 0n,
      );

      return {
        groupId: decoded.args.groupId.toString(),
        leafIndex: Number(decoded.args.index),
        identityCommitment: decoded.args.identityCommitment.toString(),
        newMerkleRoot: decoded.args.merkleTreeRoot.toString(),
        txHash,
        blockNumber,
      };
    } catch {
      return null;
    }
  }
}

