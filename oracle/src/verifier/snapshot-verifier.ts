import {
  AbiCoder,
  Wallet,
  getAddress,
  getBytes,
  isAddress,
  keccak256,
  verifyMessage,
} from 'ethers';
import { z } from 'zod';
import { SNARK_FIELD } from '@zkvote/crypto/ballot-format';
import {
  ElectionOnChainState,
  EligibilityCommitmentItem,
  SignedEligibilitySnapshot,
  SnapshotVerificationErrorCode,
} from '../types/snapshot';
import { OracleStateStore } from '../state/oracle-state';

export { SNARK_FIELD };

export const SNAPSHOT_DOMAIN_TAG = 'ZKVOTE_ELIGIBILITY_SNAPSHOT_V1';

const abiCoder = AbiCoder.defaultAbiCoder();

export class SnapshotVerificationError extends Error {
  public readonly code: SnapshotVerificationErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: SnapshotVerificationErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SnapshotVerificationError';
    this.code = code;
    this.details = details;
  }
}

export const commitmentItemSchema = z.object({
  registrationId: z
    .string()
    .trim()
    .min(1, 'registrationId tidak boleh kosong'),
  identityCommitment: z
    .string()
    .trim()
    .min(1, 'identityCommitment tidak boleh kosong'),
  externalId: z.string().trim().min(1).optional(),
  externalEligibilityProof: z.string().trim().optional(),
});

export const signedEligibilitySnapshotSchema = z.object({
  electionId: z
    .number()
    .int()
    .positive('electionId harus berupa bilangan bulat positif'),
  groupId: z.string().trim().min(1, 'groupId tidak boleh kosong'),
  version: z
    .number()
    .int()
    .positive('version harus berupa bilangan bulat positif (> 0)'),
  issuedAt: z
    .number()
    .int()
    .positive('issuedAt harus berupa Unix timestamp positif'),
  expiresAt: z
    .number()
    .int()
    .positive('expiresAt harus berupa Unix timestamp positif'),
  commitments: z.array(commitmentItemSchema),
  commitmentsHash: z.string().trim().optional(),
  payloadHash: z.string().trim().optional(),
  signerAddress: z.string().trim().optional(),
  signature: z
    .string()
    .trim()
    .regex(
      /^0x[0-9a-fA-F]{130}$/,
      'signature harus berupa tanda tangan ECDSA 65-byte hex (0x + 130 hex chars)',
    ),
});

/**
 * Memvalidasi dan menormalisasi nilai identityCommitment ke string desimal
 * serta memastikan nilainya berada di dalam medan skalar SNARK (0 < c < SNARK_FIELD).
 */
export function validateIdentityCommitmentBound(
  rawCommitment: string,
  index?: number,
): string {
  const trimmed = rawCommitment?.trim();
  const posLabel = index !== undefined ? ` pada indeks [${index}]` : '';

  if (!trimmed || !/^(?:[1-9]\d*|0x[0-9a-fA-F]+)$/.test(trimmed)) {
    throw new SnapshotVerificationError(
      'INVALID_COMMITMENT',
      `Format identityCommitment${posLabel} tidak valid: harus berupa bilangan bulat positif uint256`,
      { rawCommitment, index },
    );
  }

  let value: bigint;
  try {
    value = BigInt(trimmed);
  } catch {
    throw new SnapshotVerificationError(
      'INVALID_COMMITMENT',
      `Nilai identityCommitment${posLabel} tidak dapat dikonversi ke BigInt`,
      { rawCommitment, index },
    );
  }

  if (value <= 0n || value >= SNARK_FIELD) {
    throw new SnapshotVerificationError(
      'INVALID_COMMITMENT',
      `Nilai identityCommitment${posLabel} berada di luar batas SNARK_FIELD (0 < commitment < SNARK_FIELD)`,
      { rawCommitment, index },
    );
  }

  return value.toString();
}

/**
 * Menghitung keccak256 hash kanonik dari daftar komitmen.
 * Kompatibel penuh dengan computeCommitmentsHash di Backend Voter Registry.
 */
export function computeCommitmentsHash(
  commitments: EligibilityCommitmentItem[],
): string {
  const registrationIds = commitments.map((c) => c.registrationId.trim());
  const commitmentValues = commitments.map((c, idx) =>
    BigInt(validateIdentityCommitmentBound(c.identityCommitment, idx)),
  );
  const encoded = abiCoder.encode(
    ['string[]', 'uint256[]'],
    [registrationIds, commitmentValues],
  );
  return keccak256(encoded);
}

/**
 * Menghitung keccak256 digest kanonik dari seluruh metadata & daftar komitmen snapshot.
 * Kompatibel penuh dengan computeSnapshotPayloadHash di Backend Voter Registry.
 */
