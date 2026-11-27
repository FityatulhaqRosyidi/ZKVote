import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  ElectionStatus,
  Prisma,
  RegistrationStatus,
  RelayerTxStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { ElectionService } from './election.service';
import { RegistryService } from '../registry/registry.service';
import { AppService } from '../app.service';
import { resolveRequiredSecret } from '../common/config/security-config.util';

describe('ElectionService, Hardened Config & Database Integrity (BE-03, OP-01, OP-03, T07)', () => {
  let electionService: ElectionService;
  let registryService: RegistryService;
  let appService: AppService;

  const mockPrisma = {
    $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    voter: {
      findUnique: jest.fn(),
    },
    electionMetadata: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
    },
    candidateMetadata: {
      upsert: jest.fn(),
    },
    voterRegistration: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    },
    relayerTransactionLog: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };

  const mockBlockchainService = {
    getChainId: jest.fn().mockReturnValue(1337),
    getContractAddresses: jest.fn().mockReturnValue({
      electionManager: '0x0000000000000000000000000000000000000001',
      votingContract: '0x0000000000000000000000000000000000000002',
      resultsRegistry: '0x0000000000000000000000000000000000000003',
      semaphoreContract: '0x0000000000000000000000000000000000000004',
    }),
    getPublicClient: jest.fn().mockReturnValue({
      getBlockNumber: jest.fn().mockResolvedValue(128n),
    }),
    readOnChainElection: jest.fn().mockResolvedValue(null),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ElectionService,
        RegistryService,
        AppService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: BlockchainService,
          useValue: mockBlockchainService,
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
          },
        },
      ],
    }).compile();

    electionService = module.get<ElectionService>(ElectionService);
    registryService = module.get<RegistryService>(RegistryService);
    appService = module.get<AppService>(AppService);
  });

  it('mengunci metadata kritis (frozenMerkleRoot, kandidat, groupId, jadwal) selama fase VOTING serta menolak transisi status mundur (BE-03)', async () => {
    const startTime = new Date('2026-11-12T00:00:00Z');
    const endTime = new Date('2026-11-19T00:00:00Z');

    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      title: 'Pemilihan Ketua BEM KM 2026',
      status: ElectionStatus.VOTING,
      semaphoreGroupId: '1',
      frozenMerkleRoot: '12345678901234567890',
      encryptionKeyId: '0x1111',
      publicKeyJwk: {},
      startTime,
      endTime,
      candidates: [],
    });

    // 1. Transisi mundur dari VOTING ke REGISTRATION harus ditolak (403 Forbidden)
    await expect(
      electionService.syncElection(1, {
        status: ElectionStatus.REGISTRATION,
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2. Mengubah frozenMerkleRoot saat fase VOTING harus ditolak (403 Forbidden)
    await expect(
      electionService.syncElection(1, {
        frozenMerkleRoot: '99999999999999999999',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 3. Mengubah daftar kandidat saat fase VOTING harus ditolak (403 Forbidden)
    await expect(
      electionService.syncElection(1, {
        candidates: [{ candidateId: '3', name: 'Kandidat Susulan' }],
      }),
    ).rejects.toThrow(ForbiddenException);

    // 4. Ketidaksesuaian status DTO dengan ElectionManager on-chain harus ditolak (409 Conflict)
    mockBlockchainService.readOnChainElection.mockResolvedValueOnce({
      title: 'Pemilihan Ketua BEM KM 2026',
      statusIndex: 2, // VOTING on-chain
      groupId: '1',
      frozenMerkleRoot: '12345678901234567890',
      encryptionKeyId: null,
      startTime,
      endTime,
    });

    await expect(
      electionService.syncElection(1, {
        status: ElectionStatus.CLOSED,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('menangani race condition registrasi konkuren menggunakan kode constraint unik database P2002 (T07)', async () => {
    mockPrisma.voter.findUnique.mockResolvedValue({
      id: 'voter-race-1',
      externalId: '13521001',
      isEligible: true,
    });
    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      status: ElectionStatus.REGISTRATION,
    });
    // Simulasi dua request paralel lolos pengecekan findUnique awal secara bersamaan
    mockPrisma.voterRegistration.findUnique.mockResolvedValue(null);

    // Database menolak request kedua dengan Prisma P2002 Unique Constraint Violation
    const p2002Error = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on the fields: (`voterId`,`electionId`)',
      {
        code: 'P2002',
        clientVersion: '6.0.0',
      },
    );
    mockPrisma.voterRegistration.create.mockRejectedValueOnce(p2002Error);

    await expect(
      registryService.registerCommitment('voter-race-1', {
        electionId: 1,
        identityCommitment: '1234567890123456789012345',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('mewajibkan secret kuat dan menolak fallback development key pada mode production (OP-01) serta menyediakan metrik observability aman privasi (OP-03)', async () => {
    const prodConfig = {
      get: jest.fn((key: string) => {
        if (key === 'NODE_ENV') return 'production';
        if (key === 'JWT_SECRET')
          return 'zkvote-dev-jwt-secret-change-in-production';
        return undefined;
      }),
    } as unknown as ConfigService;

    // 1. Default dev secret pada mode production harus ditolak
    expect(() =>
      resolveRequiredSecret(prodConfig, 'JWT_SECRET', { minLength: 32 }),
    ).toThrow(/OP-01 Security/);

    // 2. Secret kosong pada mode production harus ditolak
    expect(() =>
      resolveRequiredSecret(prodConfig, 'ADMIN_API_KEY', { minLength: 16 }),
    ).toThrow(/OP-01 Security/);

    // 3. Metrik observability (OP-03) memuat status RPC, backlog relayer, dan oracle sync tanpa identitas pemilih
    mockPrisma.relayerTransactionLog.findMany.mockResolvedValueOnce([
      { status: RelayerTxStatus.CONFIRMED },
      { status: RelayerTxStatus.SUBMITTED },
    ]);
    mockPrisma.voterRegistration.findMany.mockResolvedValueOnce([
      { status: RegistrationStatus.REGISTERED },
      { status: RegistrationStatus.PENDING_APPROVAL },
    ]);

    const metrics = await appService.getObservabilityMetrics();
    expect(metrics.status).toBe('ok');
    expect(metrics.blockchain.rpcConnected).toBe(true);
    expect(metrics.blockchain.latestBlockNumber).toBe(128);
    expect(metrics.relayerBacklog).toEqual({
      queuedCount: 0,
      submittedPendingCount: 1,
      confirmedCount: 1,
      revertedCount: 0,
    });
    expect(metrics.oracleSync).toEqual({
      pendingApprovalRegistrations: 1,
      confirmedOnChainRegistrations: 1,
      rejectedRegistrations: 0,
    });
  });
});
