import {
  AddMemberTxResult,
  OracleBlockchainClient,
  SetMerkleRootTxResult,
} from '../clients/blockchain-client';
import { ExternalEligibilitySourceClient } from '../clients/external-source';
import {
  OracleConfirmationResponse,
  RetryOptions,
  VoterRegistryClient,
  withExponentialBackoff,
} from '../clients/registry-client';
import { OracleEnv, env as defaultEnv } from '../config/env';
import { OracleStateStore } from '../state/oracle-state';
import {
  EligibilityCommitmentItem,
  OracleConfirmationItem,
  OracleConfirmationPayload,
  SnapshotVerificationErrorCode,
} from '../types/snapshot';
import {
  SnapshotVerificationError,
  SnapshotVerifier,
} from '../verifier/snapshot-verifier';
import {
  IndexedGroupMember,
  MerkleRootReconciler,
  RootReconciliationResult,
} from './root-reconciler';

export type SyncLogLevel = 'info' | 'warn' | 'error';

export interface SyncLogEntry {
  level: SyncLogLevel;
  event: string;
  electionId?: number;
  snapshotVersion?: number;
  message: string;
  details?: Record<string, unknown>;
}

export type SyncCycleStatus =
  | 'PROCESSED'
  | 'IDLE_EMPTY_SNAPSHOT'
  | 'REJECTED_SNAPSHOT'
  | 'REGISTRATION_CLOSED';

export interface SyncCycleResult {
  status: SyncCycleStatus;
  electionId: number;
  groupId?: string;
  snapshotVersion?: number;
  processedCount: number;
  newlyAddedOnChainCount: number;
  recoveredIdempotentCount: number;
  confirmations: OracleConfirmationItem[];
  reconciliation?: RootReconciliationResult;
  merkleRootSync?: SetMerkleRootTxResult;
  backendResponse?: OracleConfirmationResponse;
  errorCode?: SnapshotVerificationErrorCode;
  errorMessage?: string;
}

export interface EligibilitySyncWorkerDependencies {
  config?: OracleEnv;
  registryClient: Pick<
    VoterRegistryClient,
    'getSignedSnapshot' | 'confirmRegistrations'
  > &
    Partial<Pick<VoterRegistryClient, 'discoverActiveElections'>>;
  blockchainClient: Pick<
    OracleBlockchainClient,
    | 'getElectionOnChainState'
    | 'getMemberAddedEvents'
    | 'getOnChainMerkleTreeRoot'
    | 'registerCommitmentOnChain'
    | 'registerCommitmentsBatchOnChain'
  > &
    Partial<
      Pick<
        OracleBlockchainClient,
        | 'getOnChainMerkleTreeDepth'
        | 'setElectionMerkleRootOnChain'
        | 'discoverOnChainActiveElections'
      >
    >;
  externalSourceClient?: Pick<
    ExternalEligibilitySourceClient,
    'verifyVoterEligibility'
  >;
  requireExternalEligibility?: boolean;
  syncMerkleRootOnChain?: boolean;
  autoDiscoverElections?: boolean;
  verifier: SnapshotVerifier;
  stateStore: OracleStateStore;
  reconciler?: MerkleRootReconciler;
  electionIds?: number[];
  batchSize?: number;
  pollIntervalMs?: number;
  useBatchContractCall?: boolean;
  retryOptions?: RetryOptions;
  nowFn?: () => number;
  logger?: (entry: SyncLogEntry) => void;
}

function defaultStructuredLogger(entry: SyncLogEntry): void {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: 'zkvote-eligibility-oracle',
      ...entry,
    }),
  );
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Worker sinkronisasi periodik Eligibility Oracle yang menghubungkan
 * Voter Registry API (off-chain) dengan Semaphore Group Contract (on-chain).
 */
