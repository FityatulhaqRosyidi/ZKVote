import { Injectable, NotFoundException } from '@nestjs/common';
import { RegistrationStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CanonicalAuditPayload,
  ExportedAuditBallot,
  computeAuditBundleHash,
} from '../tally/tally.service';

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Alur 6: Mengembalikan paket audit lengkap untuk verifikasi independen oleh Auditor / Pemilih:
   * - Metadata pemilihan, daftar kandidat, dan anggota grup Semaphore terdaftar
   * - Daftar encryptedBallot + nullifier + txHash
   * - Hasil akhir perhitungan suara, auditBundleHash, dan verifikasi integritas hash ulang
   */
  async getAuditPackage(electionId: number) {
    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId },
      include: {
        candidates: {
          orderBy: { candidateId: 'asc' },
        },
        auditBundle: true,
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

    const relayerLogs = await this.prisma.relayerTransactionLog.findMany({
      where: { electionId },
      orderBy: { createdAt: 'asc' },
    });

    if (!election.auditBundle) {
      return {
        electionId: election.electionId,
        title: election.title,
        status: election.status,
        semaphoreGroupId: election.semaphoreGroupId,
        frozenMerkleRoot: election.frozenMerkleRoot,
        encryptionKeyId: election.encryptionKeyId,
        publicKey: election.publicKeyJwk,
        candidates: election.candidates.map((c) => ({
          candidateId: c.candidateId,
          name: c.name,
          vision: c.vision,
        })),
        registeredGroupMembers: registeredMembers.map((m, idx) => ({
          leafIndex: m.leafIndex ?? idx,
          identityCommitment: m.identityCommitment,
          onChainTxHash: m.onChainTxHash,
          confirmedAt: m.onChainConfirmedAt,
        })),
        relayerTransactions: relayerLogs.map((l) => ({
          nullifier: l.nullifier,
          ballotHash: l.ballotHash,
          txHash: l.txHash,
          status: l.status,
          confirmedAt: l.confirmedAt,
        })),
        auditBundle: null,
      };
    }

    const exportedBallots =
      (election.auditBundle.exportedBallots as unknown as ExportedAuditBallot[]) ??
      [];
    const results =
      (election.auditBundle.resultsJson as unknown as Record<string, number>) ??
      {};

    const canonicalPayload: CanonicalAuditPayload = {
      electionId: election.electionId,
      encryptionKeyId: election.encryptionKeyId,
      frozenMerkleRoot: election.frozenMerkleRoot,
      totalBallots: election.auditBundle.totalBallots,
      validBallots: election.auditBundle.validBallots,
      invalidBallots: election.auditBundle.invalidBallots,
      results,
      ballots: exportedBallots.map((b) => ({
        nullifier: b.nullifier,
        ballotHash: b.ballotHash,
        txHash: b.txHash,
        valid: b.valid,
      })),
    };

    const recomputedAuditBundleHash = computeAuditBundleHash(canonicalPayload);
    const integrityVerified =
      recomputedAuditBundleHash.toLowerCase() ===
      election.auditBundle.auditBundleHash.toLowerCase();

    return {
      electionId: election.electionId,
      title: election.title,
      status: election.status,
      semaphoreGroupId: election.semaphoreGroupId,
      frozenMerkleRoot: election.frozenMerkleRoot,
      encryptionKeyId: election.encryptionKeyId,
      publicKey: election.publicKeyJwk,
      createdTxHash: election.createdTxHash,
      closedTxHash: election.closedTxHash,
      candidates: election.candidates.map((c) => ({
        candidateId: c.candidateId,
        name: c.name,
        vision: c.vision,
      })),
      registeredGroupMembers: registeredMembers.map((m, idx) => ({
        leafIndex: m.leafIndex ?? idx,
        identityCommitment: m.identityCommitment,
        onChainTxHash: m.onChainTxHash,
        confirmedAt: m.onChainConfirmedAt,
      })),
      auditBundle: {
        id: election.auditBundle.id,
        auditBundleHash: election.auditBundle.auditBundleHash,
        recomputedAuditBundleHash,
        integrityVerified,
        totalBallots: election.auditBundle.totalBallots,
        validBallots: election.auditBundle.validBallots,
        invalidBallots: election.auditBundle.invalidBallots,
        results,
        exportedBallots,
        publishedTxHash: election.auditBundle.publishedTxHash,
        createdAt: election.auditBundle.createdAt,
      },
    };
  }

  /**
   * Verifikasi resi suara individu berdasarkan nullifier atau txHash (PS-02).
   */
  async verifyBallotReceipt(electionId: number, nullifierOrTxHash: string) {
    const query = nullifierOrTxHash.trim();

    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId },
      include: { auditBundle: true },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${electionId} tidak ditemukan`,
      );
    }

    const relayerLog = await this.prisma.relayerTransactionLog.findFirst({
      where: {
        electionId,
        OR: [{ nullifier: query }, { txHash: query }],
      },
    });

    const exportedBallots =
      (election.auditBundle
        ?.exportedBallots as unknown as ExportedAuditBallot[]) ?? [];

    const matchedAuditBallot = exportedBallots.find(
      (b) => b.nullifier === query || (b.txHash && b.txHash === query),
    );

    if (!relayerLog && !matchedAuditBallot) {
      return {
        verified: false,
        electionId,
        query,
        message: 'Resi suara (nullifier / txHash) tidak ditemukan pada pemilihan ini',
      };
    }

    return {
      verified: true,
      electionId,
      nullifier: matchedAuditBallot?.nullifier ?? relayerLog?.nullifier ?? null,
      ballotHash:
        matchedAuditBallot?.ballotHash ?? relayerLog?.ballotHash ?? null,
      txHash: matchedAuditBallot?.txHash ?? relayerLog?.txHash ?? null,
      relayerStatus: relayerLog?.status ?? null,
      confirmedAt: relayerLog?.confirmedAt ?? null,
      includedInTally: matchedAuditBallot !== undefined,
      tallyValid: matchedAuditBallot?.valid ?? null,
      auditBundleHash: election.auditBundle?.auditBundleHash ?? null,
    };
  }
}

