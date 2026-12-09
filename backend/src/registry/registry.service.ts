import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ElectionStatus, Prisma, RegistrationStatus } from '@prisma/client';
import {
  AbiCoder,
  Wallet,
  getBytes,
  keccak256,
  verifyMessage,
} from 'ethers';
import { Hex } from 'viem';
import { SNARK_FIELD } from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import {
  isProductionEnv,
  resolveRequiredSecret,
} from '../common/config/security-config.util';
import { RegisterCommitmentDto } from './dto/register-commitment.dto';
import {
  OracleConfirmationItemDto,
  UpdateOnChainStatusDto,
} from './dto/update-onchain-status.dto';

export interface EligibilityCommitmentItem {
  registrationId: string;
  identityCommitment: string;
  externalId?: string;
}

export interface SignedEligibilitySnapshot {
  electionId: number;
  groupId: string;
  version: number;
  issuedAt: number;
  expiresAt: number;
  commitments: EligibilityCommitmentItem[];
  commitmentsHash: string;
  payloadHash: string;
  signerAddress: string;
  signature: string;
}

const DEFAULT_DEV_SIGNING_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const abiCoder = AbiCoder.defaultAbiCoder();

export function computeCommitmentsHash(
  commitments: EligibilityCommitmentItem[],
): string {
  const registrationIds = commitments.map((c) => c.registrationId);
  const commitmentValues = commitments.map((c) => BigInt(c.identityCommitment));
  const encoded = abiCoder.encode(
    ['string[]', 'uint256[]'],
    [registrationIds, commitmentValues],
  );
  return keccak256(encoded);
}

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
      'ZKVOTE_ELIGIBILITY_SNAPSHOT_V1',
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

export function verifySnapshotSignature(
  snapshot: SignedEligibilitySnapshot,
): string {
  const expectedCommitmentsHash = computeCommitmentsHash(snapshot.commitments);
  if (expectedCommitmentsHash !== snapshot.commitmentsHash) {
    throw new Error('Snapshot commitmentsHash mismatch');
  }

  const expectedPayloadHash = computeSnapshotPayloadHash({
    electionId: snapshot.electionId,
    groupId: snapshot.groupId,
    version: snapshot.version,
    issuedAt: snapshot.issuedAt,
    expiresAt: snapshot.expiresAt,
    commitmentsHash: snapshot.commitmentsHash,
  });

  if (expectedPayloadHash !== snapshot.payloadHash) {
    throw new Error('Snapshot payloadHash mismatch');
  }

  return verifyMessage(getBytes(expectedPayloadHash), snapshot.signature);
}