export class EligibilitySyncWorker {
  private readonly config: OracleEnv;
  private readonly registryClient: Pick<
    VoterRegistryClient,
    'getSignedSnapshot' | 'confirmRegistrations'
  > &
    Partial<Pick<VoterRegistryClient, 'discoverActiveElections'>>;
  private readonly blockchainClient: Pick<
    OracleBlockchainClient,
    | 'getElectionOnChainState'
    | 'getMemberAddedEvents'
    | 'getOnChainMerkleTreeRoot'
    | 'registerCommitmentOnChain'
    | 'registerCommitmentsBatchOnChain'
  > &
    Partial<
      Pick<
        OracleBlockchainClient,
        | 'getOnChainMerkleTreeDepth'
        | 'setElectionMerkleRootOnChain'
        | 'discoverOnChainActiveElections'
      >
    >;
  private readonly externalSourceClient?: Pick<
    ExternalEligibilitySourceClient,
    'verifyVoterEligibility'
  >;
  private readonly requireExternalEligibility: boolean;
  private readonly syncMerkleRootOnChain: boolean;
  private readonly autoDiscoverElections: boolean;
  private readonly verifier: SnapshotVerifier;
  private readonly stateStore: OracleStateStore;
  private readonly reconciler: MerkleRootReconciler;
  private readonly activeElectionIds: Set<number>;
  private readonly closedElectionIds = new Set<number>();
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly useBatchContractCall: boolean;
  private readonly retryOptions: RetryOptions;
  private readonly nowFn?: () => number;
  private readonly logger: (entry: SyncLogEntry) => void;
  private timerHandle: NodeJS.Timeout | null = null;
  private isPolling = false;

  constructor(deps: EligibilitySyncWorkerDependencies) {
    this.config = deps.config ?? defaultEnv;
    this.registryClient = deps.registryClient;
    this.blockchainClient = deps.blockchainClient;
    this.externalSourceClient = deps.externalSourceClient;
    this.requireExternalEligibility =
      deps.requireExternalEligibility ??
      this.config.REQUIRE_EXTERNAL_ELIGIBILITY ??
      false;
    this.syncMerkleRootOnChain =
      deps.syncMerkleRootOnChain ??
      this.config.SYNC_MERKLE_ROOT_ON_CHAIN ??
      false;
    this.autoDiscoverElections = deps.autoDiscoverElections ?? false;
    this.verifier = deps.verifier;
    this.stateStore = deps.stateStore;
    this.reconciler =
      deps.reconciler ?? new MerkleRootReconciler(this.blockchainClient);
    this.activeElectionIds = new Set(
      deps.electionIds ?? this.config.ELECTION_IDS ?? [1],
    );
    this.batchSize = deps.batchSize ?? this.config.BATCH_SIZE;
    this.pollIntervalMs = deps.pollIntervalMs ?? this.config.POLL_INTERVAL_MS;
    this.useBatchContractCall = deps.useBatchContractCall ?? false;
    this.retryOptions = deps.retryOptions ?? {
      maxRetries: 3,
      initialDelayMs: 1000,
      backoffFactor: 2,
    };
    this.nowFn = deps.nowFn;
    this.logger = deps.logger ?? defaultStructuredLogger;
  }

  getActiveElectionIds(): number[] {
    return Array.from(this.activeElectionIds.values());
  }

  addElection(electionId: number): void {
    this.closedElectionIds.delete(electionId);
    this.activeElectionIds.add(electionId);
  }

  removeElection(electionId: number): void {
    this.activeElectionIds.delete(electionId);
  }

