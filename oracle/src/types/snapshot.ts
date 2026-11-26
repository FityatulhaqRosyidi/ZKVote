export type ElectionPhaseStatus =
  | 'DRAFT'
  | 'REGISTRATION'
  | 'VOTING'
  | 'CLOSED'
  | 'FINALIZED';

export interface EligibilityCommitmentItem {
  /** UUID internal registrasi (tidak dikirim ke blockchain!) */
  registrationId: string;
  /** BigInt string (0 < commitment < SNARK_FIELD) */
  identityCommitment: string;
  /** NIM / NIK pemilih dari sistem akademik eksternal (opsional untuk verifikasi silang DPT) */
  externalId?: string;
  /** Hash bukti kelayakan opsional dari sistem akademik eksternal (registry-mock) */
  externalEligibilityProof?: string;
}

export interface SignedEligibilitySnapshot {
  electionId: number;
  groupId: string;
  /** Monotonic version counter per election (harus > lastProcessedVersion[electionId]) */
  version: number;
  /** Unix timestamp (detik) saat snapshot diterbitkan */
  issuedAt: number;
  /** Unix timestamp (detik) batas waktu kedaluwarsa snapshot */
  expiresAt: number;
  commitments: EligibilityCommitmentItem[];
  /** Hash kanonik daftar komitmen (opsional, dihitung ulang saat verifikasi) */
  commitmentsHash?: string;
  /** Hash kanonik payload snapshot (opsional, dihitung ulang saat verifikasi) */
  payloadHash?: string;
  /** Alamat penanda tangan yang diklaim oleh pengirim (opsional) */
  signerAddress?: string;
  /** Signature EIP-191 / ECDSA dari digest payloadHash */
  signature: string;
}

export interface OracleConfirmationItem {
  registrationId: string;
  identityCommitment: string;
  txHash: string;
  blockNumber: number;
  leafIndex: number;
  newMerkleRoot: string;
}

export interface OracleConfirmationPayload {
  electionId: number;
  snapshotVersion: number;
  confirmations: OracleConfirmationItem[];
}

export interface ElectionOnChainState {
  electionId: number;
  groupId: string;
  phase: ElectionPhaseStatus;
  frozenMerkleRoot?: string | null;
  merkleTreeDepth?: number;
  startTime?: number;
  endTime?: number;
}

export type SnapshotVerificationErrorCode =
  | 'INVALID_SCHEMA'
  | 'REPLAY_VERSION'
  | 'SNAPSHOT_EXPIRED'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_COMMITMENT'
  | 'DUPLICATE_COMMITMENT_IN_BATCH'
  | 'COMMITMENT_ALREADY_REGISTERED_ONCHAIN'
  | 'HASH_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'UNAUTHORIZED_SIGNER'
  | 'ELECTION_NOT_IN_REGISTRATION'
  | 'MERKLE_ROOT_FROZEN'
  | 'EXTERNAL_ELIGIBILITY_REJECTED';

