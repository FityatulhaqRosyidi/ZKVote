import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ElectionStatus, Prisma, RelayerTxStatus } from '@prisma/client';
import { keccak256, toUtf8Bytes } from 'ethers';
import { Hex, hexToString } from 'viem';
import { BallotEnvelope, ballotMessage } from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import {
  BlockchainService,
  RESULTS_REGISTRY_ABI,
  VOTING_CONTRACT_ABI,
} from '../blockchain/blockchain.service';
import { loadElectionPrivateKey } from '../election/election-keys.util';
import { mapBlockchainError } from '../common/filters/rpc-exception.filter';
import { decryptBallot } from './tally';
import { ExecuteTallyDto } from './dto/execute-tally.dto';

export interface ExportedAuditBallot {
  nullifier: string;
  ballotHash: string;
  txHash: string | null;
  blockNumber: number | null;
  encryptedBallot: BallotEnvelope;
  valid: boolean;
  invalidReason?: string;
}

export interface CanonicalAuditPayload {
  electionId: number;
  encryptionKeyId: string;
  frozenMerkleRoot: string | null;
  totalBallots: number;
  validBallots: number;
  invalidBallots: number;
  results: Record<string, number>;
  ballots: Array<{
    nullifier: string;
    ballotHash: string;
    txHash: string | null;
    valid: boolean;
  }>;
}