export function computeSnapshotPayloadHash(params: {
  electionId: number;
  groupId: string;
  version: number;
  issuedAt: number;
  expiresAt: number;
  commitmentsHash: string;
}): string {
  const encoded = abiCoder.encode(
    [
      'string',
      'uint256',
      'string',
      'uint256',
      'uint256',
      'uint256',
      'bytes32',
    ],
    [
      SNAPSHOT_DOMAIN_TAG,
      BigInt(params.electionId),
      params.groupId,
      BigInt(params.version),
      BigInt(params.issuedAt),
      BigInt(params.expiresAt),
      params.commitmentsHash,
    ],
  );
  return keccak256(encoded);
}

/**
 * Utilitas pembuatan & penandatanganan snapshot (untuk pengujian dan simulasi).
 */
export async function signEligibilitySnapshot(
  params: {
    electionId: number;
    groupId: string;
    version: number;
    issuedAt: number;
    expiresAt: number;
    commitments: EligibilityCommitmentItem[];
  },
  signerPrivateKey: string,
): Promise<SignedEligibilitySnapshot> {
  const commitmentsHash = computeCommitmentsHash(params.commitments);
  const payloadHash = computeSnapshotPayloadHash({
    electionId: params.electionId,
    groupId: params.groupId,
    version: params.version,
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt,
    commitmentsHash,
  });

  const wallet = new Wallet(signerPrivateKey);
  const signature = await wallet.signMessage(getBytes(payloadHash));

  return {
    electionId: params.electionId,
    groupId: params.groupId,
    version: params.version,
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt,
    commitments: params.commitments.map((c, idx) => ({
      registrationId: c.registrationId.trim(),
      identityCommitment: validateIdentityCommitmentBound(
        c.identityCommitment,
        idx,
      ),
      ...(c.externalId ? { externalId: c.externalId.trim() } : {}),
      ...(c.externalEligibilityProof
        ? { externalEligibilityProof: c.externalEligibilityProof }
        : {}),
    })),
    commitmentsHash,
    payloadHash,
    signerAddress: wallet.address,
    signature,
  };
}

export interface SnapshotVerifierOptions {
  /** Alamat Ethereum penanda tangan resmi dari Voter Registry API */
  expectedSignerAddress: string;
  /** Batas maksimum masa berlaku snapshot (detik), default 300 detik (5 menit) */
  maxTtlSeconds?: number;
  /** Toleransi perbedaan jam antar server (detik), default 15 detik */
  clockSkewToleranceSeconds?: number;
  /** Penyimpanan state versi terakhir & komitmen terdaftar (opsional) */
  stateStore?: OracleStateStore;
}

export interface VerifySnapshotContext {
  /** Override waktu sekarang (Unix timestamp dalam detik) untuk keperluan testing */
  nowTimestampSeconds?: number;
  /** Versi snapshot terakhir yang sudah diproses untuk electionId terkait (jika tidak memakai stateStore) */
  lastProcessedVersion?: number;
  /** Daftar komitmen yang sudah terdaftar di Semaphore Group on-chain */
  existingOnChainCommitments?: Iterable<string>;
  /** Status fase pemilihan on-chain saat ini dari ElectionManager */
  electionState?: ElectionOnChainState;
}

export interface VerifiedSnapshotResult {
  valid: true;
  electionId: number;
  groupId: string;
  version: number;
  recoveredSigner: string;
  commitmentsHash: string;
  payloadHash: string;
  normalizedCommitments: EligibilityCommitmentItem[];
}

const ZERO_BYTES32 =
  '0x0000000000000000000000000000000000000000000000000000000000000000';

/**
 * Memverifikasi keaslian, kesegaran (expiry), urutan versi (anti-replay),
 * batas medan skalar SNARK, duplikasi komitmen, dan status pemilihan dari SignedEligibilitySnapshot.
 */
export class SnapshotVerifier {
  private readonly expectedSignerAddress: string;
  private readonly maxTtlSeconds: number;
  private readonly clockSkewToleranceSeconds: number;
  private readonly stateStore?: OracleStateStore;

  constructor(options: SnapshotVerifierOptions) {
    if (!isAddress(options.expectedSignerAddress)) {
      throw new Error(
        `expectedSignerAddress tidak valid: ${options.expectedSignerAddress}`,
      );
    }
    this.expectedSignerAddress = getAddress(options.expectedSignerAddress);
    this.maxTtlSeconds = options.maxTtlSeconds ?? 300;
    this.clockSkewToleranceSeconds = options.clockSkewToleranceSeconds ?? 15;
    this.stateStore = options.stateStore;
  }

