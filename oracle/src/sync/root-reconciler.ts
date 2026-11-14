import { Group } from '@semaphore-protocol/core';
import {
  OnChainMemberAddedRecord,
  OracleBlockchainClient,
} from '../clients/blockchain-client';
import { validateIdentityCommitmentBound } from '../verifier/snapshot-verifier';

export interface IndexedGroupMember {
  leafIndex: number;
  identityCommitment: string;
}

export interface RootReconciliationResult {
  groupId: string;
  matched: boolean;
  localRoot: string;
  onChainRoot: string;
  reconstructedRootFromEvents?: string;
  resyncedFromChain: boolean;
  memberCount: number;
  canonicalMembers: IndexedGroupMember[];
  missingFromLocal: OnChainMemberAddedRecord[];
}

/**
 * Menghitung Merkle tree root lokal menggunakan Group dari @semaphore-protocol/core
 * berdasarkan urutan leafIndex komitmen.
 */
export function computeLocalSemaphoreRoot(
  orderedCommitments: Array<string | bigint>,
): string {
  if (orderedCommitments.length === 0) {
    return '0';
  }

  const normalized = orderedCommitments.map((c, idx) =>
    BigInt(validateIdentityCommitmentBound(c.toString(), idx)),
  );
  const group = new Group(normalized);
  return group.root.toString();
}

/**
 * Memastikan daftar anggota lokal terurut berdasarkan leafIndex tanpa celah indeks (0 .. n-1).
 */
export function sortAndValidateIndexedMembers(
  members: IndexedGroupMember[],
): {
  ordered: IndexedGroupMember[];
  hasGapOrDuplicateIndex: boolean;
} {
  const ordered = [...members]
    .map((m, idx) => ({
      leafIndex: m.leafIndex,
      identityCommitment: validateIdentityCommitmentBound(
        m.identityCommitment,
        idx,
      ),
    }))
    .sort((a, b) => a.leafIndex - b.leafIndex);

  let hasGapOrDuplicateIndex = false;
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].leafIndex !== i) {
      hasGapOrDuplicateIndex = true;
      break;
    }
  }

  return { ordered, hasGapOrDuplicateIndex };
}

/**
 * Merekonstruksi Semaphore Merkle tree secara lokal dan merekonsiliasi kesesuaiannya
 * dengan Merkle root aktif pada Semaphore Group Contract di blockchain.
 */
export class MerkleRootReconciler {
  private readonly blockchainClient: Pick<
    OracleBlockchainClient,
    'getOnChainMerkleTreeRoot' | 'getMemberAddedEvents'
  >;

  constructor(
    blockchainClient: Pick<
      OracleBlockchainClient,
      'getOnChainMerkleTreeRoot' | 'getMemberAddedEvents'
    >,
  ) {
    this.blockchainClient = blockchainClient;
  }

  /**
   * Membandingkan Merkle root dari daftar anggota lokal terhadap Merkle root on-chain.
   * Apabila ditemukan perbedaan atau celah leafIndex, reconciler membaca ulang
   * seluruh log event MemberAdded dari smart contract untuk memulihkan urutan kanonik.
   */
  async reconcileGroupRoot(params: {
    groupId: string | bigint;
    localMembers: IndexedGroupMember[];
    fromBlock?: bigint;
  }): Promise<RootReconciliationResult> {
    const groupIdStr = BigInt(params.groupId).toString();
    const { ordered, hasGapOrDuplicateIndex } = sortAndValidateIndexedMembers(
      params.localMembers,
    );

    const localRoot = computeLocalSemaphoreRoot(
      ordered.map((m) => m.identityCommitment),
    );
    const onChainRoot =
      await this.blockchainClient.getOnChainMerkleTreeRoot(groupIdStr);

    if (!hasGapOrDuplicateIndex && localRoot === onChainRoot) {
      return {
        groupId: groupIdStr,
        matched: true,
        localRoot,
        onChainRoot,
        resyncedFromChain: false,
        memberCount: ordered.length,
        canonicalMembers: ordered,
        missingFromLocal: [],
      };
    }

    // Ketidaksesuaian terdeteksi: ambil histori event MemberAdded sejak blok awal
    const chainEvents = await this.blockchainClient.getMemberAddedEvents(
      groupIdStr,
      params.fromBlock ?? 0n,
    );

    const canonicalMembers: IndexedGroupMember[] = chainEvents.map((e) => ({
      leafIndex: e.leafIndex,
      identityCommitment: e.identityCommitment,
    }));

    const reconstructedRootFromEvents = computeLocalSemaphoreRoot(
      canonicalMembers.map((m) => m.identityCommitment),
    );

    const localCommitmentSet = new Set(
      ordered.map((m) => `${m.leafIndex}:${m.identityCommitment}`),
    );

    const missingFromLocal = chainEvents.filter(
      (e) => !localCommitmentSet.has(`${e.leafIndex}:${e.identityCommitment}`),
    );

    return {
      groupId: groupIdStr,
      matched: reconstructedRootFromEvents === onChainRoot,
      localRoot,
      onChainRoot,
      reconstructedRootFromEvents,
      resyncedFromChain: true,
      memberCount: canonicalMembers.length,
      canonicalMembers,
      missingFromLocal,
    };
  }
}

