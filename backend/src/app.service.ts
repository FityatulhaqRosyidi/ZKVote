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
    if (this.blockchainService) {
      try {
        const publicClient = this.blockchainService.getPublicClient() as unknown as {
          getBlockNumber?: () => Promise<bigint>;
        };
        if (typeof publicClient?.getBlockNumber === 'function') {
          const blockNum = await publicClient.getBlockNumber();
          latestBlockNumber = Number(blockNum);
          rpcConnected = true;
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
        contracts: this.blockchainService?.getContractAddresses() ?? null,
      },
      relayerBacklog: relayerMetrics,
      oracleSync: oracleSyncMetrics,
    };
  }
}