@Injectable()
export class RegistryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Optional() private readonly blockchainService?: BlockchainService,
  ) { }

  /**
   * Memvalidasi bahwa identityCommitment adalah bilangan bulat positif
   * dalam medan skalar SNARK (0 < commitment < SNARK_FIELD).
   */
  validateIdentityCommitment(rawCommitment: string): string {
    const trimmed = rawCommitment?.trim();
    if (!trimmed || !/^(?:[1-9]\d*|0x[0-9a-fA-F]+)$/.test(trimmed)) {
      throw new BadRequestException(
        'Format identityCommitment tidak valid: harus berupa bilangan bulat uint256',
      );
    }

    let value: bigint;
    try {
      value = BigInt(trimmed);
    } catch {
      throw new BadRequestException(
        'Format identityCommitment tidak dapat dikonversi ke BigInt',
      );
    }

    if (value <= 0n || value >= SNARK_FIELD) {
      throw new BadRequestException(
        'Nilai identityCommitment berada di luar batas medan skalar SNARK (0 < commitment < SNARK_FIELD)',
      );
    }

    return value.toString();
  }

  /**
   * Mendaftarkan identityCommitment pemilih untuk pemilihan tertentu.
   */
  async registerCommitment(voterId: string, dto: RegisterCommitmentDto) {
    const normalizedCommitment = this.validateIdentityCommitment(
      dto.identityCommitment,
    );

    const voter = await this.prisma.voter.findUnique({
      where: { id: voterId },
    });

    if (!voter) {
      throw new UnauthorizedException('Data pemilih tidak ditemukan');
    }

    if (!voter.isEligible) {
      throw new ForbiddenException(
        'Registrasi ditolak: Pemilih tidak memiliki hak pilih',
      );
    }

    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId: dto.electionId },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${dto.electionId} tidak ditemukan`,
      );
    }

    if (
      election.status !== ElectionStatus.REGISTRATION &&
      election.status !== ElectionStatus.DRAFT
    ) {
      throw new ForbiddenException(
        `Registrasi ditolak: Pemilihan tidak sedang dalam fase registrasi (status saat ini: ${election.status})`,
      );
    }

    // Cek apakah pemilih sudah pernah mendaftar di electionId ini
    const existingByVoter = await this.prisma.voterRegistration.findUnique({
      where: {
        voterId_electionId: {
          voterId,
          electionId: dto.electionId,
        },
      },
    });

    if (existingByVoter) {
      throw new ConflictException(
        'Registrasi ditolak: Pemilih sudah pernah mendaftarkan komitmen pada pemilihan ini',
      );
    }

    // Cek apakah identityCommitment sudah pernah digunakan di electionId ini
    const existingByCommitment = await this.prisma.voterRegistration.findUnique(
      {
        where: {
          electionId_identityCommitment: {
            electionId: dto.electionId,
            identityCommitment: normalizedCommitment,
          },
        },
      },
    );

    if (existingByCommitment) {
      throw new ConflictException(
        'Registrasi ditolak: Identity commitment sudah terdaftar pada pemilihan ini',
      );
    }

    try {
      const registration = await this.prisma.voterRegistration.create({
        data: {
          voterId,
          electionId: dto.electionId,
          identityCommitment: normalizedCommitment,
          status: RegistrationStatus.PENDING_APPROVAL,
        },
      });

      return {
        message: 'Registrasi diterima — pending approval',
        registration: {
          id: registration.id,
          electionId: registration.electionId,
          identityCommitment: registration.identityCommitment,
          status: registration.status,
          registeredAt: registration.registeredAt,
        },
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Registrasi ditolak: Duplikasi registrasi pemilih atau identityCommitment',
        );
      }
      throw error;
    }
  }

  /**
   * Mengambil status registrasi pemilih untuk electionId tertentu.
   */
  async getRegistrationStatus(voterId: string, electionId: number) {
    const registration = await this.prisma.voterRegistration.findUnique({
      where: {
        voterId_electionId: {
          voterId,
          electionId,
        },
      },
    });

    if (!registration) {
      return {
        electionId,
        status: RegistrationStatus.UNREGISTERED,
        identityCommitment: null,
        leafIndex: null,
        onChainTxHash: null,
        registeredAt: null,
        onChainConfirmedAt: null,
      };
    }

    return {
      id: registration.id,
      electionId: registration.electionId,
      status: registration.status,
      identityCommitment: registration.identityCommitment,
      leafIndex: registration.leafIndex,
      onChainTxHash: registration.onChainTxHash,
      registeredAt: registration.registeredAt,
      onChainConfirmedAt: registration.onChainConfirmedAt,
      rejectionReason: registration.rejectionReason,
    };
  }

  /**
   * Membuat Signed Eligibility Snapshot untuk Eligibility Oracle.
   */
  async createSignedEligibilitySnapshot(
    electionId: number,
  ): Promise<SignedEligibilitySnapshot> {
    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${electionId} tidak ditemukan`,
      );
    }

    const pendingRegistrations = await this.prisma.voterRegistration.findMany({
      where: {
        electionId,
        status: RegistrationStatus.PENDING_APPROVAL,
      },
      include: {
        voter: {
          select: {
            externalId: true,
          },
        },
      },
      orderBy: {
        registeredAt: 'asc',
      },
    });

    const latestSnapshot = await this.prisma.eligibilitySnapshot.findFirst({
      where: { electionId },
      orderBy: { version: 'desc' },
    });

    const version = (latestSnapshot?.version ?? 0) + 1;
    const issuedAt = Math.floor(Date.now() / 1000);
    const ttlSeconds = Number(
      this.configService.get<string>('SNAPSHOT_TTL_SECONDS') ?? 300,
    );
    const expiresAt = issuedAt + ttlSeconds;

    const commitments: EligibilityCommitmentItem[] = pendingRegistrations.map(
      (reg) => ({
        registrationId: reg.id,
        identityCommitment: reg.identityCommitment,
        ...(reg.voter?.externalId ? { externalId: reg.voter.externalId } : {}),
      }),
    );

    const commitmentsHash = computeCommitmentsHash(commitments);
    const payloadHash = computeSnapshotPayloadHash({
      electionId,
      groupId: election.semaphoreGroupId,
      version,
      issuedAt,
      expiresAt,
      commitmentsHash,
    });

    const signingKey = resolveRequiredSecret(
      this.configService,
      'REGISTRY_SIGNING_KEY',
      { minLength: 66 },
    );
    const wallet = new Wallet(signingKey);
    const signature = await wallet.signMessage(getBytes(payloadHash));

    await this.prisma.eligibilitySnapshot.create({
      data: {
        electionId,
        version,
        payloadHash,
        signature,
        expiresAt: new Date(expiresAt * 1000),
        processed: false,
      },
    });

    return {
      electionId,
      groupId: election.semaphoreGroupId,
      version,
      issuedAt,
      expiresAt,
      commitments,
      commitmentsHash,
      payloadHash,
      signerAddress: wallet.address,
      signature,
    };
  }

  /**
   * Callback dari Eligibility Oracle setelah identityCommitment berhasil
   * ditambahkan ke Semaphore Group Contract on-chain.
   *
   * Catatan Keamanan & Trust Model (OR-05):
   * - Endpoint ini dilindungi oleh OracleApiKeyGuard dan menerima laporan konfirmasi
   *   dari layanan Eligibility Oracle yang terautentikasi.
   * - Validasi ini mengikat setiap item konfirmasi terhadap electionId, registrationId,
   *   format txHash, keunikan leafIndex dalam batch, fase pemilihan, dan versi snapshot,
   *   serta menangani replay callback secara idempoten dan menolak overwrite yang konflik.
   */
  async confirmOnChainRegistrations(dto: UpdateOnChainStatusDto) {
    const items: OracleConfirmationItemDto[] = [];

    if (Array.isArray(dto.confirmations) && dto.confirmations.length > 0) {
      items.push(...dto.confirmations);
    } else if (
      dto.identityCommitment &&
      dto.txHash !== undefined &&
      dto.leafIndex !== undefined
    ) {
      items.push({
        registrationId: dto.registrationId,
        identityCommitment: dto.identityCommitment,
        txHash: dto.txHash,
        leafIndex: dto.leafIndex,
      });
    } else {
      throw new BadRequestException(
        'Payload konfirmasi harus menyertakan array confirmations atau pasangan (identityCommitment, txHash, leafIndex)',
      );
    }

    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId: dto.electionId },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${dto.electionId} tidak ditemukan`,
      );
    }

    if (
      election.status !== undefined &&
      election.status !== ElectionStatus.REGISTRATION &&
      election.status !== ElectionStatus.DRAFT
    ) {
      throw new ForbiddenException(
        `Konfirmasi registrasi ditolak: Pemilihan tidak sedang dalam fase registrasi (status saat ini: ${election.status})`,
      );
    }

    if (dto.snapshotVersion !== undefined) {
      if (!Number.isInteger(dto.snapshotVersion) || dto.snapshotVersion < 1) {
        throw new BadRequestException(
          `Versi snapshot (${dto.snapshotVersion}) tidak valid`,
        );
      }

      const targetSnapshot = await this.prisma.eligibilitySnapshot.findFirst({
        where: {
          electionId: dto.electionId,
          version: dto.snapshotVersion,
        },
      });

      if (targetSnapshot === null) {
        throw new NotFoundException(
          `Snapshot version=${dto.snapshotVersion} untuk electionId=${dto.electionId} tidak ditemukan`,
        );
      }

      if (
        targetSnapshot &&
        targetSnapshot.version === dto.snapshotVersion &&
        targetSnapshot.electionId !== dto.electionId
      ) {
        throw new BadRequestException(
          `Snapshot version=${dto.snapshotVersion} tidak terikat pada electionId=${dto.electionId}`,
        );
      }
    }

    const seenCommitments = new Set<string>();
    const seenLeafIndices = new Set<number>();
    const now = new Date();
    const updatedRecords = [];

    for (const item of items) {
      const normalizedCommitment = this.validateIdentityCommitment(
        item.identityCommitment,
      );

      const trimmedTxHash = item.txHash?.trim();
      if (!trimmedTxHash || !/^0x[0-9a-zA-Z]+$/.test(trimmedTxHash)) {
        throw new BadRequestException(
          `Format txHash tidak valid untuk identityCommitment=${normalizedCommitment}`,
        );
      }

      if (!Number.isInteger(item.leafIndex) || item.leafIndex < 0) {
        throw new BadRequestException(
          `leafIndex tidak valid (${item.leafIndex}) untuk identityCommitment=${normalizedCommitment}`,
        );
      }

      if (seenCommitments.has(normalizedCommitment)) {
        throw new BadRequestException(
          `Duplikasi identityCommitment (${normalizedCommitment}) di dalam satu payload callback konfirmasi`,
        );
      }
      seenCommitments.add(normalizedCommitment);

      if (seenLeafIndices.has(item.leafIndex)) {
        throw new BadRequestException(
          `Duplikasi leafIndex (${item.leafIndex}) di dalam satu payload callback konfirmasi`,
        );
      }
      seenLeafIndices.add(item.leafIndex);

      const registration = await this.prisma.voterRegistration.findUnique({
        where: {
          electionId_identityCommitment: {
            electionId: dto.electionId,
            identityCommitment: normalizedCommitment,
          },
        },
      });

      if (!registration) {
        throw new NotFoundException(
          `Registrasi dengan identityCommitment=${normalizedCommitment} pada electionId=${dto.electionId} tidak ditemukan`,
        );
      }

      if (
        item.registrationId &&
        registration.id &&
        item.registrationId.trim() !== registration.id
      ) {
        throw new BadRequestException(
          `registrationId (${item.registrationId}) tidak cocok dengan record registrasi (${registration.id}) untuk komitmen ${normalizedCommitment}`,
        );
      }

      if (registration.status === RegistrationStatus.REJECTED) {
        throw new ForbiddenException(
          `Registrasi dengan identityCommitment=${normalizedCommitment} telah berstatus REJECTED dan tidak dapat dikonfirmasi`,
        );
      }

      if (registration.status === RegistrationStatus.REGISTERED) {
        if (
          registration.leafIndex === item.leafIndex &&
          registration.onChainTxHash === trimmedTxHash
        ) {
          updatedRecords.push({
            registrationId: registration.id,
            identityCommitment: registration.identityCommitment,
            status: registration.status,
            leafIndex: registration.leafIndex,
            onChainTxHash: registration.onChainTxHash,
            onChainConfirmedAt: registration.onChainConfirmedAt,
          });
          continue;
        }

        throw new ConflictException(
          `Konflik konfirmasi on-chain: komitmen ${normalizedCommitment} sudah terdaftar dengan leafIndex=${registration.leafIndex} dan txHash=${registration.onChainTxHash}`,
        );
      }

      // OR-05: Verifikasi receipt transaksi on-chain apabila VERIFY_ORACLE_TX_RECEIPT aktif atau mode production
      const shouldVerifyReceipt =
        this.configService.get<string>('VERIFY_ORACLE_TX_RECEIPT') === 'true' ||
        isProductionEnv(this.configService);

      if (shouldVerifyReceipt && this.blockchainService) {
        await this.verifyOnChainRegistrationReceipt(
          trimmedTxHash,
          normalizedCommitment,
        );
      }

      const updated = await this.prisma.voterRegistration.update({
        where: { id: registration.id },
        data: {
          status: RegistrationStatus.REGISTERED,
          leafIndex: item.leafIndex,
          onChainTxHash: trimmedTxHash,
          onChainConfirmedAt: now,
        },
      });

      updatedRecords.push({
        registrationId: updated.id,
        identityCommitment: updated.identityCommitment,
        status: updated.status,
        leafIndex: updated.leafIndex,
        onChainTxHash: updated.onChainTxHash,
        onChainConfirmedAt: updated.onChainConfirmedAt,
      });
    }

    if (dto.snapshotVersion !== undefined) {
      await this.prisma.eligibilitySnapshot.updateMany({
        where: {
          electionId: dto.electionId,
          version: dto.snapshotVersion,
        },
        data: {
          processed: true,
        },
      });
    }

    return {
      electionId: dto.electionId,
      snapshotVersion: dto.snapshotVersion ?? null,
      confirmedCount: updatedRecords.length,
      confirmations: updatedRecords,
    };
  }

  /**
   * Memverifikasi receipt transaksi addMember on-chain untuk callback Oracle (OR-05).
   */
  private async verifyOnChainRegistrationReceipt(
    txHash: string,
    identityCommitment: string,
  ): Promise<void> {
    if (!this.blockchainService) {
      return;
    }

    const publicClient = this.blockchainService.getPublicClient() as unknown as {
      getTransactionReceipt?: (args: { hash: Hex }) => Promise<{
        status: 'success' | 'reverted';
      }>;
    };

    if (typeof publicClient?.getTransactionReceipt !== 'function') {
      return;
    }

    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      throw new BadRequestException(
        `Format txHash on-chain tidak valid (${txHash}) untuk identityCommitment=${identityCommitment}`,
      );
    }

    let receipt: { status: 'success' | 'reverted' };
    try {
      receipt = await publicClient.getTransactionReceipt({
        hash: txHash as Hex,
      });
    } catch (error) {
      throw new BadRequestException(
        `Receipt transaksi on-chain (${txHash}) tidak ditemukan atau gagal diverifikasi: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (receipt.status !== 'success') {
      throw new ConflictException(
        `Transaksi registrasi on-chain (${txHash}) berstatus ${receipt.status} untuk identityCommitment=${identityCommitment}`,
      );
    }
  }
}

