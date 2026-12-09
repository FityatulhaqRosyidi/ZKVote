import { Injectable, Optional } from '@nestjs/common';
import { RegistrationStatus, RelayerTxStatus } from '@prisma/client';
import { PrismaService } from './prisma/prisma.service';
import { BlockchainService } from './blockchain/blockchain.service';
import { SNARK_FIELD } from '@zkvote/crypto/ballot-format';

@Injectable()
export class AppService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly blockchainService?: BlockchainService,
  ) {}

  async getHealth() {
    let dbConnected = false;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbConnected = true;
    } catch {
      dbConnected = false;
    }

    return {
      status: dbConnected ? 'ok' : 'degraded',
      service: 'zkvote-backend',
      database: dbConnected ? 'connected' : 'disconnected',
      snarkFieldModulus: SNARK_FIELD.toString(),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Menyediakan metrik observability untuk RPC Besu, antrean backlog relayer,
   * progres sinkronisasi Eligibility Oracle, dan status pemilihan tanpa mengekspos
   * identitas pemilih atau mengaitkan pemilih dengan surat suara (OP-03).
   */
  async getObservabilityMetrics() {
    const health = await this.getHealth();

    let rpcConnected = false;
    let latestBlockNumber: number | null = null;
    let peerCount: number | null = null;
    let validatorCount: number | null = null;
    let quorumHealthy: boolean | null = null;

    if (this.blockchainService) {
      try {
        const publicClient = this.blockchainService.getPublicClient() as unknown as {
          getBlockNumber?: () => Promise<bigint>;
          request?: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
        };
        if (typeof publicClient?.getBlockNumber === 'function') {
          const blockNum = await publicClient.getBlockNumber();
          latestBlockNumber = Number(blockNum);
          rpcConnected = true;
        }
        if (rpcConnected && typeof publicClient?.request === 'function') {
          try {
            const rawPeers = await publicClient.request({
              method: 'net_peerCount',
              params: [],
            });
            if (typeof rawPeers === 'string' && /^0x[0-9a-fA-F]+$/.test(rawPeers)) {
              peerCount = Number.parseInt(rawPeers, 16);
            }
          } catch {
            // Node mungkin tidak mengekspos net_peerCount
          }

          try {
            const validators = await publicClient.request({
              method: 'qbft_getValidatorsByBlockNumber',
              params: ['latest'],
            });
            if (Array.isArray(validators)) {
              validatorCount = validators.length;
              // QBFT membutuhkan minimal ceil(2n/3) validator aktif; peerCount + 1 >= ceil(2n/3)
              const requiredQuorum = Math.ceil((2 * validatorCount) / 3);
              quorumHealthy =
                peerCount !== null
                  ? peerCount + 1 >= requiredQuorum
                  : validatorCount > 0;
            }
          } catch {
            // Node non-QBFT (mis. Hardhat) tidak mendukung qbft_getValidatorsByBlockNumber
          }
        }
      } catch {
        rpcConnected = false;
      }
    }

    let relayerMetrics = {
      queuedCount: 0,
      submittedPendingCount: 0,
      confirmedCount: 0,
      revertedCount: 0,
    };

    try {
      const logs = await this.prisma.relayerTransactionLog.findMany({});
      for (const log of logs) {
        if (log.status === RelayerTxStatus.QUEUED) relayerMetrics.queuedCount++;
        else if (log.status === RelayerTxStatus.SUBMITTED)
          relayerMetrics.submittedPendingCount++;
        else if (log.status === RelayerTxStatus.CONFIRMED)
          relayerMetrics.confirmedCount++;
        else if (log.status === RelayerTxStatus.REVERTED)
          relayerMetrics.revertedCount++;
      }
    } catch {
      // Abaikan jika tabel belum dimigrasi
    }

    let oracleSyncMetrics = {
      pendingApprovalRegistrations: 0,
      confirmedOnChainRegistrations: 0,
      rejectedRegistrations: 0,
    };

    try {
      const registrations = await this.prisma.voterRegistration.findMany({});
      for (const reg of registrations) {
        if (reg.status === RegistrationStatus.PENDING_APPROVAL)
          oracleSyncMetrics.pendingApprovalRegistrations++;
        else if (reg.status === RegistrationStatus.REGISTERED)
          oracleSyncMetrics.confirmedOnChainRegistrations++;
        else if (reg.status === RegistrationStatus.REJECTED)
          oracleSyncMetrics.rejectedRegistrations++;
      }
    } catch {
      // Abaikan jika tabel belum dimigrasi
    }

    return {
      ...health,
      blockchain: {
        chainId: this.blockchainService?.getChainId() ?? null,
        rpcConnected,
        latestBlockNumber,
        peerCount,
        validatorCount,
        quorumHealthy,
        contracts: this.blockchainService?.getContractAddresses() ?? null,
      },
      relayerBacklog: relayerMetrics,
      oracleSync: oracleSyncMetrics,
    };
  }
}