  /**
   * Menemukan electionId aktif secara dinamis dari Backend Voter Registry API dan/atau ElectionManager on-chain (OR-03).
   */
  async discoverActiveElections(): Promise<number[]> {
    const newlyAdded: number[] = [];

    const sources: Array<() => Promise<number[]>> = [];
    if (typeof this.registryClient.discoverActiveElections === 'function') {
      sources.push(() => this.registryClient.discoverActiveElections!());
    }
    if (
      typeof this.blockchainClient.discoverOnChainActiveElections === 'function'
    ) {
      sources.push(() =>
        this.blockchainClient.discoverOnChainActiveElections!(),
      );
    }

    for (const fetchSource of sources) {
      try {
        const discovered = await fetchSource();
        for (const id of discovered) {
          if (
            Number.isInteger(id) &&
            id > 0 &&
            !this.closedElectionIds.has(id) &&
            !this.activeElectionIds.has(id)
          ) {
            this.activeElectionIds.add(id);
            newlyAdded.push(id);
          }
        }
      } catch {
        // Jangan gagalkan siklus polling apabila endpoint discovery opsional gagal
      }
    }

    if (newlyAdded.length > 0) {
      this.logger({
        level: 'info',
        event: 'ELECTIONS_DISCOVERED',
        message: `Menemukan pemilihan aktif baru: ${newlyAdded.join(', ')}`,
        details: {
          newlyAdded,
          activeElectionIds: this.getActiveElectionIds(),
        },
      });
    }

    return this.getActiveElectionIds();
  }

  /**
   * Mengirim ulang callback konfirmasi yang tertunda dari state file setelah Oracle restart (OR-04).
   */
  async flushPendingConfirmations(
    electionId: number,
  ): Promise<OracleConfirmationResponse | null> {
    const pending = this.stateStore.getPendingConfirmation(electionId);
    if (!pending) {
      return null;
    }

    const response = await withExponentialBackoff(
      () => this.registryClient.confirmRegistrations(pending),
      this.retryOptions,
    );

    this.stateStore.markSnapshotProcessed(
      electionId,
      pending.snapshotVersion,
      pending.confirmations.map((c) => c.identityCommitment),
    );

    this.logger({
      level: 'info',
      event: 'PENDING_CONFIRMATION_RECOVERED',
      electionId,
      snapshotVersion: pending.snapshotVersion,
      message: `Berhasil memulihkan callback konfirmasi tertunda untuk ${pending.confirmations.length} komitmen setelah restart`,
    });

    return response;
  }

  /**
   * Merekonsiliasi Merkle root Semaphore Group terhadap ElectionManager dan menetapkan/membekukan root resmi on-chain (OR-02).
   */
  async syncAndFreezeElectionMerkleRoot(
    electionId: number,
    groupIdOverride?: string,
  ): Promise<SetMerkleRootTxResult> {
    if (
      typeof this.blockchainClient.setElectionMerkleRootOnChain !== 'function'
    ) {
      throw new Error(
        'blockchainClient tidak menyediakan fungsi setElectionMerkleRootOnChain',
      );
    }

    const electionState =
      await this.blockchainClient.getElectionOnChainState(electionId);
    const resolvedGroupId =
      groupIdOverride ?? electionState?.groupId ?? String(electionId);

    if (
      electionState &&
      groupIdOverride &&
      electionState.groupId !== groupIdOverride
    ) {
      throw new Error(
        `groupId (${groupIdOverride}) tidak konsisten dengan groupId ElectionManager (${electionState.groupId}) untuk electionId=${electionId}`,
      );
    }

    const allEvents = await withExponentialBackoff(
      () => this.blockchainClient.getMemberAddedEvents(resolvedGroupId),
      this.retryOptions,
    );

    if (allEvents.length === 0) {
      throw new Error(
        `Tidak ada anggota terdaftar pada Semaphore Group groupId=${resolvedGroupId} untuk electionId=${electionId}`,
      );
    }

    const localMembers: IndexedGroupMember[] = allEvents.map((e) => ({
      leafIndex: e.leafIndex,
      identityCommitment: e.identityCommitment,
    }));

    const reconciliation = await this.reconciler.reconcileGroupRoot({
      groupId: resolvedGroupId,
      localMembers,
    });

    if (!reconciliation.matched) {
      throw new Error(
        `Rekonsiliasi Merkle root gagal untuk groupId=${resolvedGroupId}: localRoot=${reconciliation.localRoot}, onChainRoot=${reconciliation.onChainRoot}`,
      );
    }

    const onChainDepth =
      typeof this.blockchainClient.getOnChainMerkleTreeDepth === 'function'
        ? await this.blockchainClient.getOnChainMerkleTreeDepth(resolvedGroupId)
        : null;

    if (
      onChainDepth !== null &&
      onChainDepth > 0 &&
      onChainDepth < reconciliation.merkleTreeDepth
    ) {
      throw new Error(
        `Ketidaksesuaian Merkle tree depth untuk groupId=${resolvedGroupId}: onChainDepth=${onChainDepth} < localDepth=${reconciliation.merkleTreeDepth}`,
      );
    }

    const resolvedDepth = onChainDepth ?? reconciliation.merkleTreeDepth;

    const txResult = await withExponentialBackoff(
      () =>
        this.blockchainClient.setElectionMerkleRootOnChain!({
          electionId,
          groupId: resolvedGroupId,
          merkleRoot: reconciliation.onChainRoot,
          merkleTreeDepth: resolvedDepth,
        }),
      this.retryOptions,
    );

    this.stateStore.setLastSyncedMerkleRoot(electionId, {
      merkleRoot: txResult.merkleRoot,
      merkleTreeDepth: txResult.merkleTreeDepth,
      txHash: txResult.txHash ?? undefined,
    });

    this.logger({
      level: 'info',
      event: 'ELECTION_MERKLE_ROOT_SYNCED',
      electionId,
      message: `Merkle root resmi electionId=${electionId} berhasil disinkronisasi ke ElectionManager`,
      details: {
        groupId: resolvedGroupId,
        merkleRoot: txResult.merkleRoot,
        merkleTreeDepth: txResult.merkleTreeDepth,
        memberCount: reconciliation.memberCount,
        txHash: txResult.txHash,
        alreadySynced: txResult.alreadySynced,
      },
    });

    return txResult;
  }