/**
 * Serialisasi JSON kanonik (mengurutkan key objek secara rekursif)
 * agar perhitungan auditBundleHash deterministik di semua platform.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);

  return `{${entries.join(',')}}`;
}

export function computeAuditBundleHash(payload: CanonicalAuditPayload): Hex {
  return keccak256(toUtf8Bytes(canonicalJson(payload))) as Hex;
}

@Injectable()
export class TallyService {
  private readonly logger = new Logger(TallyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly blockchainService: BlockchainService,
  ) {}

  /**
   * Alur 5: Menjalankan perhitungan suara setelah pemilihan ditutup (CLOSED),
   * mendekripsi seluruh BallotEnvelope menggunakan decryptBallot(), membentuk auditBundleHash,
   * dan mempublikasikan hasil ke ResultsRegistry.sol.
   */
  async executeTally(electionId: number, dto: ExecuteTallyDto = {}) {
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

    if (
      election.status !== ElectionStatus.CLOSED &&
      election.status !== ElectionStatus.FINALIZED
    ) {
      throw new ForbiddenException(
        `Election is still open: Pemilihan harus berstatus CLOSED sebelum proses tally dijalankan (status saat ini: ${election.status})`,
      );
    }

    // 1. Muat kunci privat pemilihan dari backend/secrets/election-<id>-private.jwk
    const electionPrivateKey = await loadElectionPrivateKey(electionId);

    // 2. Ambil daftar kandidat resmi untuk pemilihan ini
    const candidateIds = election.candidates.map((c) => c.candidateId);
    const allowedCandidates = new Set(candidateIds);
    const counts: Record<string, number> = Object.fromEntries(
      candidateIds.map((id) => [id, 0]),
    );

    // 3. Ambil seluruh surat suara dari event VoteCast di VotingContract (atau dari input DTO)
    const rawBallots = await this.collectVoteCastBallots(electionId, dto);

    // Deduplikasi berdasarkan nullifier dan urutkan secara deterministik
    const deduplicatedMap = new Map<string, (typeof rawBallots)[number]>();
    for (const item of rawBallots) {
      if (!deduplicatedMap.has(item.nullifier)) {
        deduplicatedMap.set(item.nullifier, item);
      }
    }

    const orderedBallots = Array.from(deduplicatedMap.values()).sort((a, b) =>
      a.nullifier.localeCompare(b.nullifier),
    );

    const exportedBallots: ExportedAuditBallot[] = [];
    let validBallots = 0;
    let invalidBallots = 0;

    // 4. Dekripsi setiap BallotEnvelope menggunakan fungsi decryptBallot() dari tally.ts
    for (const item of orderedBallots) {
      const computedHash = ballotMessage(item.ballot).toString();

      if (item.message && String(item.message) !== computedHash) {
        invalidBallots += 1;
        exportedBallots.push({
          nullifier: item.nullifier,
          ballotHash: computedHash,
          txHash: item.txHash,
          blockNumber: item.blockNumber,
          encryptedBallot: item.ballot,
          valid: false,
          invalidReason: 'Ballot message hash mismatch',
        });
        continue;
      }

      try {
        const decrypted = await decryptBallot(item.ballot, electionPrivateKey);

        if (decrypted.electionId !== String(electionId)) {
          throw new Error('Wrong decrypted election ID');
        }

        if (
          allowedCandidates.size > 0 &&
          !allowedCandidates.has(decrypted.candidateId)
        ) {
          throw new Error(
            `Invalid candidate in ballot: ${decrypted.candidateId}`,
          );
        }

        counts[decrypted.candidateId] =
          (counts[decrypted.candidateId] ?? 0) + 1;
        validBallots += 1;

        exportedBallots.push({
          nullifier: item.nullifier,
          ballotHash: computedHash,
          txHash: item.txHash,
          blockNumber: item.blockNumber,
          encryptedBallot: item.ballot,
          valid: true,
        });
      } catch (err) {
        invalidBallots += 1;
        exportedBallots.push({
          nullifier: item.nullifier,
          ballotHash: computedHash,
          txHash: item.txHash,
          blockNumber: item.blockNumber,
          encryptedBallot: item.ballot,
          valid: false,
          invalidReason:
            err instanceof Error ? err.message : 'Ballot decryption failed',
        });
      }
    }

    const totalBallots = validBallots + invalidBallots;

    // 5. Susun Canonical Audit Payload & hitung auditBundleHash
    const canonicalPayload: CanonicalAuditPayload = {
      electionId,
      encryptionKeyId: election.encryptionKeyId,
      frozenMerkleRoot: election.frozenMerkleRoot,
      totalBallots,
      validBallots,
      invalidBallots,
      results: counts,
      ballots: exportedBallots.map((b) => ({
        nullifier: b.nullifier,
        ballotHash: b.ballotHash,
        txHash: b.txHash,
        valid: b.valid,
      })),
    };

    const auditBundleHash = computeAuditBundleHash(canonicalPayload);

    // 6. Publikasikan hasil ke ResultsRegistry.publishResult(...) di blockchain
    let publishedTxHash: string | null = null;
    if (!dto.skipOnChainPublish) {
      publishedTxHash = await this.publishResultOnChain(
        electionId,
        candidateIds.map((id) => BigInt(counts[id] ?? 0)),
        auditBundleHash,
      );
    }

    // 7. Simpan ke tabel AuditBundle & perbarui status pemilihan ke FINALIZED
    const auditBundle = await this.prisma.auditBundle.upsert({
      where: { electionId },
      update: {
        auditBundleHash,
        totalBallots,
        validBallots,
        invalidBallots,
        resultsJson: counts as unknown as Prisma.InputJsonValue,
        exportedBallots: exportedBallots as unknown as Prisma.InputJsonValue,
        publishedTxHash,
      },
      create: {
        electionId,
        auditBundleHash,
        totalBallots,
        validBallots,
        invalidBallots,
        resultsJson: counts as unknown as Prisma.InputJsonValue,
        exportedBallots: exportedBallots as unknown as Prisma.InputJsonValue,
        publishedTxHash,
      },
    });

    await this.prisma.electionMetadata.update({
      where: { electionId },
      data: {
        status: ElectionStatus.FINALIZED,
      },
    });

    return {
      message: 'Perhitungan suara (tally) selesai dan paket audit telah dibuat',
      electionId,
      status: ElectionStatus.FINALIZED,
      auditBundleHash,
      publishedTxHash,
      totalBallots,
      validBallots,
      invalidBallots,
      results: counts,
      auditBundleId: auditBundle.id,
    };
  }

  async getTallyStatus(electionId: number) {
    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId },
      include: {
        auditBundle: true,
      },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${electionId} tidak ditemukan`,
      );
    }

    return {
      electionId: election.electionId,
      title: election.title,
      status: election.status,
      tallied: election.auditBundle !== null,
      auditBundle: election.auditBundle
        ? {
            id: election.auditBundle.id,
            auditBundleHash: election.auditBundle.auditBundleHash,
            totalBallots: election.auditBundle.totalBallots,
            validBallots: election.auditBundle.validBallots,
            invalidBallots: election.auditBundle.invalidBallots,
            results: election.auditBundle.resultsJson,
            publishedTxHash: election.auditBundle.publishedTxHash,
            createdAt: election.auditBundle.createdAt,
          }
        : null,
    };
  }

  /**
   * Mengambil seluruh event VoteCast dari VotingContract.sol untuk electionId terkait.
   */
  private async collectVoteCastBallots(
    electionId: number,
    dto: ExecuteTallyDto,
  ): Promise<
    Array<{
      nullifier: string;
      ballot: BallotEnvelope;
      message?: string;
      txHash: string | null;
      blockNumber: number | null;
    }>
  > {
    if (Array.isArray(dto.ballots) && dto.ballots.length > 0) {
      return dto.ballots.map((item) => ({
        nullifier: String(item.nullifier),
        ballot: item.ballot,
        message: item.message,
        txHash: item.txHash ?? null,
        blockNumber: item.blockNumber ?? null,
      }));
    }

    const publicClient = this.blockchainService.getPublicClient();
    const { votingContract } = this.blockchainService.getContractAddresses();

    const relayerLogs = await this.prisma.relayerTransactionLog.findMany({
      where: {
        electionId,
        status: RelayerTxStatus.CONFIRMED,
      },
    });
    const txHashByNullifier = new Map<string, string | null>(
      relayerLogs.map((l) => [l.nullifier, l.txHash]),
    );

    try {
      const logs = await publicClient.getLogs({
        address: votingContract,
        event: VOTING_CONTRACT_ABI[2],
        args: {
          electionId: BigInt(electionId),
        },
        fromBlock: 0n,
        toBlock: 'latest',
      });

      return logs.map((log) => {
        const nullifierStr = log.args.nullifier!.toString();
        const rawHex = log.args.encryptedBallot as Hex;
        const parsedBallot = JSON.parse(
          hexToString(rawHex),
        ) as BallotEnvelope;

        return {
          nullifier: nullifierStr,
          ballot: parsedBallot,
          message: log.args.message?.toString(),
          txHash:
            log.transactionHash ??
            txHashByNullifier.get(nullifierStr) ??
            null,
          blockNumber:
            log.blockNumber !== null && log.blockNumber !== undefined
              ? Number(log.blockNumber)
              : null,
        };
      });
    } catch (error) {
      this.logger.warn(
        `Gagal membaca log VoteCast dari RPC: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw mapBlockchainError(error);
    }
  }

  private async publishResultOnChain(
    electionId: number,
    candidateCounts: bigint[],
    auditBundleHash: Hex,
  ): Promise<Hex> {
    const publicClient = this.blockchainService.getPublicClient();
    const walletClient = this.blockchainService.getWalletClient();
    const relayerAccount = this.blockchainService.getRelayerAccount();
    const { resultsRegistry } = this.blockchainService.getContractAddresses();

    try {
      const txHash = await walletClient.writeContract({
        account: relayerAccount,
        chain: this.blockchainService.getChain(),
        address: resultsRegistry,
        abi: RESULTS_REGISTRY_ABI,
        functionName: 'publishResult',
        args: [BigInt(electionId), candidateCounts, auditBundleHash],
      });

      const receipt = await publicClient.waitForTransactionReceipt({
        hash: txHash,
      });

      if (receipt.status === 'reverted') {
        throw new Error(
          `Transaksi publishResult (${txHash}) reverted di ResultsRegistry`,
        );
      }

      return txHash;
    } catch (error) {
      throw mapBlockchainError(error);
    }
  }
}

