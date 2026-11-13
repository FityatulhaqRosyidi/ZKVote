import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ElectionStatus } from '@prisma/client';
import { hexlify } from 'ethers';
import { stringToHex } from 'viem';
import {
  BallotEnvelope,
  ballotAAD,
  ballotMessage,
} from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { ensureElectionKeyPair } from '../election/election-keys.util';
import { TallyService } from './tally.service';
import { AuditService } from '../audit/audit.service';

async function createEncryptedTestBallot(
  electionId: string,
  candidateId: string,
  publicKey: JsonWebKey,
  keyId: string,
): Promise<BallotEnvelope> {
  const rsaPublicKey = await crypto.subtle.importKey(
    'jwk',
    publicKey,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['wrapKey'],
  );

  const aesKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = JSON.stringify({ electionId, candidateId });

  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: ballotAAD(electionId, keyId) as BufferSource,
    },
    aesKey,
    new TextEncoder().encode(plaintext),
  );

  const wrappedKey = await crypto.subtle.wrapKey(
    'raw',
    aesKey,
    rsaPublicKey,
    'RSA-OAEP',
  );

  return {
    version: 1,
    electionId,
    keyId,
    iv: hexlify(iv),
    wrappedKey: hexlify(new Uint8Array(wrappedKey)),
    ciphertext: hexlify(new Uint8Array(ciphertext)),
  };
}

describe('TallyService & AuditService (Fase 5 — Dekripsi Ballot, ResultsRegistry & Audit API)', () => {
  let tallyService: TallyService;
  let auditService: AuditService;

  const mockPublicClient = {
    getLogs: jest.fn(),
    waitForTransactionReceipt: jest.fn().mockResolvedValue({
      status: 'success',
      blockNumber: 88n,
    }),
  };

  const mockWalletClient = {
    writeContract: jest.fn().mockResolvedValue('0xpublishtx123'),
  };

  const mockPrisma = {
    electionMetadata: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    voterRegistration: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    relayerTransactionLog: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
    },
    auditBundle: {
      upsert: jest.fn(),
    },
  };

  const mockBlockchainService = {
    getChain: jest.fn().mockReturnValue({ id: 1337 }),
    getContractAddresses: jest.fn().mockReturnValue({
      electionManager: '0x0000000000000000000000000000000000000001',
      votingContract: '0x0000000000000000000000000000000000000002',
      resultsRegistry: '0x0000000000000000000000000000000000000003',
      semaphoreContract: '0x0000000000000000000000000000000000000004',
    }),
    getPublicClient: jest.fn().mockReturnValue(mockPublicClient),
    getWalletClient: jest.fn().mockReturnValue(mockWalletClient),
    getRelayerAccount: jest.fn().mockReturnValue({
      address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TallyService,
        AuditService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: BlockchainService,
          useValue: mockBlockchainService,
        },
      ],
    }).compile();

    tallyService = module.get<TallyService>(TallyService);
    auditService = module.get<AuditService>(AuditService);
  });

  it('menolak eksekusi tally (403 Forbidden) jika pemilihan masih berstatus VOTING', async () => {
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      status: ElectionStatus.VOTING,
      candidates: [],
    });

    await expect(tallyService.executeTally(1)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('mendekripsi seluruh ballot dari event VoteCast, memanggil ResultsRegistry.publishResult, dan memverifikasi integritas AuditBundle', async () => {
    const { keyId, publicKey } = await ensureElectionKeyPair(1);

    const ballot1 = await createEncryptedTestBallot(
      '1',
      '1',
      publicKey,
      keyId,
    );
    const ballot2 = await createEncryptedTestBallot(
      '1',
      '2',
      publicKey,
      keyId,
    );
    const ballot3 = await createEncryptedTestBallot(
      '1',
      '1',
      publicKey,
      keyId,
    );

    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      title: 'Pemilihan Ketua BEM KM 2026',
      status: ElectionStatus.CLOSED,
      semaphoreGroupId: '1',
      frozenMerkleRoot: '123456789',
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [
        { candidateId: '1', name: 'Paslon 01', vision: 'Visi 1' },
        { candidateId: '2', name: 'Paslon 02', vision: 'Visi 2' },
      ],
    });

    mockPublicClient.getLogs.mockResolvedValueOnce([
      {
        args: {
          electionId: 1n,
          nullifier: 1001n,
          encryptedBallot: stringToHex(JSON.stringify(ballot1)),
          message: ballotMessage(ballot1),
        },
        transactionHash: '0xtx1001',
        blockNumber: 10n,
      },
      {
        args: {
          electionId: 1n,
          nullifier: 1002n,
          encryptedBallot: stringToHex(JSON.stringify(ballot2)),
          message: ballotMessage(ballot2),
        },
        transactionHash: '0xtx1002',
        blockNumber: 11n,
      },
      {
        args: {
          electionId: 1n,
          nullifier: 1003n,
          encryptedBallot: stringToHex(JSON.stringify(ballot3)),
          message: ballotMessage(ballot3),
        },
        transactionHash: '0xtx1003',
        blockNumber: 12n,
      },
    ]);

    let savedAuditBundle: any = null;
    mockPrisma.auditBundle.upsert.mockImplementation(async ({ create }) => {
      savedAuditBundle = {
        id: 'audit-bundle-1',
        createdAt: new Date('2026-11-13T12:00:00Z'),
        ...create,
      };
      return savedAuditBundle;
    });

    const tallyResult = await tallyService.executeTally(1);

    expect(tallyResult.totalBallots).toBe(3);
    expect(tallyResult.validBallots).toBe(3);
    expect(tallyResult.invalidBallots).toBe(0);
    expect(tallyResult.results).toEqual({
      '1': 2,
      '2': 1,
    });
    expect(tallyResult.publishedTxHash).toBe('0xpublishtx123');
    expect(tallyResult.auditBundleHash).toMatch(/^0x[0-9a-f]{64}$/);

    expect(mockWalletClient.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: 'publishResult',
        args: [1n, [2n, 1n], tallyResult.auditBundleHash],
      }),
    );

    // Uji AuditService.getAuditPackage & verifikasi integritas hash ulang
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      title: 'Pemilihan Ketua BEM KM 2026',
      status: ElectionStatus.FINALIZED,
      semaphoreGroupId: '1',
      frozenMerkleRoot: '123456789',
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [
        { candidateId: '1', name: 'Paslon 01', vision: 'Visi 1' },
        { candidateId: '2', name: 'Paslon 02', vision: 'Visi 2' },
      ],
      auditBundle: savedAuditBundle,
    });

    const auditPackage = await auditService.getAuditPackage(1);
    expect(auditPackage.auditBundle?.integrityVerified).toBe(true);
    expect(auditPackage.auditBundle?.recomputedAuditBundleHash).toBe(
      tallyResult.auditBundleHash,
    );
    expect(auditPackage.auditBundle?.results).toEqual({ '1': 2, '2': 1 });

    // Uji AuditService.verifyBallotReceipt berdasarkan nullifier (PS-02)
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      auditBundle: savedAuditBundle,
    });
    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce({
      electionId: 1,
      nullifier: '1002',
      ballotHash: ballotMessage(ballot2).toString(),
      txHash: '0xtx1002',
      status: 'CONFIRMED',
      confirmedAt: new Date('2026-11-13T11:00:00Z'),
    });

    const receipt = await auditService.verifyBallotReceipt(1, '1002');
    expect(receipt.verified).toBe(true);
    expect(receipt.includedInTally).toBe(true);
    expect(receipt.txHash).toBe('0xtx1002');
  });
});

