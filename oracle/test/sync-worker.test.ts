import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Group } from '@semaphore-protocol/core';
import { Wallet } from 'ethers';
import {
  Address,
  Hex,
  Log,
  TransactionReceipt,
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiParameters,
} from 'viem';
import {
  OracleBlockchainClient,
  SEMAPHORE_GROUP_ABI,
} from '../src/clients/blockchain-client';
import { ExternalEligibilitySourceClient } from '../src/clients/external-source';
import {
  RegistryHttpError,
  VoterRegistryClient,
} from '../src/clients/registry-client';
import { createRegistryMockFetch } from '../../registry-mock/src/server';
import { OracleStateStore } from '../src/state/oracle-state';
import { MerkleRootReconciler } from '../src/sync/root-reconciler';
import {
  EligibilitySyncWorker,
  SyncLogEntry,
} from '../src/sync/sync-worker';
import {
  ElectionPhaseStatus,
  OracleConfirmationPayload,
  SignedEligibilitySnapshot,
} from '../src/types/snapshot';
import {
  SnapshotVerifier,
  signEligibilitySnapshot,
} from '../src/verifier/snapshot-verifier';

const REGISTRY_SIGNER_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const REGISTRY_SIGNER_ADDRESS = new Wallet(REGISTRY_SIGNER_PRIVATE_KEY).address;
const ORACLE_API_KEY = 'zkvote-oracle-secret-key';
const SEMAPHORE_ADDRESS: Address =
  '0x0000000000000000000000000000000000000004';

const FIXED_NOW = 1_760_000_000;

interface SimulatedVoterRegistrationRow {
  id: string;
  voterId: string;
  electionId: number;
  identityCommitment: string;
  status: 'PENDING_APPROVAL' | 'REGISTERED';
  leafIndex: number | null;
  onChainTxHash: string | null;
  onChainConfirmedAt: string | null;
}

function createMemberAddedEventLog(params: {
  groupId: bigint;
  index: bigint;
  identityCommitment: bigint;
  merkleTreeRoot: bigint;
  txHash: Hex;
  blockNumber: bigint;
}): Log<bigint, number, false> {
  const topics = encodeEventTopics({
    abi: SEMAPHORE_GROUP_ABI,
    eventName: 'MemberAdded',
    args: {
      groupId: params.groupId,
    },
  }) as [Hex, ...Hex[]];

  const data = encodeAbiParameters(
    parseAbiParameters(
      'uint256 index, uint256 identityCommitment, uint256 merkleTreeRoot',
    ),
    [params.index, params.identityCommitment, params.merkleTreeRoot],
  );

  return {
    address: SEMAPHORE_ADDRESS,
    blockHash: ('0x' + 'aa'.repeat(32)) as Hex,
    blockNumber: params.blockNumber,
    data,
    logIndex: 0,
    transactionHash: params.txHash,
    transactionIndex: 0,
    removed: false,
    topics,
  };
}