  /**
   * Menjalankan satu siklus penuh sinkronisasi hak pilih untuk satu electionId:
   * 1. Mengambil signed snapshot dari Backend Voter Registry API
   * 2. Memeriksa status pemilihan on-chain (ElectionManager)
   * 3. Memverifikasi tanda tangan digital, expiry, versi (anti-replay), dan batas SNARK
   * 4. Mengeksekusi transaksi addMember / addMembers secara batch dengan proteksi idempotensi
   * 5. Merekonsiliasi Merkle tree root lokal terhadap on-chain
   * 6. Mengirim callback konfirmasi txHash & leafIndex ke Backend Voter Registry API
   */
  async syncElectionOnce(electionId: number): Promise<SyncCycleResult> {
    // 1. Ambil signed eligibility snapshot dari Registry API
    const snapshot = await withExponentialBackoff(
      () => this.registryClient.getSignedSnapshot(electionId),
      this.retryOptions,
    );

    // 2. Baca status pemilihan on-chain dari ElectionManager (jika tersedia)
    const electionState =
      await this.blockchainClient.getElectionOnChainState(electionId);

    // 3. Verifikasi snapshot (tanpa memblokir komitmen yang sedang dalam pemulihan callback idempoten)
    let verified;
    try {
      verified = this.verifier.verify(snapshot, {
        nowTimestampSeconds: this.nowFn ? this.nowFn() : undefined,
        lastProcessedVersion:
          this.stateStore.getLastProcessedVersion(electionId),
        electionState: electionState ?? undefined,
      });
    } catch (error) {
      if (error instanceof SnapshotVerificationError) {
        if (
          error.code === 'ELECTION_NOT_IN_REGISTRATION' ||
          error.code === 'MERKLE_ROOT_FROZEN'
        ) {
          this.activeElectionIds.delete(electionId);
          this.closedElectionIds.add(electionId);
          this.logger({
            level: 'warn',
            event: 'REGISTRATION_CLOSED',
            electionId,
            snapshotVersion: snapshot.version,
            message: error.message,
            details: error.details,
          });
          return {
            status: 'REGISTRATION_CLOSED',
            electionId,
            groupId: snapshot.groupId,
            snapshotVersion: snapshot.version,
            processedCount: 0,
            newlyAddedOnChainCount: 0,
            recoveredIdempotentCount: 0,
            confirmations: [],
            errorCode: error.code,
            errorMessage: error.message,
          };
        }

        this.logger({
          level: 'warn',
          event: 'SECURITY_WARN',
          electionId,
          snapshotVersion: snapshot.version,
          message: `Snapshot ditolak oleh verifier (${error.code}): ${error.message}`,
          details: error.details,
        });

        return {
          status: 'REJECTED_SNAPSHOT',
          electionId,
          groupId: snapshot.groupId,
          snapshotVersion: snapshot.version,
          processedCount: 0,
          newlyAddedOnChainCount: 0,
          recoveredIdempotentCount: 0,
          confirmations: [],
          errorCode: error.code,
          errorMessage: error.message,
        };
      }
      throw error;
    }

    // 4. Apabila tidak ada komitmen baru berstatus PENDING_APPROVAL pada snapshot ini
    if (verified.normalizedCommitments.length === 0) {
      this.stateStore.setLastProcessedVersion(electionId, verified.version);
      this.logger({
        level: 'info',
        event: 'SNAPSHOT_EMPTY_IDLE',
        electionId,
        snapshotVersion: verified.version,
        message: 'Snapshot valid tanpa komitmen antrean baru',
      });

      return {
        status: 'IDLE_EMPTY_SNAPSHOT',
        electionId,
        groupId: verified.groupId,
        snapshotVersion: verified.version,
        processedCount: 0,
        newlyAddedOnChainCount: 0,
        recoveredIdempotentCount: 0,
        confirmations: [],
      };
    }

    // 4b. Verifikasi kelayakan ke sumber DPT eksternal apabila dikonfigurasi (OR-01)
    if (this.externalSourceClient) {
      for (const item of verified.normalizedCommitments) {
        if (!item.externalId) {
          if (this.requireExternalEligibility) {
            const msg = `Komitmen registrationId=${item.registrationId} tidak menyertakan externalId yang diwajibkan untuk verifikasi DPT eksternal`;
            this.logger({
              level: 'warn',
              event: 'SECURITY_WARN',
              electionId,
              snapshotVersion: verified.version,
              message: msg,
              details: {
                registrationId: item.registrationId,
                identityCommitment: item.identityCommitment,
              },
            });
            return {
              status: 'REJECTED_SNAPSHOT',
              electionId,
              groupId: verified.groupId,
              snapshotVersion: verified.version,
              processedCount: 0,
              newlyAddedOnChainCount: 0,
              recoveredIdempotentCount: 0,
              confirmations: [],
              errorCode: 'EXTERNAL_ELIGIBILITY_REJECTED',
              errorMessage: msg,
            };
          }
          continue;
        }

        const extResult = await withExponentialBackoff(
          () =>
            this.externalSourceClient!.verifyVoterEligibility({
              externalId: item.externalId!,
              electionId,
              identityCommitment: item.identityCommitment,
            }),
          this.retryOptions,
        );

        const proofMismatch =
          Boolean(item.externalEligibilityProof) &&
          Boolean(extResult.externalEligibilityProof) &&
          item.externalEligibilityProof!.toLowerCase() !==
            extResult.externalEligibilityProof!.toLowerCase();

        if (!extResult.eligible || proofMismatch) {
          const reason = proofMismatch
            ? 'EXTERNAL_ELIGIBILITY_PROOF_MISMATCH'
            : (extResult.reason ?? 'VOTER_INELIGIBLE_EXTERNAL');
          const msg = `Pemilih externalId=${item.externalId} (registrationId=${item.registrationId}) ditolak oleh sumber DPT eksternal: ${reason}`;
          this.logger({
            level: 'warn',
            event: 'SECURITY_WARN',
            electionId,
            snapshotVersion: verified.version,
            message: msg,
            details: {
              registrationId: item.registrationId,
              externalId: item.externalId,
              identityCommitment: item.identityCommitment,
              reason,
            },
          });

          return {
            status: 'REJECTED_SNAPSHOT',
            electionId,
            groupId: verified.groupId,
            snapshotVersion: verified.version,
            processedCount: 0,
            newlyAddedOnChainCount: 0,
            recoveredIdempotentCount: 0,
            confirmations: [],
            errorCode: 'EXTERNAL_ELIGIBILITY_REJECTED',
            errorMessage: msg,
          };
        }
      }
    }

    // 5. Proses komitmen dalam potongan batch (BATCH_SIZE) ke Semaphore Group Contract
    const batches = chunkArray<EligibilityCommitmentItem>(
      verified.normalizedCommitments,
      this.batchSize,
    );

    const txResultsByCommitment = new Map<string, AddMemberTxResult>();

    for (const batch of batches) {
      const batchCommitments = batch.map((item) => item.identityCommitment);

      const batchTxResults = await withExponentialBackoff(
        () =>
          this.blockchainClient.registerCommitmentsBatchOnChain(
            verified.groupId,
            batchCommitments,
            { useBatchContractCall: this.useBatchContractCall },
          ),
        this.retryOptions,
      );

      for (const txResult of batchTxResults) {
        txResultsByCommitment.set(txResult.identityCommitment, txResult);
      }
    }

    // 6. Susun daftar konfirmasi untuk dikirimkan kembali ke Voter Registry API
    let newlyAddedOnChainCount = 0;
    let recoveredIdempotentCount = 0;
    const confirmations: OracleConfirmationItem[] = [];

    for (const item of verified.normalizedCommitments) {
      const txResult = txResultsByCommitment.get(item.identityCommitment);
      if (!txResult) {
        throw new Error(
          `Hasil transaksi on-chain tidak ditemukan untuk komitmen ${item.identityCommitment}`,
        );
      }

      if (txResult.alreadyOnChain) {
        recoveredIdempotentCount++;
      } else {
        newlyAddedOnChainCount++;
      }

      confirmations.push({
        registrationId: item.registrationId,
        identityCommitment: item.identityCommitment,
        txHash: txResult.txHash,
        blockNumber: txResult.blockNumber,
        leafIndex: txResult.leafIndex,
        newMerkleRoot: txResult.newMerkleRoot,
      });
    }

    // 7. Rekonsiliasi Merkle tree root lokal dengan smart contract
    const allOnChainEvents = await withExponentialBackoff(
      () => this.blockchainClient.getMemberAddedEvents(verified.groupId),
      this.retryOptions,
    );

    const localMembers: IndexedGroupMember[] = allOnChainEvents.map((e) => ({
      leafIndex: e.leafIndex,
      identityCommitment: e.identityCommitment,
    }));

    const reconciliation = await this.reconciler.reconcileGroupRoot({
      groupId: verified.groupId,
      localMembers,
    });

    if (!reconciliation.matched) {
      this.logger({
        level: 'error',
        event: 'MERKLE_ROOT_MISMATCH',
        electionId,
        snapshotVersion: verified.version,
        message: `Ketidaksesuaian Merkle root terdeteksi pada groupId=${verified.groupId}`,
        details: {
          localRoot: reconciliation.localRoot,
          onChainRoot: reconciliation.onChainRoot,
          reconstructedRootFromEvents:
            reconciliation.reconstructedRootFromEvents,
        },
      });
    }

    // 7b. Opsional: Sinkronisasi Merkle root & depth ke ElectionManager on-chain (OR-02)
    let merkleRootSync: SetMerkleRootTxResult | undefined;
    if (
      this.syncMerkleRootOnChain &&
      reconciliation.matched &&
      typeof this.blockchainClient.setElectionMerkleRootOnChain === 'function'
    ) {
      const onChainDepth =
        typeof this.blockchainClient.getOnChainMerkleTreeDepth === 'function'
          ? await this.blockchainClient.getOnChainMerkleTreeDepth(
              verified.groupId,
            )
          : null;
      const resolvedDepth = onChainDepth ?? reconciliation.merkleTreeDepth;

      merkleRootSync = await withExponentialBackoff(
        () =>
          this.blockchainClient.setElectionMerkleRootOnChain!({
            electionId,
            groupId: verified.groupId,
            merkleRoot: reconciliation.onChainRoot,
            merkleTreeDepth: resolvedDepth,
          }),
        this.retryOptions,
      );

      this.stateStore.setLastSyncedMerkleRoot(electionId, {
        merkleRoot: merkleRootSync.merkleRoot,
        merkleTreeDepth: merkleRootSync.merkleTreeDepth,
        txHash: merkleRootSync.txHash ?? undefined,
      });
    }

    // 8. Simpan pending confirmation ke persistent stateStore sebelum callback (OR-04), lalu kirim ke Backend Voter Registry API
    const confirmationPayload: OracleConfirmationPayload = {
      electionId,
      snapshotVersion: verified.version,
      confirmations,
    };

    this.stateStore.setPendingConfirmation(electionId, confirmationPayload);

    const backendResponse = await withExponentialBackoff(
      () => this.registryClient.confirmRegistrations(confirmationPayload),
      this.retryOptions,
    );

    // 9. Tandai versi snapshot & komitmen telah selesai diproses di stateStore (sekaligus menghapus pendingConfirmation)
    this.stateStore.markSnapshotProcessed(
      electionId,
      verified.version,
      verified.normalizedCommitments.map((c) => c.identityCommitment),
    );

    this.logger({
      level: 'info',
      event: 'SNAPSHOT_SYNC_COMPLETED',
      electionId,
      snapshotVersion: verified.version,
      message: `Berhasil memproses ${confirmations.length} komitmen pemilih ke Semaphore Group`,
      details: {
        groupId: verified.groupId,
        newlyAddedOnChainCount,
        recoveredIdempotentCount,
        merkleRootMatched: reconciliation.matched,
        onChainRoot: reconciliation.onChainRoot,
        merkleTreeDepth: reconciliation.merkleTreeDepth,
      },
    });

    return {
      status: 'PROCESSED',
      electionId,
      groupId: verified.groupId,
      snapshotVersion: verified.version,
      processedCount: confirmations.length,
      newlyAddedOnChainCount,
      recoveredIdempotentCount,
      confirmations,
      reconciliation,
      merkleRootSync,
      backendResponse,
    };
  }

