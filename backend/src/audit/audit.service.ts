import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RegistrationStatus, RelayerTxStatus } from '@prisma/client';
import { Hex } from 'viem';
import { PrismaService } from '../prisma/prisma.service';
import {
  BlockchainService,
  VOTING_CONTRACT_ABI,
} from '../blockchain/blockchain.service';
import {
  CanonicalAuditPayload,
  ExportedAuditBallot,
  computeAuditBundleHash,
} from '../tally/tally.service';

@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly blockchainService?: BlockchainService,
  ) {}

  /**
   * Mengembalikan paket audit lengkap untuk verifikasi independen oleh Auditor / Pemilih:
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
   * Verifikasi resi suara individu berdasarkan nullifier atau txHash (BE-04).
   * Membedakan secara tegas antara:
   * 1. Catatan log lokal relayer (`foundInLocalRelayerLog` & `relayerStatus`)
   * 2. Konfirmasi receipt transaksi on-chain (`txReceiptConfirmed`)
   * 3. Bukti event `VoteCast` dari `VotingContract` (`voteCastEventFound` & `independentChainVerified`)
   * 4. Inklusi suara di dalam paket perhitungan akhir (`includedInTally` & `tallyValid`)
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

    // Verifikasi independen terhadap event VoteCast di blockchain (tanpa bergantung pada DB backend)
    const onChainMatch = await this.findOnChainVoteCastEvent(
      electionId,
      query,
      relayerLog?.nullifier ?? matchedAuditBallot?.nullifier,
      relayerLog?.txHash ?? matchedAuditBallot?.txHash,
    );

    const foundInLocalRelayerLog = Boolean(relayerLog);
    const relayerStatus = relayerLog?.status ?? null;
    const voteCastEventFound = Boolean(onChainMatch);
    const includedInTally = matchedAuditBallot !== undefined;

    if (!foundInLocalRelayerLog && !includedInTally && !voteCastEventFound) {
      return {
        verified: false,
        electionId,
        query,
        foundInLocalRelayerLog: false,
        relayerStatus: null,
        txReceiptConfirmed: false,
        voteCastEventFound: false,
        independentChainVerified: false,
        includedInTally: false,
        tallyValid: null,
        message:
          'Resi suara (nullifier / txHash) tidak ditemukan pada log relayer, event VoteCast on-chain, maupun paket audit pemilihan ini',
      };
    }

    const resolvedTxHash =
      onChainMatch?.txHash ??
      matchedAuditBallot?.txHash ??
      relayerLog?.txHash ??
      null;

    // BE-04: Verifikasi receipt transaksi langsung ke node RPC jika txHash diketahui
    const onChainReceiptStatus = resolvedTxHash
      ? await this.checkOnChainTxReceipt(resolvedTxHash)
      : null;

    const localLogConfirmed = relayerLog?.status === RelayerTxStatus.CONFIRMED;
    const txReceiptConfirmed =
      voteCastEventFound || onChainReceiptStatus === 'success';

    const isReverted =
      onChainReceiptStatus === 'reverted' ||
      relayerLog?.status === RelayerTxStatus.REVERTED;

    // BE-04: Log relayer lokal saja (tanpa bukti VoteCast, receipt sukses on-chain,
    // atau inklusi pada AuditBundle) TIDAK boleh dianggap verified: true.
    const verified =
      !isReverted &&
      (voteCastEventFound ||
        txReceiptConfirmed ||
        (includedInTally && Boolean(resolvedTxHash)));

    return {
      verified,
      electionId,
      nullifier:
        onChainMatch?.nullifier ??
        matchedAuditBallot?.nullifier ??
        relayerLog?.nullifier ??
        null,
      ballotHash:
        onChainMatch?.message ??
        matchedAuditBallot?.ballotHash ??
        relayerLog?.ballotHash ??
        null,
      txHash: resolvedTxHash,
      blockNumber:
        onChainMatch?.blockNumber ?? matchedAuditBallot?.blockNumber ?? null,
      foundInLocalRelayerLog,
      localLogConfirmed,
      relayerStatus,
      txReceiptConfirmed,
      onChainReceiptStatus,
      voteCastEventFound,
      independentChainVerified: voteCastEventFound || onChainReceiptStatus === 'success',
      confirmedAt: relayerLog?.confirmedAt ?? null,
      includedInTally,
      tallyValid: matchedAuditBallot?.valid ?? null,
      auditBundleHash: election.auditBundle?.auditBundleHash ?? null,
    };
  }

  /**
   * Mengecek status receipt transaksi langsung ke node RPC Besu (BE-04).
   */
  private async checkOnChainTxReceipt(
    txHash: string,
  ): Promise<'success' | 'reverted' | null> {
    if (!this.blockchainService || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return null;
    }

    try {
      const publicClient = this.blockchainService.getPublicClient() as unknown as {
        getTransactionReceipt?: (args: { hash: Hex }) => Promise<{
          status: 'success' | 'reverted';
        }>;
      };
      if (typeof publicClient?.getTransactionReceipt !== 'function') {
        return null;
      }
      const receipt = await publicClient.getTransactionReceipt({
        hash: txHash as Hex,
      });
      return receipt?.status ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Mencari bukti event VoteCast langsung dari VotingContract di blockchain (BE-04).
   * Memungkinkan verifikasi resi suara secara independen walaupun tabel relayerTransactionLog kosong.
   */
  private async findOnChainVoteCastEvent(
    electionId: number,
    query: string,
    knownNullifier?: string | null,
    knownTxHash?: string | null,
  ): Promise<{
    nullifier: string;
    message: string | null;
    txHash: string | null;
    blockNumber: number | null;
  } | null> {
    if (!this.blockchainService) {
      return null;
    }

    try {
      const publicClient = this.blockchainService.getPublicClient();
      if (!publicClient || typeof publicClient.getLogs !== 'function') {
        return null;
      }

      const { votingContract } = this.blockchainService.getContractAddresses();
      const logs = await publicClient.getLogs({
        address: votingContract,
        event: VOTING_CONTRACT_ABI[2],
        args: {
          electionId: BigInt(electionId),
        },
        fromBlock: 0n,
        toBlock: 'latest',
      });

      if (!Array.isArray(logs)) {
        return null;
      }

      for (const log of logs) {
        if (
          log.args?.electionId !== undefined &&
          BigInt(log.args.electionId) !== BigInt(electionId)
        ) {
          continue;
        }

        const logNullifier = log.args?.nullifier?.toString() ?? '';
        const logTxHash = (log.transactionHash as Hex | undefined) ?? null;

        const matchesQuery =
          logNullifier === query ||
          (knownNullifier && logNullifier === knownNullifier) ||
          (logTxHash &&
            (logTxHash.toLowerCase() === query.toLowerCase() ||
              (knownTxHash &&
                logTxHash.toLowerCase() === knownTxHash.toLowerCase())));

        if (matchesQuery) {
          return {
            nullifier: logNullifier,
            message: log.args?.message?.toString() ?? null,
            txHash: logTxHash,
            blockNumber:
              log.blockNumber !== null && log.blockNumber !== undefined
                ? Number(log.blockNumber)
                : null,
          };
        }
      }

      return null;
    } catch {
      return null;
    }
  }
}

