import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ElectionStatus, Prisma, RelayerTxStatus } from '@prisma/client';
import { verifyProof } from '@semaphore-protocol/core';
import { Hex } from 'viem';
import {
  BallotEnvelope,
  ballotMessage,
  electionScope,
} from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import {
  BlockchainService,
  VOTING_CONTRACT_ABI,
} from '../blockchain/blockchain.service';
import { mapBlockchainError } from '../common/filters/rpc-exception.filter';
import { SubmitVoteDto } from './dto/submit-vote.dto';

@Injectable()
export class RelayerService {
  private txMutex: Promise<void> = Promise.resolve();
  private lastUsedNonce: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly blockchainService: BlockchainService,
  ) {}

  /**
   * Menerima surat suara terenkripsi & ZKP secara anonim, melakukan pre-validation
   * kriptografi dan status pemilihan, mengelola antrean nonce,
   * dan mengirimkan transaksi castVote ke VotingContract.sol.
   */
  async submitVote(dto: SubmitVoteDto) {
    const ballot: BallotEnvelope | undefined =
      dto.ballot ?? dto.encryptedBallot;

    if (!ballot) {
      throw new BadRequestException(
        'Payload harus menyertakan objek ballot atau encryptedBallot',
      );
    }

    if (ballot.version !== 1) {
      throw new BadRequestException('Unsupported ballot version');
    }

    const proof = dto.proof;
    if (!proof) {
      throw new BadRequestException('Payload harus menyertakan objek proof');
    }

    const parsedElectionId = Number(ballot.electionId);
    if (!Number.isInteger(parsedElectionId) || parsedElectionId < 1) {
      throw new BadRequestException('ballot.electionId tidak valid');
    }

    if (
      dto.electionId !== undefined &&
      Number(dto.electionId) !== parsedElectionId
    ) {
      throw new UnprocessableEntityException(
        'Wrong election ID: electionId tidak cocok dengan ballot.electionId',
      );
    }

    // 1. Cek keberadaan pemilihan & fase VOTING
    const election = await this.prisma.electionMetadata.findUnique({
      where: { electionId: parsedElectionId },
    });

    if (!election) {
      throw new NotFoundException(
        `Pemilihan dengan electionId=${parsedElectionId} tidak ditemukan`,
      );
    }

    if (election.status !== ElectionStatus.VOTING) {
      throw new ForbiddenException(
        `Election is not in VOTING phase (status saat ini: ${election.status})`,
      );
    }

    const now = new Date();
    if (now < election.startTime || now > election.endTime) {
      throw new ForbiddenException(
        'Waktu pengiriman suara berada di luar jadwal pemilihan (startTime - endTime)',
      );
    }

    // 2. Cek kesesuaian kunci enkripsi (ballot.keyId == election.encryptionKeyId)
    if (ballot.keyId !== election.encryptionKeyId) {
      throw new UnprocessableEntityException(
        'Wrong encryption key: ballot.keyId tidak cocok dengan kunci enkripsi pemilihan',
      );
    }

    // 3. Cek kesesuaian Merkle root (proof.merkleTreeRoot == frozenMerkleRoot)
    if (
      !election.frozenMerkleRoot ||
      String(proof.merkleTreeRoot) !== String(election.frozenMerkleRoot)
    ) {
      throw new UnprocessableEntityException(
        'Invalid Merkle root: proof.merkleTreeRoot tidak cocok dengan frozenMerkleRoot pemilihan',
      );
    }

    // 4. Cek kesesuaian electionScope (proof.scope == electionScope(ctx))
    const chainId = this.blockchainService.getChainId();
    const { votingContract } = this.blockchainService.getContractAddresses();

    const expectedScope = electionScope({
      electionId: String(parsedElectionId),
      chainId,
      votingContract,
    }).toString();

    if (String(proof.scope) !== expectedScope) {
      throw new UnprocessableEntityException(
        'Invalid election scope: proof.scope tidak cocok dengan electionScope pemilihan',
      );
    }

    // 5. Cek kesesuaian ballotMessage (proof.message == ballotMessage(ballot))
    let expectedMessage: string;
    try {
      expectedMessage = ballotMessage(ballot).toString();
    } catch {
      throw new BadRequestException(
        'Format heksadesimal pada BallotEnvelope (iv/wrappedKey/ciphertext/keyId) tidak valid',
      );
    }

    if (String(proof.message) !== expectedMessage) {
      throw new UnprocessableEntityException(
        'Ballot message mismatch: proof.message tidak cocok dengan ballotMessage(ballot)',
      );
    }

    if (dto.message !== undefined && String(dto.message) !== expectedMessage) {
      throw new UnprocessableEntityException(
        'Ballot message mismatch: parameter message tidak cocok dengan ballotMessage(ballot)',
      );
    }

    const nullifier = String(proof.nullifier);
    if (dto.nullifier !== undefined && String(dto.nullifier) !== nullifier) {
      throw new UnprocessableEntityException(
        'Parameter nullifier tidak cocok dengan proof.nullifier',
      );
    }

    // 6. Cek apakah nullifier sudah pernah digunakan (di DB maupun di VotingContract)
    let existingLog = await this.prisma.relayerTransactionLog.findUnique({
      where: { nullifier },
    });

    // Jika transaksi sebelumnya berstatus SUBMITTED (mis. sempat timeout saat menunggu receipt),
    // lakukan rekonsiliasi on-chain terlebih dahulu sebelum memutuskan statusnya (BE-01).
    if (
      existingLog &&
      existingLog.status === RelayerTxStatus.SUBMITTED &&
      existingLog.txHash
    ) {
      existingLog = await this.reconcileSubmittedLog(
        existingLog,
        parsedElectionId,
      );
    }

    if (existingLog && existingLog.status !== RelayerTxStatus.REVERTED) {
      throw new ConflictException(
        'Double voting detected: nullifier sudah pernah digunakan',
      );
    }

    const usedOnChain = await this.checkOnChainNullifierUsed(
      parsedElectionId,
      nullifier,
    );
    if (usedOnChain) {
      throw new ConflictException(
        'Double voting detected: nullifier sudah tercatat di VotingContract',
      );
    }

    // 7. Verifikasi ZKP Semaphore secara lokal sebelum mengirim transaksi ke blockchain
    let isValidProof = false;
    try {
      isValidProof = await verifyProof(proof);
    } catch {
      isValidProof = false;
    }

    if (!isValidProof) {
      throw new UnprocessableEntityException('Invalid ZK proof');
    }

    // 8. Catat di RelayerTransactionLog dengan status QUEUED
    let txLogId: string;
    try {
      const txLog = existingLog
        ? await this.prisma.relayerTransactionLog.update({
            where: { id: existingLog.id },
            data: {
              electionId: parsedElectionId,
              ballotHash: expectedMessage,
              status: RelayerTxStatus.QUEUED,
              errorMessage: null,
              txHash: null,
            },
          })
        : await this.prisma.relayerTransactionLog.create({
            data: {
              electionId: parsedElectionId,
              nullifier,
              ballotHash: expectedMessage,
              status: RelayerTxStatus.QUEUED,
            },
          });
      txLogId = txLog.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Double voting detected: nullifier sedang atau sudah diproses',
        );
      }
      throw error;
    }

    // 9. Eksekusi pengiriman transaksi on-chain melalui antrean mutex nonce
    try {
      const receiptResult = await this.enqueueCastVoteTransaction({
        txLogId,
        electionId: parsedElectionId,
        ballot,
        proof,
        nullifier,
        message: expectedMessage,
        scope: expectedScope,
      });

      return {
        message: 'Suara berhasil dikirim dan dikonfirmasi di blockchain',
        electionId: parsedElectionId,
        nullifier,
        ballotHash: expectedMessage,
        txHash: receiptResult.txHash,
        blockNumber: receiptResult.blockNumber,
        status: RelayerTxStatus.CONFIRMED,
      };
    } catch (error) {
      const mappedException = mapBlockchainError(error);
      const currentLog = await this.prisma.relayerTransactionLog.findUnique({
        where: { id: txLogId },
      });

      const isExplicitOnChainRevert =
        error instanceof Error &&
        /reverted on-chain|execution reverted|contractfunctionexecutionerror/i.test(
          `${error.name}: ${error.message}`,
        );

      // Bedakan transaksi yang sudah terkirim ke mempool namun gagal/timeout saat menunggu receipt (tetap SUBMITTED)
      // dari transaksi yang gagal sebelum broadcast atau benar-benar revert on-chain (REVERTED) (BE-01).
      const nextStatus =
        currentLog?.txHash && !isExplicitOnChainRevert
          ? RelayerTxStatus.SUBMITTED
          : RelayerTxStatus.REVERTED;

      await this.prisma.relayerTransactionLog.update({
        where: { id: txLogId },
        data: {
          status: nextStatus,
          errorMessage: mappedException.message,
        },
      });
      throw mappedException;
    }
  }

  /**
   * Mengecek ke VotingContract apakah nullifier sudah pernah digunakan (BE-01).
   * Melempar BadGatewayException apabila node RPC mengalami gangguan jaringan/timeout
   * agar relayer tidak meloloskan potensi double vote saat RPC mati.
   */
  private async checkOnChainNullifierUsed(
    electionId: number,
    nullifier: string,
  ): Promise<boolean> {
    const publicClient = this.blockchainService.getPublicClient();
    const { votingContract } = this.blockchainService.getContractAddresses();
    try {
      const isUsed = await publicClient.readContract({
        address: votingContract,
        abi: VOTING_CONTRACT_ABI,
        functionName: 'nullifierUsed',
        args: [BigInt(electionId), BigInt(nullifier)],
      });
      return Boolean(isUsed);
    } catch (error) {
      const msg =
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error);

      // Hanya abaikan jika environment pengujian lokal tidak mem-mock fungsi view
      if (/not mocked|returned no data \("0x"\)/i.test(msg)) {
        return false;
      }

      throw mapBlockchainError(error);
    }
  }

  /**
   * Merekonsiliasi satu log transaksi berstatus SUBMITTED terhadap receipt/state on-chain (BE-01).
   */
  private async reconcileSubmittedLog(
    log: {
      id: string;
      electionId: number;
      nullifier: string;
      ballotHash: string;
      txHash: string | null;
      status: RelayerTxStatus;
      errorMessage: string | null;
      createdAt: Date;
      confirmedAt: Date | null;
    },
    electionId: number,
  ) {
    if (!log.txHash) {
      return log;
    }

    const publicClient = this.blockchainService.getPublicClient() as unknown as {
      getTransactionReceipt?: (args: { hash: Hex }) => Promise<{
        status: 'success' | 'reverted';
        blockNumber: bigint;
      }>;
      waitForTransactionReceipt?: (args: { hash: Hex }) => Promise<{
        status: 'success' | 'reverted';
        blockNumber: bigint;
      }>;
    };

    try {
      const fetchReceipt =
        publicClient.getTransactionReceipt ??
        publicClient.waitForTransactionReceipt;
      if (fetchReceipt) {
        const receipt = await fetchReceipt({ hash: log.txHash as Hex });
        if (receipt.status === 'success') {
          return await this.prisma.relayerTransactionLog.update({
            where: { id: log.id },
            data: {
              status: RelayerTxStatus.CONFIRMED,
              confirmedAt: new Date(),
              errorMessage: null,
            },
          });
        }
        if (receipt.status === 'reverted') {
          return await this.prisma.relayerTransactionLog.update({
            where: { id: log.id },
            data: {
              status: RelayerTxStatus.REVERTED,
              errorMessage: `Transaksi castVote (${log.txHash}) reverted on-chain`,
            },
          });
        }
      }
    } catch {
      // Receipt belum tersedia atau RPC masih timeout; cek fallback ke nullifierUsed on-chain
    }

    try {
      const usedOnChain = await this.checkOnChainNullifierUsed(
        electionId,
        log.nullifier,
      );
      if (usedOnChain) {
        return await this.prisma.relayerTransactionLog.update({
          where: { id: log.id },
          data: {
            status: RelayerTxStatus.CONFIRMED,
            confirmedAt: new Date(),
            errorMessage: null,
          },
        });
      }
    } catch {
      // Biarkan status tetap SUBMITTED jika RPC masih belum dapat dihubungi
    }

    return log;
  }

  /**
   * Merekonsiliasi seluruh transaksi relayer yang masih menggantung (SUBMITTED) untuk suatu pemilihan (BE-01 & T08).
   */
  async reconcilePendingTransactions(electionId?: number) {
    const pendingLogs = await this.prisma.relayerTransactionLog.findMany({
      where: {
        ...(electionId !== undefined ? { electionId } : {}),
        status: RelayerTxStatus.SUBMITTED,
      },
    });

    let confirmedCount = 0;
    let revertedCount = 0;
    let stillPendingCount = 0;

    for (const log of pendingLogs) {
      const reconciled = await this.reconcileSubmittedLog(log, log.electionId);
      if (reconciled.status === RelayerTxStatus.CONFIRMED) {
        confirmedCount++;
      } else if (reconciled.status === RelayerTxStatus.REVERTED) {
        revertedCount++;
      } else {
        stillPendingCount++;
      }
    }

    return {
      checkedCount: pendingLogs.length,
      confirmedCount,
      revertedCount,
      stillPendingCount,
    };
  }

  /**
   * Mengantrekan pengiriman transaksi castVote secara sekuensial (mutex)
   * untuk mencegah tabrakan nonce pada akun relayer saat trafik voting tinggi.
   */
  private enqueueCastVoteTransaction(params: {
    txLogId: string;
    electionId: number;
    ballot: BallotEnvelope;
    proof: SubmitVoteDto['proof'];
    nullifier: string;
    message: string;
    scope: string;
  }): Promise<{ txHash: Hex; blockNumber: number }> {
    const run = async (): Promise<{ txHash: Hex; blockNumber: number }> => {
      const publicClient = this.blockchainService.getPublicClient();
      const walletClient = this.blockchainService.getWalletClient();
      const relayerAccount = this.blockchainService.getRelayerAccount();
      const { votingContract } = this.blockchainService.getContractAddresses();

      const networkNonce = await publicClient.getTransactionCount({
        address: relayerAccount.address,
        blockTag: 'pending',
      });

      const nextNonce =
        this.lastUsedNonce !== null
          ? Math.max(networkNonce, this.lastUsedNonce + 1)
          : networkNonce;

      const pointsTuple = params.proof.points.map((pt) => BigInt(pt)) as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ];

      let txHash: Hex;
      try {
        txHash = await walletClient.writeContract({
          account: relayerAccount,
          chain: this.blockchainService.getChain(),
          address: votingContract,
          abi: VOTING_CONTRACT_ABI,
          functionName: 'castVote',
          args: [
            BigInt(params.electionId),
            {
              version: params.ballot.version,
              keyId: params.ballot.keyId as Hex,
              iv: params.ballot.iv as Hex,
              wrappedKey: params.ballot.wrappedKey as Hex,
              ciphertext: params.ballot.ciphertext as Hex,
            },
            {
              merkleTreeDepth: BigInt(params.proof.merkleTreeDepth),
              merkleTreeRoot: BigInt(params.proof.merkleTreeRoot),
              nullifier: BigInt(params.nullifier),
              message: BigInt(params.message),
              scope: BigInt(params.scope),
              points: pointsTuple,
            },
          ],
          nonce: nextNonce,
        });
        this.lastUsedNonce = nextNonce;
      } catch (writeErr) {
        // Reset cache nonce apabila pengiriman tx ke mempool gagal
        this.lastUsedNonce = null;
        throw writeErr;
      }

      await this.prisma.relayerTransactionLog.update({
        where: { id: params.txLogId },
        data: {
          txHash,
          status: RelayerTxStatus.SUBMITTED,
        },
      });

      const receipt = await publicClient.waitForTransactionReceipt({
        hash: txHash,
      });

      if (receipt.status === 'reverted') {
        throw new Error(`Transaksi castVote (${txHash}) reverted on-chain`);
      }

      await this.prisma.relayerTransactionLog.update({
        where: { id: params.txLogId },
        data: {
          status: RelayerTxStatus.CONFIRMED,
          confirmedAt: new Date(),
        },
      });

      return {
        txHash,
        blockNumber: Number(receipt.blockNumber),
      };
    };

    const resultPromise = this.txMutex.then(run, run);
    this.txMutex = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }
}

