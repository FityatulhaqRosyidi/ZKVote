import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ElectionStatus, Prisma, RelayerTxStatus } from '@prisma/client';
import { keccak256, toUtf8Bytes } from 'ethers';
import { Hex } from 'viem';
import { BallotEnvelope, ballotMessage } from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import {
  BlockchainService,
  RESULTS_REGISTRY_ABI,
  VOTING_CONTRACT_ABI,
} from '../blockchain/blockchain.service';
import { isProductionEnv } from '../common/config/security-config.util';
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
   * Menjalankan perhitungan suara setelah pemilihan ditutup (CLOSED),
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
        auditBundle: true,
      },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${electionId} tidak ditemukan`,
      );
    }

    // BE-05: Cegah tally ulang yang mengubah hasil final apabila pemilihan sudah FINALIZED
    if (election.status === ElectionStatus.FINALIZED) {
      throw new ConflictException(
        `Tally sudah difinalisasi untuk electionId=${electionId}; perhitungan ulang yang mengubah hasil final tidak diizinkan`,
      );
    }

    if (election.status !== ElectionStatus.CLOSED) {
      throw new ForbiddenException(
        `Election is still open: Pemilihan harus berstatus CLOSED sebelum proses tally dijalankan (status saat ini: ${election.status})`,
      );
    }

    // BE-02: Batasi dto.ballots dan skipOnChainPublish hanya untuk environment test/dev
    const isProd = isProductionEnv();
    if (isProd && Array.isArray(dto.ballots) && dto.ballots.length > 0) {
      throw new ForbiddenException(
        'Injeksi ballot langsung melalui DTO tidak diizinkan pada mode production; blockchain adalah satu-satunya source of truth',
      );
    }
    if (isProd && dto.skipOnChainPublish) {
      throw new ForbiddenException(
        'Opsi skipOnChainPublish tidak diizinkan pada mode production',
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

    // BE-05: Pemulihan kegagalan parsial antara publikasi on-chain dan commit DB:
    // 1. Cek apakah auditBundle di DB atau ResultsRegistry on-chain sudah memiliki publikasi sebelumnya
    let publishedTxHash: string | null =
      election.auditBundle?.publishedTxHash ?? null;

    if (
      election.auditBundle?.publishedTxHash &&
      election.auditBundle.auditBundleHash.toLowerCase() !==
        auditBundleHash.toLowerCase()
    ) {
      throw new ConflictException(
        `Terdapat publikasi hasil sebelumnya (${election.auditBundle.publishedTxHash}) dengan auditBundleHash berbeda (${election.auditBundle.auditBundleHash} != ${auditBundleHash})`,
      );
    }

    const existingOnChainResult =
      typeof this.blockchainService.readOnChainPublishedResult === 'function'
        ? await this.blockchainService.readOnChainPublishedResult(electionId)
        : null;

    if (existingOnChainResult?.published) {
      if (
        existingOnChainResult.auditBundleHash.toLowerCase() !==
        auditBundleHash.toLowerCase()
      ) {
        throw new ConflictException(
          `Hasil di ResultsRegistry on-chain (${existingOnChainResult.auditBundleHash}) berbeda dengan hasil perhitungan lokal (${auditBundleHash})`,
        );
      }
    }

    // 6. Publikasikan hasil ke ResultsRegistry.publishResults(...) di blockchain jika belum terpublikasi
    if (
      !dto.skipOnChainPublish &&
      !publishedTxHash &&
      !existingOnChainResult?.published
    ) {
      const sortedCandidateIds = [...candidateIds].sort((a, b) => {
        const diff = BigInt(a) - BigInt(b);
        return diff < 0n ? -1 : diff > 0n ? 1 : 0;
      });
      publishedTxHash = await this.publishResultOnChain(
        electionId,
        sortedCandidateIds.map((id) => BigInt(id)),
        sortedCandidateIds.map((id) => BigInt(counts[id] ?? 0)),
        BigInt(invalidBallots),
        auditBundleHash,
      );
    }

    // BE-02: Verifikasi hasil publikasi on-chain (jika fungsi pembacaan tersedia di kontrak) sebelum menandai FINALIZED
    if (
      !dto.skipOnChainPublish &&
      typeof this.blockchainService.readOnChainPublishedResult === 'function'
    ) {
      const verifiedOnChain =
        await this.blockchainService.readOnChainPublishedResult(electionId);
      if (
        verifiedOnChain?.published &&
        verifiedOnChain.auditBundleHash.toLowerCase() !==
          auditBundleHash.toLowerCase()
      ) {
        throw new ConflictException(
          `Verifikasi pasca-publikasi gagal: auditBundleHash di ResultsRegistry (${verifiedOnChain.auditBundleHash}) tidak cocok dengan ${auditBundleHash}`,
        );
      }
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

    if (
      dto.fromBlock !== undefined &&
      dto.toBlock !== undefined &&
      dto.fromBlock > dto.toBlock
    ) {
      throw new BadRequestException(
        `Rentang blok tidak valid: fromBlock (${dto.fromBlock}) tidak boleh lebih besar dari toBlock (${dto.toBlock})`,
      );
    }

    const fromBlock: bigint =
      dto.fromBlock !== undefined ? BigInt(dto.fromBlock) : 0n;
    const toBlock: bigint | 'latest' =
      dto.toBlock !== undefined ? BigInt(dto.toBlock) : 'latest';

    try {
      const logs = await publicClient.getLogs({
        address: votingContract,
        event: VOTING_CONTRACT_ABI[2],
        args: {
          electionId: BigInt(electionId),
        },
        fromBlock,
        toBlock,
      });

      const chainBallots = logs
        .filter(
          (log) =>
            log.args.electionId === undefined ||
            BigInt(log.args.electionId) === BigInt(electionId),
        )
        .map((log) => {
          const nullifierStr = log.args.nullifier!.toString();
          const parsedBallot: BallotEnvelope = {
            version: Number(log.args.version ?? 1) as 1,
            electionId: String(electionId),
            keyId: log.args.keyId as string,
            iv: log.args.iv as string,
            wrappedKey: log.args.wrappedKey as string,
            ciphertext: log.args.ciphertext as string,
          };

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

      // BE-02: Deteksi omisi — cek apakah ada log relayer berstatus CONFIRMED yang tidak ditemukan pada event VoteCast
      const onChainNullifierSet = new Set(chainBallots.map((b) => b.nullifier));
      const missingConfirmedLogs = relayerLogs.filter(
        (l) => !onChainNullifierSet.has(l.nullifier),
      );
      if (missingConfirmedLogs.length > 0) {
        this.logger.warn(
          `Terdeteksi ${missingConfirmedLogs.length} log relayer CONFIRMED pada electionId=${electionId} yang tidak muncul di event VoteCast on-chain`,
        );
      }

      return chainBallots;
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
    candidateIds: bigint[],
    candidateCounts: bigint[],
    invalidBallots: bigint,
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
        functionName: 'publishResults',
        args: [
          BigInt(electionId),
          candidateIds,
          candidateCounts,
          invalidBallots,
          auditBundleHash,
        ],
      });

      const receipt = await publicClient.waitForTransactionReceipt({
        hash: txHash,
      });

      if (receipt.status === 'reverted') {
        throw new Error(
          `Transaksi publishResults (${txHash}) reverted di ResultsRegistry`,
        );
      }

      return txHash;
    } catch (error) {
      throw mapBlockchainError(error);
    }
  }
}

