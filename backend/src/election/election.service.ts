import { Injectable, NotFoundException } from '@nestjs/common';
import { ElectionStatus, Prisma, RegistrationStatus } from '@prisma/client';
import { Group } from '@semaphore-protocol/core';
import { electionScope } from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { ensureElectionKeyPair } from './election-keys.util';
import { SyncElectionDto } from './dto/sync-election.dto';

const ONCHAIN_STATUS_MAP: Record<number, ElectionStatus> = {
  0: ElectionStatus.DRAFT,
  1: ElectionStatus.REGISTRATION,
  2: ElectionStatus.VOTING,
  3: ElectionStatus.CLOSED,
  4: ElectionStatus.FINALIZED,
};

@Injectable()
export class ElectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blockchainService: BlockchainService,
  ) {}

  /**
   * Mengembalikan daftar seluruh pemilihan beserta jumlah kandidat dan anggota terdaftar.
   */
  async listElections() {
    const elections = await this.prisma.electionMetadata.findMany({
      orderBy: { electionId: 'asc' },
      include: {
        candidates: {
          orderBy: { candidateId: 'asc' },
        },
        _count: {
          select: {
            registrations: {
              where: { status: RegistrationStatus.REGISTERED },
            },
          },
        },
      },
    });

    return elections.map((election) => ({
      electionId: election.electionId,
      title: election.title,
      description: election.description,
      status: election.status,
      semaphoreGroupId: election.semaphoreGroupId,
      frozenMerkleRoot: election.frozenMerkleRoot,
      encryptionKeyId: election.encryptionKeyId,
      startTime: election.startTime,
      endTime: election.endTime,
      candidatesCount: election.candidates.length,
      registeredVotersCount: election._count.registrations,
      candidates: election.candidates.map((c) => ({
        candidateId: c.candidateId,
        name: c.name,
        vision: c.vision,
        metadataUri: c.metadataUri,
      })),
    }));
  }

  /**
   * Menyediakan konfigurasi lengkap pemilihan untuk Frontend dApps (Alur 3: Pembuatan Suara):
   * - electionId, daftar kandidat, publicKey (JWK), keyId
   * - frozenMerkleRoot, currentMerkleRoot, groupId, scope
   * - daftar terurut identityCommitment dalam grup Semaphore agar client dapat membentuk Merkle proof di browser.
   */
  async getElectionConfig(electionId: number) {
    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId },
      include: {
        candidates: {
          orderBy: { candidateId: 'asc' },
        },
      },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${electionId} tidak ditemukan`,
      );
    }

    const registeredMembers = await this.prisma.voterRegistration.findMany({
      where: {
        electionId,
        status: RegistrationStatus.REGISTERED,
      },
      orderBy: [
        { leafIndex: 'asc' },
        { onChainConfirmedAt: 'asc' },
        { registeredAt: 'asc' },
      ],
    });

    const groupMembers = registeredMembers.map((m) => m.identityCommitment);

    let currentMerkleRoot: string | null = null;
    if (groupMembers.length > 0) {
      const group = new Group(groupMembers.map((c) => BigInt(c)));
      currentMerkleRoot = group.root.toString();
    }

    const chainId = this.blockchainService.getChainId();
    const contracts = this.blockchainService.getContractAddresses();

    const scope = electionScope({
      electionId: String(election.electionId),
      chainId,
      votingContract: contracts.votingContract,
    }).toString();

    return {
      electionId: election.electionId,
      title: election.title,
      description: election.description,
      status: election.status,
      startTime: election.startTime,
      endTime: election.endTime,
      chainId,
      votingContract: contracts.votingContract,
      electionManagerContract: contracts.electionManager,
      semaphoreContract: contracts.semaphoreContract,
      groupId: election.semaphoreGroupId,
      scope,
      keyId: election.encryptionKeyId,
      publicKey: election.publicKeyJwk,
      frozenMerkleRoot: election.frozenMerkleRoot ?? currentMerkleRoot,
      currentMerkleRoot,
      candidates: election.candidates.map((c) => ({
        candidateId: c.candidateId,
        name: c.name,
        vision: c.vision,
        metadataUri: c.metadataUri,
      })),
      groupMembers,
      memberDetails: registeredMembers.map((m, idx) => ({
        leafIndex: m.leafIndex ?? idx,
        identityCommitment: m.identityCommitment,
        onChainTxHash: m.onChainTxHash,
      })),
    };
  }

  /**
   * Sinkronisasi state pemilihan dari ElectionManager.sol & inisialisasi kunci enkripsi RSA-OAEP.
   */
  async syncElection(electionId: number, dto: SyncElectionDto = {}) {
    // 1. Pastikan pasangan kunci RSA-OAEP pemilihan tersedia di backend/secrets/
    const { keyId, publicKey } = await ensureElectionKeyPair(electionId);

    // 2. Coba baca state dari smart contract ElectionManager.sol via viem
    const onChainState =
      await this.blockchainService.readOnChainElection(electionId);

    const existing = await this.prisma.electionMetadata.findUnique({
      where: { electionId },
    });

    const resolvedStatus =
      dto.status ??
      (onChainState
        ? ONCHAIN_STATUS_MAP[onChainState.statusIndex]
        : undefined) ??
      existing?.status ??
      ElectionStatus.REGISTRATION;

    let resolvedFrozenRoot =
      dto.frozenMerkleRoot ??
      onChainState?.frozenMerkleRoot ??
      existing?.frozenMerkleRoot ??
      null;

    // Jika status beralih ke VOTING dan frozenMerkleRoot belum terisi,
    // hitung Merkle root dari daftar komitmen REGISTERED saat ini.
    if (resolvedStatus === ElectionStatus.VOTING && !resolvedFrozenRoot) {
      const registeredMembers = await this.prisma.voterRegistration.findMany({
        where: {
          electionId,
          status: RegistrationStatus.REGISTERED,
        },
        orderBy: [
          { leafIndex: 'asc' },
          { onChainConfirmedAt: 'asc' },
          { registeredAt: 'asc' },
        ],
      });

      if (registeredMembers.length > 0) {
        const group = new Group(
          registeredMembers.map((m) => BigInt(m.identityCommitment)),
        );
        resolvedFrozenRoot = group.root.toString();
      }
    }

    const now = new Date();
    const defaultEndTime = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const resolvedTitle =
      dto.title ??
      onChainState?.title ??
      existing?.title ??
      `Pemilihan #${electionId}`;

    const resolvedGroupId =
      dto.semaphoreGroupId ??
      onChainState?.groupId ??
      existing?.semaphoreGroupId ??
      String(electionId);

    const resolvedStartTime = dto.startTime
      ? new Date(dto.startTime)
      : onChainState?.startTime ?? existing?.startTime ?? now;

    const resolvedEndTime = dto.endTime
      ? new Date(dto.endTime)
      : onChainState?.endTime ?? existing?.endTime ?? defaultEndTime;

    const syncedElection = await this.prisma.electionMetadata.upsert({
      where: { electionId },
      update: {
        title: resolvedTitle,
        description: dto.description ?? existing?.description,
        status: resolvedStatus,
        semaphoreGroupId: resolvedGroupId,
        frozenMerkleRoot: resolvedFrozenRoot,
        encryptionKeyId: keyId,
        publicKeyJwk: publicKey as unknown as Prisma.InputJsonValue,
        startTime: resolvedStartTime,
        endTime: resolvedEndTime,
        createdTxHash: dto.createdTxHash ?? existing?.createdTxHash,
        closedTxHash: dto.closedTxHash ?? existing?.closedTxHash,
      },
      create: {
        electionId,
        title: resolvedTitle,
        description: dto.description ?? null,
        status: resolvedStatus,
        semaphoreGroupId: resolvedGroupId,
        frozenMerkleRoot: resolvedFrozenRoot,
        encryptionKeyId: keyId,
        publicKeyJwk: publicKey as unknown as Prisma.InputJsonValue,
        startTime: resolvedStartTime,
        endTime: resolvedEndTime,
        createdTxHash: dto.createdTxHash ?? null,
        closedTxHash: dto.closedTxHash ?? null,
      },
    });

    if (Array.isArray(dto.candidates) && dto.candidates.length > 0) {
      for (const candidate of dto.candidates) {
        await this.prisma.candidateMetadata.upsert({
          where: {
            electionId_candidateId: {
              electionId,
              candidateId: candidate.candidateId,
            },
          },
          update: {
            name: candidate.name,
            vision: candidate.vision ?? null,
            metadataUri: candidate.metadataUri ?? null,
          },
          create: {
            electionId,
            candidateId: candidate.candidateId,
            name: candidate.name,
            vision: candidate.vision ?? null,
            metadataUri: candidate.metadataUri ?? null,
          },
        });
      }
    }

    const fullConfig = await this.getElectionConfig(electionId);

    return {
      message: 'Konfigurasi pemilihan berhasil disinkronisasi',
      onChainSynced: onChainState !== null,
      election: syncedElection,
      config: fullConfig,
    };
  }
}