  /**
   * Menjalankan siklus sinkronisasi untuk seluruh pemilihan yang aktif.
   */
  async pollAllActiveElections(): Promise<SyncCycleResult[]> {
    if (this.isPolling) {
      return [];
    }

    this.isPolling = true;
    const results: SyncCycleResult[] = [];

    try {
      if (this.autoDiscoverElections) {
        await this.discoverActiveElections();
      }

      for (const electionId of Array.from(this.activeElectionIds)) {
        try {
          const res = await this.syncElectionOnce(electionId);
          results.push(res);
        } catch (error) {
          this.logger({
            level: 'error',
            event: 'SYNC_CYCLE_ERROR',
            electionId,
            message: (error as Error).message,
          });
        }
      }
      return results;
    } finally {
      this.isPolling = false;
    }
  }

  /**
   * Memulai loop polling terjadwal.
   */
  start(): void {
    if (this.timerHandle) {
      return;
    }

    this.logger({
      level: 'info',
      event: 'WORKER_STARTED',
      message: `EligibilitySyncWorker berjalan dengan interval ${this.pollIntervalMs} ms`,
      details: {
        activeElectionIds: this.getActiveElectionIds(),
        batchSize: this.batchSize,
      },
    });

    this.timerHandle = setInterval(() => {
      void this.pollAllActiveElections();
    }, this.pollIntervalMs);
  }

  /**
   * Menghentikan loop polling terjadwal.
   */
  stop(): void {
    if (this.timerHandle) {
      clearInterval(this.timerHandle);
      this.timerHandle = null;
      this.logger({
        level: 'info',
        event: 'WORKER_STOPPED',
        message: 'EligibilitySyncWorker dihentikan',
      });
    }
  }
}