function createSimulatedEnvironment(options?: {
  initialPhase?: ElectionPhaseStatus;
  frozenMerkleRoot?: Hex;
}) {
  const registrations: SimulatedVoterRegistrationRow[] = [];
  const processedSnapshotVersions = new Set<number>();
  let snapshotVersionCounter = 0;

  const onChainGroup = new Group();
  const onChainLogs: Array<Log<bigint, number, false>> = [];
  let writeContractCallCount = 0;
  let currentPhase: ElectionPhaseStatus =
    options?.initialPhase ?? 'REGISTRATION';
  let currentFrozenRoot: Hex =
    options?.frozenMerkleRoot ?? (('0x' + '00'.repeat(32)) as Hex);

  let failConfirmTimes = 0;
  let failSnapshotTimes = 0;
  let tamperNextSnapshot = false;

  const phaseToStatusIndex: Record<ElectionPhaseStatus, number> = {
    DRAFT: 0,
    REGISTRATION: 1,
    VOTING: 2,
    CLOSED: 3,
    FINALIZED: 4,
  };

  // Simulasi endpoint HTTP Backend Voter Registry API (/api/registry/oracle/*)
  const mockRegistryFetch: typeof fetch = async (input, init) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);

    if (headers.get('x-oracle-api-key') !== ORACLE_API_KEY) {
      return new Response(
        JSON.stringify({ message: 'Oracle API key tidak valid' }),
        { status: 401 },
      );
    }

    const snapshotMatch = url.pathname.match(/\/oracle\/snapshot\/(\d+)$/);
    if (method === 'GET' && snapshotMatch) {
      if (failSnapshotTimes > 0) {
        failSnapshotTimes--;
        return new Response(
          JSON.stringify({ message: 'Database connection timeout' }),
          { status: 503 },
        );
      }

      const electionId = Number(snapshotMatch[1]);
      const pending = registrations.filter(
        (r) => r.electionId === electionId && r.status === 'PENDING_APPROVAL',
      );

      snapshotVersionCounter++;
      const signedSnapshot = await signEligibilitySnapshot(
        {
          electionId,
          groupId: '1',
          version: snapshotVersionCounter,
          issuedAt: FIXED_NOW - 5,
          expiresAt: FIXED_NOW + 295,
          commitments: pending.map((r) => ({
            registrationId: r.id,
            identityCommitment: r.identityCommitment,
            externalId: r.voterId,
          })),
        },
        REGISTRY_SIGNER_PRIVATE_KEY,
      );

      if (tamperNextSnapshot && signedSnapshot.commitments.length > 0) {
        tamperNextSnapshot = false;
        const tampered: SignedEligibilitySnapshot = {
          ...signedSnapshot,
          commitments: [
            {
              ...signedSnapshot.commitments[0],
              identityCommitment: '99999999999999999999999',
            },
            ...signedSnapshot.commitments.slice(1),
          ],
        };
        return new Response(JSON.stringify(tampered), { status: 200 });
      }

      return new Response(JSON.stringify(signedSnapshot), { status: 200 });
    }

    if (method === 'POST' && url.pathname.endsWith('/oracle/confirm')) {
      if (failConfirmTimes > 0) {
        failConfirmTimes--;
        return new Response(
          JSON.stringify({ message: 'Simulated Backend 503 error' }),
          { status: 503 },
        );
      }

      const payload = JSON.parse(
        String(init?.body ?? '{}'),
      ) as OracleConfirmationPayload;

      const updatedRecords = [];
      for (const item of payload.confirmations) {
        const reg = registrations.find(
          (r) =>
            r.electionId === payload.electionId &&
            r.identityCommitment === item.identityCommitment,
        );
        if (!reg) {
          return new Response(
            JSON.stringify({ message: 'Registration not found' }),
            { status: 404 },
          );
        }

        reg.status = 'REGISTERED';
        reg.leafIndex = item.leafIndex;
        reg.onChainTxHash = item.txHash;
        reg.onChainConfirmedAt = new Date(FIXED_NOW * 1000).toISOString();

        updatedRecords.push({
          registrationId: reg.id,
          identityCommitment: reg.identityCommitment,
          status: reg.status,
          leafIndex: reg.leafIndex,
          onChainTxHash: reg.onChainTxHash,
          onChainConfirmedAt: reg.onChainConfirmedAt,
        });
      }

      if (payload.snapshotVersion !== undefined) {
        processedSnapshotVersions.add(payload.snapshotVersion);
      }

      return new Response(
        JSON.stringify({
          electionId: payload.electionId,
          snapshotVersion: payload.snapshotVersion,
          confirmedCount: updatedRecords.length,
          confirmations: updatedRecords,
        }),
        { status: 200 },
      );
    }

    return new Response(JSON.stringify({ message: 'Not Found' }), {
      status: 404,
    });
  };

  // Simulasi smart contract ElectionManager & SemaphoreGroup di Besu QBFT
  const mockPublicClient = {
    readContract: async ({
      functionName,
    }: {
      functionName: string;
    }): Promise<unknown> => {
      if (functionName === 'getMerkleTreeRoot') {
        return onChainGroup.size === 0 ? 0n : BigInt(onChainGroup.root);
      }
      if (functionName === 'getElection') {
        return [
          'Pemilihan Ketua BEM KM 2026',
          phaseToStatusIndex[currentPhase],
          1n,
          currentFrozenRoot,
          ('0x' + '11'.repeat(32)) as Hex,
          BigInt(FIXED_NOW - 3600),
          BigInt(FIXED_NOW + 86400),
        ] as const;
      }
      throw new Error(`Fungsi smart contract tidak dikenal: ${functionName}`);
    },
    getLogs: async (): Promise<Array<Log<bigint, number, false>>> => {
      return [...onChainLogs];
    },
    waitForTransactionReceipt: async ({
      hash,
    }: {
      hash: Hex;
    }): Promise<TransactionReceipt> => {
      const logsForTx = onChainLogs.filter((l) => l.transactionHash === hash);
      return {
        blockHash: ('0x' + 'bb'.repeat(32)) as Hex,
        blockNumber: logsForTx[0]?.blockNumber ?? 100n,
        contractAddress: null,
        cumulativeGasUsed: 50000n,
        effectiveGasPrice: 1000000000n,
        from: '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
        gasUsed: 50000n,
        logs: logsForTx,
        logsBloom: ('0x' + '00'.repeat(256)) as Hex,
        status: 'success',
        to: SEMAPHORE_ADDRESS,
        transactionHash: hash,
        transactionIndex: 0,
        type: 'eip1559',
      };
    },
  };

  const mockWalletClient = {
    writeContract: async ({
      functionName,
      args,
    }: {
      functionName: string;
      args?: readonly unknown[];
    }): Promise<Hex> => {
      writeContractCallCount++;
      const txHash = (`0x${writeContractCallCount
        .toString(16)
        .padStart(64, '0')}`) as Hex;
      const blockNumber = BigInt(500 + writeContractCallCount);

      if (functionName === 'addMember') {
        const [groupIdArg, commitmentArg] = args as [bigint, bigint];
        const leafIndex = BigInt(onChainGroup.size);
        onChainGroup.addMember(commitmentArg);
        onChainLogs.push(
          createMemberAddedEventLog({
            groupId: groupIdArg,
            index: leafIndex,
            identityCommitment: commitmentArg,
            merkleTreeRoot: BigInt(onChainGroup.root),
            txHash,
            blockNumber,
          }),
        );
        return txHash;
      }

      if (functionName === 'addMembers') {
        const [groupIdArg, commitmentsArg] = args as [bigint, bigint[]];
        for (const c of commitmentsArg) {
          const leafIndex = BigInt(onChainGroup.size);
          onChainGroup.addMember(c);
          onChainLogs.push(
            createMemberAddedEventLog({
              groupId: groupIdArg,
              index: leafIndex,
              identityCommitment: c,
              merkleTreeRoot: BigInt(onChainGroup.root),
              txHash,
              blockNumber,
            }),
          );
        }
        return txHash;
      }

      if (functionName === 'setMerkleRoot') {
        const [, merkleRootArg] = args as [bigint, bigint, bigint];
        currentFrozenRoot =
          `0x${merkleRootArg.toString(16).padStart(64, '0')}` as Hex;
        return txHash;
      }

      throw new Error(`Fungsi writeContract tidak dikenal: ${functionName}`);
    },
  };

  return {
    registrations,
    processedSnapshotVersions,
    onChainGroup,
    getWriteContractCallCount: () => writeContractCallCount,
    setPhase: (phase: ElectionPhaseStatus) => {
      currentPhase = phase;
    },
    setFailConfirmTimes: (n: number) => {
      failConfirmTimes = n;
    },
    setFailSnapshotTimes: (n: number) => {
      failSnapshotTimes = n;
    },
    setTamperNextSnapshot: (v: boolean) => {
      tamperNextSnapshot = v;
    },
    mockRegistryFetch,
    mockPublicClient,
    mockWalletClient,
  };
}