  verify(
    rawSnapshot: unknown,
    context: VerifySnapshotContext = {},
  ): VerifiedSnapshotResult {
    // 0. Validasi skema dasar payload snapshot
    const parsedSchema = signedEligibilitySnapshotSchema.safeParse(rawSnapshot);
    if (!parsedSchema.success) {
      const issues = parsedSchema.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new SnapshotVerificationError(
        'INVALID_SCHEMA',
        `Skema snapshot tidak valid: ${issues}`,
      );
    }

    const snapshot = parsedSchema.data;

    // 1. Validasi Versi (Anti-Replay)
    const lastProcessedVersion =
      context.lastProcessedVersion ??
      this.stateStore?.getLastProcessedVersion(snapshot.electionId) ??
      0;

    if (snapshot.version <= lastProcessedVersion) {
      throw new SnapshotVerificationError(
        'REPLAY_VERSION',
        `Snapshot ditolak (anti-replay): version=${snapshot.version} harus lebih besar dari lastProcessedVersion=${lastProcessedVersion} untuk electionId=${snapshot.electionId}`,
        {
          electionId: snapshot.electionId,
          snapshotVersion: snapshot.version,
          lastProcessedVersion,
        },
      );
    }

    // 2. Validasi Waktu Kedaluwarsa (Expiry & Timestamp Sanity)
    const now =
      context.nowTimestampSeconds ?? Math.floor(Date.now() / 1000);

    if (snapshot.expiresAt < snapshot.issuedAt) {
      throw new SnapshotVerificationError(
        'INVALID_TIMESTAMP',
        `Snapshot memiliki expiresAt (${snapshot.expiresAt}) lebih kecil dari issuedAt (${snapshot.issuedAt})`,
        { issuedAt: snapshot.issuedAt, expiresAt: snapshot.expiresAt },
      );
    }

    if (now + this.clockSkewToleranceSeconds < snapshot.issuedAt) {
      throw new SnapshotVerificationError(
        'INVALID_TIMESTAMP',
        `Snapshot diterbitkan di masa depan: issuedAt=${snapshot.issuedAt}, now=${now}`,
        { issuedAt: snapshot.issuedAt, now },
      );
    }

    if (now > snapshot.expiresAt) {
      throw new SnapshotVerificationError(
        'SNAPSHOT_EXPIRED',
        `Snapshot telah kedaluwarsa: expiresAt=${snapshot.expiresAt}, now=${now}`,
        { expiresAt: snapshot.expiresAt, now },
      );
    }

    const ttl = snapshot.expiresAt - snapshot.issuedAt;
    if (ttl > this.maxTtlSeconds) {
      throw new SnapshotVerificationError(
        'INVALID_TIMESTAMP',
        `Masa berlaku (TTL) snapshot (${ttl} detik) melebihi batas maksimum (${this.maxTtlSeconds} detik)`,
        { ttl, maxTtlSeconds: this.maxTtlSeconds },
      );
    }

    // 3. Validasi Nilai Komitmen (SNARK_FIELD bound) & Duplikasi
    const seenCommitments = new Set<string>();
    const seenRegistrationIds = new Set<string>();
    const normalizedCommitments: EligibilityCommitmentItem[] = [];

    const existingOnChainSet = new Set<string>();
    if (context.existingOnChainCommitments) {
      for (const item of context.existingOnChainCommitments) {
        existingOnChainSet.add(BigInt(item).toString());
      }
    }
    if (this.stateStore) {
      for (const item of this.stateStore.getRegisteredCommitments(
        snapshot.electionId,
      )) {
        existingOnChainSet.add(item);
      }
    }

    for (let i = 0; i < snapshot.commitments.length; i++) {
      const item = snapshot.commitments[i];
      const normalizedCommitment = validateIdentityCommitmentBound(
        item.identityCommitment,
        i,
      );
      const regId = item.registrationId.trim();

      if (seenRegistrationIds.has(regId)) {
        throw new SnapshotVerificationError(
          'DUPLICATE_COMMITMENT_IN_BATCH',
          `Terdapat registrationId ganda di dalam batch snapshot: ${regId}`,
          { registrationId: regId, index: i },
        );
      }
      seenRegistrationIds.add(regId);

      if (seenCommitments.has(normalizedCommitment)) {
        throw new SnapshotVerificationError(
          'DUPLICATE_COMMITMENT_IN_BATCH',
          `Terdapat identityCommitment ganda di dalam batch snapshot: ${normalizedCommitment}`,
          { identityCommitment: normalizedCommitment, index: i },
        );
      }
      seenCommitments.add(normalizedCommitment);

      if (existingOnChainSet.has(normalizedCommitment)) {
        throw new SnapshotVerificationError(
          'COMMITMENT_ALREADY_REGISTERED_ONCHAIN',
          `identityCommitment ${normalizedCommitment} sudah terdaftar di Semaphore Group untuk electionId=${snapshot.electionId}`,
          {
            electionId: snapshot.electionId,
            identityCommitment: normalizedCommitment,
            index: i,
          },
        );
      }

      normalizedCommitments.push({
        registrationId: regId,
        identityCommitment: normalizedCommitment,
        ...(item.externalId ? { externalId: item.externalId.trim() } : {}),
        ...(item.externalEligibilityProof
          ? { externalEligibilityProof: item.externalEligibilityProof }
          : {}),
      });
    }

    // 4. Validasi Tanda Tangan Digital (EIP-191 / ECDSA) & Hash Kanonik
    const computedCommitmentsHash = computeCommitmentsHash(
      normalizedCommitments,
    );
    if (
      snapshot.commitmentsHash &&
      snapshot.commitmentsHash.toLowerCase() !==
        computedCommitmentsHash.toLowerCase()
    ) {
      throw new SnapshotVerificationError(
        'HASH_MISMATCH',
        'Snapshot commitmentsHash tidak cocok dengan daftar komitmen yang dikirim',
        {
          expected: computedCommitmentsHash,
          received: snapshot.commitmentsHash,
        },
      );
    }

    const computedPayloadHash = computeSnapshotPayloadHash({
      electionId: snapshot.electionId,
      groupId: snapshot.groupId,
      version: snapshot.version,
      issuedAt: snapshot.issuedAt,
      expiresAt: snapshot.expiresAt,
      commitmentsHash: computedCommitmentsHash,
    });

    if (
      snapshot.payloadHash &&
      snapshot.payloadHash.toLowerCase() !== computedPayloadHash.toLowerCase()
    ) {
      throw new SnapshotVerificationError(
        'HASH_MISMATCH',
        'Snapshot payloadHash tidak cocok dengan isi metadata snapshot',
        {
          expected: computedPayloadHash,
          received: snapshot.payloadHash,
        },
      );
    }

    let recoveredSigner: string;
    try {
      recoveredSigner = getAddress(
        verifyMessage(getBytes(computedPayloadHash), snapshot.signature),
      );
    } catch (error) {
      throw new SnapshotVerificationError(
        'INVALID_SIGNATURE',
        `Gagal memulihkan alamat penanda tangan dari signature snapshot: ${(error as Error).message}`,
      );
    }

    if (
      snapshot.signerAddress &&
      (!isAddress(snapshot.signerAddress) ||
        getAddress(snapshot.signerAddress) !== recoveredSigner)
    ) {
      throw new SnapshotVerificationError(
        'UNAUTHORIZED_SIGNER',
        `Alamat signerAddress pada payload (${snapshot.signerAddress}) tidak cocok dengan hasil recovery signature (${recoveredSigner})`,
        {
          claimedSigner: snapshot.signerAddress,
          recoveredSigner,
        },
      );
    }

    if (recoveredSigner !== this.expectedSignerAddress) {
      throw new SnapshotVerificationError(
        'UNAUTHORIZED_SIGNER',
        `Tanda tangan snapshot berasal dari alamat tidak sah (${recoveredSigner}), diharapkan (${this.expectedSignerAddress})`,
        {
          expectedSigner: this.expectedSignerAddress,
          recoveredSigner,
        },
      );
    }

    // 5. Validasi Status Fase Pemilihan On-Chain (jika diberikan di context)
    if (context.electionState) {
      const { phase, frozenMerkleRoot, groupId } = context.electionState;

      if (groupId !== snapshot.groupId) {
        throw new SnapshotVerificationError(
          'ELECTION_NOT_IN_REGISTRATION',
          `groupId pada snapshot (${snapshot.groupId}) tidak sesuai dengan groupId pemilihan (${groupId})`,
          { snapshotGroupId: snapshot.groupId, electionGroupId: groupId },
        );
      }

      if (phase !== 'REGISTRATION') {
        throw new SnapshotVerificationError(
          'ELECTION_NOT_IN_REGISTRATION',
          `Pemilihan electionId=${snapshot.electionId} tidak berada dalam fase REGISTRATION (fase saat ini: ${phase})`,
          { electionId: snapshot.electionId, phase },
        );
      }

      if (
        frozenMerkleRoot &&
        frozenMerkleRoot !== '0' &&
        frozenMerkleRoot.toLowerCase() !== ZERO_BYTES32
      ) {
        throw new SnapshotVerificationError(
          'MERKLE_ROOT_FROZEN',
          `Merkle root untuk electionId=${snapshot.electionId} sudah dibekukan (${frozenMerkleRoot}), pendaftaran pemilih baru ditutup`,
          { electionId: snapshot.electionId, frozenMerkleRoot },
        );
      }
    }

    return {
      valid: true,
      electionId: snapshot.electionId,
      groupId: snapshot.groupId,
      version: snapshot.version,
      recoveredSigner,
      commitmentsHash: computedCommitmentsHash,
      payloadHash: computedPayloadHash,
      normalizedCommitments,
    };
  }
}