describe('VoterRegistryClient & EligibilitySyncWorker — Integrasi End-to-End', () => {
  it('menjalankan alur penuh: registrasi komitmen di Backend -> signed snapshot -> verifikasi -> transaksi addMember -> rekonsiliasi Merkle root -> konfirmasi status REGISTERED', async () => {
    const sim = createSimulatedEnvironment();

    // 1. Tiga pemilih yang berhak mendaftarkan identityCommitment di Voter Registry
    sim.registrations.push(
      {
        id: 'reg-voter-1',
        voterId: '13521001',
        electionId: 1,
        identityCommitment: '100000000000000000001',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
      {
        id: 'reg-voter-2',
        voterId: '13521002',
        electionId: 1,
        identityCommitment: '200000000000000000002',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
      {
        id: 'reg-voter-3',
        voterId: '13521003',
        electionId: 1,
        identityCommitment: '300000000000000000003',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
    );

    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });

    const registryClient = new VoterRegistryClient({
      baseUrl: 'http://127.0.0.1:3001/api/registry',
      apiKey: ORACLE_API_KEY,
      fetchFn: sim.mockRegistryFetch,
      retryOptions: { maxRetries: 2, initialDelayMs: 1 },
    });

    const blockchainClient = new OracleBlockchainClient({
      publicClient: sim.mockPublicClient as never,
      walletClient: sim.mockWalletClient as never,
    });

    const reconciler = new MerkleRootReconciler(blockchainClient);
    const logs: SyncLogEntry[] = [];

    const worker = new EligibilitySyncWorker({
      registryClient,
      blockchainClient,
      verifier,
      stateStore,
      reconciler,
      batchSize: 2, // Uji pemrosesan dalam 2 batch (2 + 1 komitmen)
      nowFn: () => FIXED_NOW,
      retryOptions: { maxRetries: 2, initialDelayMs: 1 },
      logger: (entry) => logs.push(entry),
    });

    // 2. Jalankan siklus sinkronisasi pertama
    const cycle1 = await worker.syncElectionOnce(1);

    assert.equal(cycle1.status, 'PROCESSED');
    assert.equal(cycle1.snapshotVersion, 1);
    assert.equal(cycle1.processedCount, 3);
    assert.equal(cycle1.newlyAddedOnChainCount, 3);
    assert.equal(cycle1.recoveredIdempotentCount, 0);
    assert.equal(sim.getWriteContractCallCount(), 3);

    // Pastikan rekonsiliasi Merkle tree lokal vs smart contract cocok
    assert.ok(cycle1.reconciliation);
    assert.equal(cycle1.reconciliation.matched, true);
    assert.equal(cycle1.reconciliation.resyncedFromChain, false);
    assert.equal(
      cycle1.reconciliation.onChainRoot,
      sim.onChainGroup.root.toString(),
    );

    // Pastikan seluruh baris di Voter Database telah berubah menjadi REGISTERED lengkap dengan txHash & leafIndex
    for (let i = 0; i < 3; i++) {
      assert.equal(sim.registrations[i].status, 'REGISTERED');
      assert.equal(sim.registrations[i].leafIndex, i);
      assert.ok(sim.registrations[i].onChainTxHash?.startsWith('0x'));
      assert.ok(sim.registrations[i].onChainConfirmedAt);
    }
    assert.ok(sim.processedSnapshotVersions.has(1));
    assert.equal(stateStore.getLastProcessedVersion(1), 1);

    // 3. Siklus berikutnya ketika tidak ada lagi komitmen PENDING_APPROVAL
    const cycle2 = await worker.syncElectionOnce(1);
    assert.equal(cycle2.status, 'IDLE_EMPTY_SNAPSHOT');
    assert.equal(cycle2.snapshotVersion, 2);
    assert.equal(cycle2.processedCount, 0);
    assert.equal(sim.getWriteContractCallCount(), 3);
  });

  it('menangani skenario pemulihan idempoten ketika transaksi addMember sudah berhasil namun callback ke Backend sempat gagal', async () => {
    const sim = createSimulatedEnvironment();

    sim.registrations.push(
      {
        id: 'reg-idem-1',
        voterId: '13521004',
        electionId: 1,
        identityCommitment: '400000000000000000004',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
      {
        id: 'reg-idem-2',
        voterId: '13521005',
        electionId: 1,
        identityCommitment: '500000000000000000005',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
    );

    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });

    const registryClient = new VoterRegistryClient({
      baseUrl: 'http://127.0.0.1:3001/api/registry',
      apiKey: ORACLE_API_KEY,
      fetchFn: sim.mockRegistryFetch,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
    });

    const blockchainClient = new OracleBlockchainClient({
      publicClient: sim.mockPublicClient as never,
      walletClient: sim.mockWalletClient as never,
    });

    const worker = new EligibilitySyncWorker({
      registryClient,
      blockchainClient,
      verifier,
      stateStore,
      nowFn: () => FIXED_NOW,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
      logger: () => {},
    });

    // Siklus 1: paksa endpoint POST /oracle/confirm gagal (HTTP 503) setelah addMember sukses di blockchain
    sim.setFailConfirmTimes(1);
    await assert.rejects(
      () => worker.syncElectionOnce(1),
      (err: unknown) =>
        err instanceof RegistryHttpError && err.statusCode === 503,
    );

    // Komitmen sudah masuk ke grup Semaphore on-chain (2 tx), namun status di DB masih PENDING_APPROVAL
    assert.equal(sim.getWriteContractCallCount(), 2);
    assert.equal(sim.registrations[0].status, 'PENDING_APPROVAL');
    assert.equal(sim.registrations[1].status, 'PENDING_APPROVAL');

    // Siklus 2: Backend mengeluarkan snapshot version 2 dengan komitmen yang sama;
    // Oracle harus mendeteksi komitmen sudah ada di event MemberAdded tanpa mengirim tx baru!
    const recoveryCycle = await worker.syncElectionOnce(1);

    assert.equal(recoveryCycle.status, 'PROCESSED');
    assert.equal(recoveryCycle.snapshotVersion, 2);
    assert.equal(recoveryCycle.newlyAddedOnChainCount, 0);
    assert.equal(recoveryCycle.recoveredIdempotentCount, 2);
    assert.equal(
      sim.getWriteContractCallCount(),
      2,
      'Tidak boleh ada transaksi addMember tambahan saat pemulihan idempoten',
    );

    assert.equal(sim.registrations[0].status, 'REGISTERED');
    assert.equal(sim.registrations[0].leafIndex, 0);
    assert.equal(sim.registrations[1].status, 'REGISTERED');
    assert.equal(sim.registrations[1].leafIndex, 1);
  });

  it('melakukan retry dengan exponential backoff saat terjadi gangguan jaringan sementara pada Registry API', async () => {
    const sim = createSimulatedEnvironment();

    sim.registrations.push({
      id: 'reg-retry-1',
      voterId: '13521006',
      electionId: 1,
      identityCommitment: '600000000000000000006',
      status: 'PENDING_APPROVAL',
      leafIndex: null,
      onChainTxHash: null,
      onChainConfirmedAt: null,
    });

    // Paksa 2 kegagalan pertama pada GET /oracle/snapshot/1 dan 1 kegagalan pada POST /oracle/confirm
    sim.setFailSnapshotTimes(2);
    sim.setFailConfirmTimes(1);

    const recordedDelays: number[] = [];
    const retryOptions = {
      maxRetries: 3,
      initialDelayMs: 10,
      backoffFactor: 2,
      sleepFn: async (ms: number) => {
        recordedDelays.push(ms);
      },
    };

    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });

    const registryClient = new VoterRegistryClient({
      baseUrl: 'http://127.0.0.1:3001/api/registry',
      apiKey: ORACLE_API_KEY,
      fetchFn: sim.mockRegistryFetch,
      retryOptions,
    });

    const blockchainClient = new OracleBlockchainClient({
      publicClient: sim.mockPublicClient as never,
      walletClient: sim.mockWalletClient as never,
    });

    const worker = new EligibilitySyncWorker({
      registryClient,
      blockchainClient,
      verifier,
      stateStore,
      nowFn: () => FIXED_NOW,
      retryOptions,
      logger: () => {},
    });

    const result = await worker.syncElectionOnce(1);

    assert.equal(result.status, 'PROCESSED');
    assert.equal(result.processedCount, 1);
    assert.equal(sim.registrations[0].status, 'REGISTERED');
    // 2 retry untuk GET snapshot (10ms, 20ms) + 1 retry untuk POST confirm (10ms)
    assert.deepEqual(recordedDelays, [10, 20, 10]);
  });

  it('menolak snapshot yang dimodifikasi (SECURITY_WARN) dan menghentikan sinkronisasi ketika pemilihan sudah berpindah ke fase VOTING', async () => {
    const sim = createSimulatedEnvironment();

    sim.registrations.push({
      id: 'reg-sec-1',
      voterId: '13521007',
      electionId: 1,
      identityCommitment: '700000000000000000007',
      status: 'PENDING_APPROVAL',
      leafIndex: null,
      onChainTxHash: null,
      onChainConfirmedAt: null,
    });

    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });

    const registryClient = new VoterRegistryClient({
      baseUrl: 'http://127.0.0.1:3001/api/registry',
      apiKey: ORACLE_API_KEY,
      fetchFn: sim.mockRegistryFetch,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
    });

    const blockchainClient = new OracleBlockchainClient({
      publicClient: sim.mockPublicClient as never,
      walletClient: sim.mockWalletClient as never,
    });

    const logs: SyncLogEntry[] = [];
    const worker = new EligibilitySyncWorker({
      registryClient,
      blockchainClient,
      verifier,
      stateStore,
      electionIds: [1],
      nowFn: () => FIXED_NOW,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
      logger: (entry) => logs.push(entry),
    });

    // 1. Snapshot dimodifikasi di tengah jalan -> harus ditolak dengan SECURITY_WARN tanpa transaksi on-chain
    sim.setTamperNextSnapshot(true);
    const tamperedCycle = await worker.syncElectionOnce(1);

    assert.equal(tamperedCycle.status, 'REJECTED_SNAPSHOT');
    assert.equal(tamperedCycle.errorCode, 'HASH_MISMATCH');
    assert.equal(sim.getWriteContractCallCount(), 0);
    assert.ok(logs.some((l) => l.event === 'SECURITY_WARN'));

    // 2. Pemilihan di ElectionManager beralih ke fase VOTING -> Oracle harus menghentikan pendaftaran untuk electionId=1
    sim.setPhase('VOTING');
    const votingPhaseCycle = await worker.syncElectionOnce(1);

    assert.equal(votingPhaseCycle.status, 'REGISTRATION_CLOSED');
    assert.equal(votingPhaseCycle.errorCode, 'ELECTION_NOT_IN_REGISTRATION');
    assert.equal(sim.getWriteContractCallCount(), 0);
    assert.deepEqual(worker.getActiveElectionIds(), []);
  });

  it('memverifikasi kelayakan setiap komitmen terhadap sumber DPT eksternal (OR-01) dan menolak pemilih tidak berhak sebelum transaksi on-chain', async () => {
    const sim = createSimulatedEnvironment();
    const externalSourceClient = new ExternalEligibilitySourceClient(
      'http://127.0.0.1:3002',
      createRegistryMockFetch(),
    );

    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });
    const registryClient = new VoterRegistryClient({
      baseUrl: 'http://127.0.0.1:3001/api/registry',
      apiKey: ORACLE_API_KEY,
      fetchFn: sim.mockRegistryFetch,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
    });
    const blockchainClient = new OracleBlockchainClient({
      publicClient: sim.mockPublicClient as never,
      walletClient: sim.mockWalletClient as never,
    });

    const worker = new EligibilitySyncWorker({
      registryClient,
      blockchainClient,
      externalSourceClient,
      requireExternalEligibility: true,
      verifier,
      stateStore,
      nowFn: () => FIXED_NOW,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
      logger: () => {},
    });

    // 1. Jika ada pemilih cuti / tidak berhak (13521099) lolos ke snapshot, Oracle wajib menolak sebelum writeContract
    sim.registrations.push({
      id: 'reg-ineligible-ext',
      voterId: '13521099',
      electionId: 1,
      identityCommitment: '800000000000000000008',
      status: 'PENDING_APPROVAL',
      leafIndex: null,
      onChainTxHash: null,
      onChainConfirmedAt: null,
    });

    const rejectedCycle = await worker.syncElectionOnce(1);
    assert.equal(rejectedCycle.status, 'REJECTED_SNAPSHOT');
    assert.equal(rejectedCycle.errorCode, 'EXTERNAL_ELIGIBILITY_REJECTED');
    assert.equal(sim.getWriteContractCallCount(), 0);

    // 2. Ganti dengan pemilih sah di DPT eksternal (13521001) -> lolos verifikasi & masuk ke Semaphore Group
    sim.registrations.length = 0;
    sim.registrations.push({
      id: 'reg-eligible-ext',
      voterId: '13521001',
      electionId: 1,
      identityCommitment: '810000000000000000008',
      status: 'PENDING_APPROVAL',
      leafIndex: null,
      onChainTxHash: null,
      onChainConfirmedAt: null,
    });

    const acceptedCycle = await worker.syncElectionOnce(1);
    assert.equal(acceptedCycle.status, 'PROCESSED');
    assert.equal(acceptedCycle.processedCount, 1);
    assert.equal(sim.getWriteContractCallCount(), 1);
  });

  it('menghubungkan Semaphore Group Merkle root & depth ke ElectionManager.setMerkleRoot() secara konsisten dan idempoten (OR-02)', async () => {
    const sim = createSimulatedEnvironment();
    sim.registrations.push(
      {
        id: 'reg-root-1',
        voterId: '13521001',
        electionId: 1,
        identityCommitment: '910000000000000000001',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
      {
        id: 'reg-root-2',
        voterId: '13521002',
        electionId: 1,
        identityCommitment: '920000000000000000002',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      },
    );

    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });
    const registryClient = new VoterRegistryClient({
      baseUrl: 'http://127.0.0.1:3001/api/registry',
      apiKey: ORACLE_API_KEY,
      fetchFn: sim.mockRegistryFetch,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
    });
    const blockchainClient = new OracleBlockchainClient({
      publicClient: sim.mockPublicClient as never,
      walletClient: sim.mockWalletClient as never,
    });

    const worker = new EligibilitySyncWorker({
      registryClient,
      blockchainClient,
      verifier,
      stateStore,
      nowFn: () => FIXED_NOW,
      retryOptions: { maxRetries: 0, initialDelayMs: 1 },
      logger: () => {},
    });

    const cycle = await worker.syncElectionOnce(1);
    assert.equal(cycle.status, 'PROCESSED');
    assert.equal(sim.getWriteContractCallCount(), 2);

    // Sinkronisasi & bekukan Merkle root resmi ke ElectionManager sebelum fase voting
    const freezeRes = await worker.syncAndFreezeElectionMerkleRoot(1);
    assert.equal(freezeRes.alreadySynced, false);
    assert.equal(freezeRes.merkleRoot, sim.onChainGroup.root.toString());
    assert.ok(freezeRes.merkleTreeDepth >= 1);
    assert.ok(freezeRes.txHash?.startsWith('0x'));
    assert.equal(sim.getWriteContractCallCount(), 3);

    // Panggilan kedua bersifat idempoten karena root di ElectionManager sudah cocok
    const secondFreezeRes = await worker.syncAndFreezeElectionMerkleRoot(1);
    assert.equal(secondFreezeRes.alreadySynced, true);
    assert.equal(secondFreezeRes.txHash, null);
    assert.equal(sim.getWriteContractCallCount(), 3);
  });

  it('menemukan pemilihan aktif secara dinamis (OR-03) serta mempertahankan state dan memulihkan partial callback setelah restart (OR-04 & T10)', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'zkvote-oracle-test-'));
    const stateFilePath = join(tempDir, 'oracle-state.json');

    try {
      const sim = createSimulatedEnvironment();
      sim.registrations.push({
        id: 'reg-restart-1',
        voterId: '13521001',
        electionId: 1,
        identityCommitment: '930000000000000000001',
        status: 'PENDING_APPROVAL',
        leafIndex: null,
        onChainTxHash: null,
        onChainConfirmedAt: null,
      });

      const customFetch: typeof fetch = async (input, init) => {
        const urlStr =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (urlStr.endsWith('/oracle/elections')) {
          return new Response(
            JSON.stringify([
              {
                electionId: 1,
                status: 'REGISTRATION',
                frozenMerkleRoot: null,
              },
              {
                electionId: 2,
                status: 'REGISTRATION',
                frozenMerkleRoot: null,
              },
              {
                electionId: 3,
                status: 'VOTING',
                frozenMerkleRoot: '12345',
              },
            ]),
            { status: 200 },
          );
        }
        return sim.mockRegistryFetch(input, init);
      };

      // Instance 1 sebelum restart: gagal saat callback POST /oracle/confirm setelah addMember on-chain berhasil
      const stateStore1 = new OracleStateStore({ stateFilePath });
      const verifier1 = new SnapshotVerifier({
        expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
        stateStore: stateStore1,
      });
      const registryClient1 = new VoterRegistryClient({
        baseUrl: 'http://127.0.0.1:3001/api/registry',
        apiKey: ORACLE_API_KEY,
        fetchFn: customFetch,
        retryOptions: { maxRetries: 0, initialDelayMs: 1 },
      });
      const blockchainClient1 = new OracleBlockchainClient({
        publicClient: sim.mockPublicClient as never,
        walletClient: sim.mockWalletClient as never,
      });

      const worker1 = new EligibilitySyncWorker({
        registryClient: registryClient1,
        blockchainClient: blockchainClient1,
        verifier: verifier1,
        stateStore: stateStore1,
        electionIds: [1],
        autoDiscoverElections: true,
        nowFn: () => FIXED_NOW,
        retryOptions: { maxRetries: 0, initialDelayMs: 1 },
        logger: () => {},
      });

      // Uji dynamic discovery (OR-03): menemukan electionId 1 dan 2 (mengabaikan electionId 3 yang sudah VOTING)
      const discovered = await worker1.discoverActiveElections();
      assert.deepEqual(discovered.sort(), [1, 2]);

      sim.setFailConfirmTimes(1);
      await assert.rejects(
        () => worker1.syncElectionOnce(1),
        (err: unknown) =>
          err instanceof RegistryHttpError && err.statusCode === 503,
      );

      // Pending confirmation harus sudah tersimpan ke disk sebelum proses crash/restart
      assert.ok(stateStore1.getPendingConfirmation(1));
      assert.equal(sim.getWriteContractCallCount(), 1);
      assert.equal(sim.registrations[0].status, 'PENDING_APPROVAL');

      // Instance 2 setelah restart: membaca stateFilePath yang sama dari disk
      const stateStore2 = new OracleStateStore({ stateFilePath });
      assert.ok(stateStore2.getPendingConfirmation(1));

      const verifier2 = new SnapshotVerifier({
        expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
        stateStore: stateStore2,
      });
      const worker2 = new EligibilitySyncWorker({
        registryClient: registryClient1,
        blockchainClient: blockchainClient1,
        verifier: verifier2,
        stateStore: stateStore2,
        electionIds: [1],
        nowFn: () => FIXED_NOW,
        retryOptions: { maxRetries: 0, initialDelayMs: 1 },
        logger: () => {},
      });

      // Pulihkan pending confirmation dari disk tanpa transaksi blockchain ulang
      const flushed = await worker2.flushPendingConfirmations(1);
      assert.ok(flushed);
      assert.equal(flushed.confirmedCount, 1);
      assert.equal(sim.registrations[0].status, 'REGISTERED');
      assert.equal(sim.getWriteContractCallCount(), 1);
      assert.equal(stateStore2.getPendingConfirmation(1), undefined);
      assert.equal(stateStore2.getLastProcessedVersion(1), 1);

      // Instance 3 setelah restart kedua: pastikan versi snapshot & komitmen terdaftar tetap bertahan di disk (anti-replay)
      const stateStore3 = new OracleStateStore({ stateFilePath });
      assert.equal(stateStore3.getLastProcessedVersion(1), 1);
      assert.equal(
        stateStore3.hasRegisteredCommitment(1, '930000000000000000001'),
        true,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

