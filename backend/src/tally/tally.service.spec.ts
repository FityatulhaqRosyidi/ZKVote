import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ElectionStatus, RelayerTxStatus } from '@prisma/client';
import { hexlify } from 'ethers';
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

describe('TallyService & AuditService (Ballot Decryption, ResultsRegistry & Audit Verification)', () => {
  let tallyService: TallyService;
  let auditService: AuditService;

  const mockPublicClient = {
    getLogs: jest.fn(),
    getTransactionReceipt: jest.fn(),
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
          ballotHash: '0x' + '11'.repeat(32),
          message: ballotMessage(ballot1),
          version: ballot1.version,
          keyId: ballot1.keyId,
          iv: ballot1.iv,
          wrappedKey: ballot1.wrappedKey,
          ciphertext: ballot1.ciphertext,
        },
        transactionHash: '0xtx1001',
        blockNumber: 10n,
      },
      {
        args: {
          electionId: 1n,
          nullifier: 1002n,
          ballotHash: '0x' + '22'.repeat(32),
          message: ballotMessage(ballot2),
          version: ballot2.version,
          keyId: ballot2.keyId,
          iv: ballot2.iv,
          wrappedKey: ballot2.wrappedKey,
          ciphertext: ballot2.ciphertext,
        },
        transactionHash: '0xtx1002',
        blockNumber: 11n,
      },
      {
        args: {
          electionId: 1n,
          nullifier: 1003n,
          ballotHash: '0x' + '33'.repeat(32),
          message: ballotMessage(ballot3),
          version: ballot3.version,
          keyId: ballot3.keyId,
          iv: ballot3.iv,
          wrappedKey: ballot3.wrappedKey,
          ciphertext: ballot3.ciphertext,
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
        functionName: 'publishResults',
        args: [1n, [1n, 2n], [2n, 1n], 0n, tallyResult.auditBundleHash],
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

    // Uji AuditService.verifyBallotReceipt berdasarkan nullifier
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

  it('mencegah tally ulang pada pemilihan yang sudah FINALIZED dan memulihkan publikasi on-chain secara idempoten (BE-02 & BE-05)', async () => {
    const { keyId, publicKey } = await ensureElectionKeyPair(1);

    // 1. Jika pemilihan sudah FINALIZED, executeTally harus menolak dengan 409 Conflict
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      status: ElectionStatus.FINALIZED,
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [{ candidateId: '1', name: 'Paslon 01' }],
      auditBundle: {
        id: 'audit-1',
        auditBundleHash: '0x' + '11'.repeat(32),
        publishedTxHash: '0xpub1',
      },
    });

    await expect(tallyService.executeTally(1)).rejects.toThrow(
      ConflictException,
    );

    // 2. Pada mode production, injeksi dto.ballots dan skipOnChainPublish harus ditolak (403 Forbidden)
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
        electionId: 1,
        status: ElectionStatus.CLOSED,
        encryptionKeyId: keyId,
        publicKeyJwk: publicKey,
        candidates: [{ candidateId: '1', name: 'Paslon 01' }],
        auditBundle: null,
      });

      await expect(
        tallyService.executeTally(1, { skipOnChainPublish: true }),
      ).rejects.toThrow(ForbiddenException);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('mendeteksi skenario audit adversarial: receipt palsu, transaksi QUEUED/REVERTED, verifikasi chain independen tanpa DB log, dan modifikasi hasil (BE-04 & T09)', async () => {
    const { keyId, publicKey } = await ensureElectionKeyPair(1);
    const validBallot = await createEncryptedTestBallot(
      '1',
      '1',
      publicKey,
      keyId,
    );
    const validMsgHash = ballotMessage(validBallot).toString();

    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      title: 'Pemilihan Ketua BEM KM 2026',
      status: ElectionStatus.VOTING,
      semaphoreGroupId: '1',
      frozenMerkleRoot: '123456789',
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [{ candidateId: '1', name: 'Paslon 01', vision: 'Visi 1' }],
      auditBundle: null,
    });

    // 1. Receipt palsu yang tidak ada di DB maupun on-chain -> verified: false
    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce(null);
    mockPublicClient.getLogs.mockResolvedValueOnce([]);
    const fakeReceipt = await auditService.verifyBallotReceipt(
      1,
      '999999999999',
    );
    expect(fakeReceipt.verified).toBe(false);
    expect(fakeReceipt.voteCastEventFound).toBe(false);

    // 2. Transaksi yang masih QUEUED atau REVERTED di log relayer lokal tanpa bukti VoteCast on-chain -> verified: false!
    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce({
      electionId: 1,
      nullifier: '777001',
      ballotHash: validMsgHash,
      txHash: null,
      status: RelayerTxStatus.QUEUED,
      confirmedAt: null,
    });
    mockPublicClient.getLogs.mockResolvedValueOnce([]);
    const queuedReceipt = await auditService.verifyBallotReceipt(1, '777001');
    expect(queuedReceipt.foundInLocalRelayerLog).toBe(true);
    expect(queuedReceipt.relayerStatus).toBe(RelayerTxStatus.QUEUED);
    expect(queuedReceipt.verified).toBe(false);

    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce({
      electionId: 1,
      nullifier: '777002',
      ballotHash: validMsgHash,
      txHash: '0xrevertedtx',
      status: RelayerTxStatus.REVERTED,
      confirmedAt: null,
    });
    mockPublicClient.getLogs.mockResolvedValueOnce([]);
    const revertedReceipt = await auditService.verifyBallotReceipt(1, '777002');
    expect(revertedReceipt.foundInLocalRelayerLog).toBe(true);
    expect(revertedReceipt.relayerStatus).toBe(RelayerTxStatus.REVERTED);
    expect(revertedReceipt.verified).toBe(false);

    // 3. Verifikasi independen langsung dari event VoteCast on-chain walaupun log DB relayer kosong -> verified: true
    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce(null);
    mockPublicClient.getLogs.mockResolvedValueOnce([
      {
        args: {
          electionId: 1n,
          nullifier: 888001n,
          ballotHash: '0x' + '44'.repeat(32),
          message: BigInt(validMsgHash),
          version: validBallot.version,
          keyId: validBallot.keyId,
          iv: validBallot.iv,
          wrappedKey: validBallot.wrappedKey,
          ciphertext: validBallot.ciphertext,
        },
        transactionHash: '0xchainonlytx',
        blockNumber: 42n,
      },
    ]);
    const chainIndependentReceipt = await auditService.verifyBallotReceipt(
      1,
      '888001',
    );
    expect(chainIndependentReceipt.verified).toBe(true);
    expect(chainIndependentReceipt.foundInLocalRelayerLog).toBe(false);
    expect(chainIndependentReceipt.voteCastEventFound).toBe(true);
    expect(chainIndependentReceipt.independentChainVerified).toBe(true);
    expect(chainIndependentReceipt.txHash).toBe('0xchainonlytx');
    expect(chainIndependentReceipt.blockNumber).toBe(42);

    // 4. Deteksi manipulasi hasil pada AuditBundle (integrityVerified: false)
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      title: 'Pemilihan Ketua BEM KM 2026',
      status: ElectionStatus.FINALIZED,
      semaphoreGroupId: '1',
      frozenMerkleRoot: '123456789',
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [{ candidateId: '1', name: 'Paslon 01', vision: 'Visi 1' }],
      auditBundle: {
        id: 'audit-tampered',
        auditBundleHash:
          '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
        totalBallots: 1,
        validBallots: 1,
        invalidBallots: 0,
        resultsJson: { '1': 999 }, // Hasil dimanipulasi di DB!
        exportedBallots: [
          {
            nullifier: '888001',
            ballotHash: validMsgHash,
            txHash: '0xchainonlytx',
            blockNumber: 42,
            encryptedBallot: validBallot,
            valid: true,
          },
        ],
        publishedTxHash: '0xpubtx',
        createdAt: new Date(),
      },
    });

    const tamperedAuditPkg = await auditService.getAuditPackage(1);
    expect(tamperedAuditPkg.auditBundle?.integrityVerified).toBe(false);
  });

  it('memvalidasi rentang blok (fromBlock/toBlock) pada executeTally (BE-02) dan menolak verified:true jika hanya ada log relayer lokal tanpa bukti on-chain (BE-04)', async () => {
    const { keyId, publicKey } = await ensureElectionKeyPair(1);
    const txHash64 = '0x' + 'aa'.repeat(32);

    // 1. BE-02: fromBlock > toBlock harus ditolak (400 BadRequestException)
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      status: ElectionStatus.CLOSED,
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [{ candidateId: '1', name: 'Paslon 01' }],
      auditBundle: null,
    });
    await expect(
      tallyService.executeTally(1, { fromBlock: 100, toBlock: 50 }),
    ).rejects.toThrow(BadRequestException);

    // 2. BE-02: fromBlock & toBlock diteruskan ke publicClient.getLogs
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      status: ElectionStatus.CLOSED,
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey,
      candidates: [{ candidateId: '1', name: 'Paslon 01' }],
      auditBundle: null,
    });
    mockPublicClient.getLogs.mockResolvedValueOnce([]);
    mockPrisma.auditBundle.upsert.mockResolvedValueOnce({
      id: 'audit-bounded',
      auditBundleHash: '0x' + '00'.repeat(32),
    });

    await tallyService.executeTally(1, {
      fromBlock: 10,
      toBlock: 50,
      skipOnChainPublish: true,
    });
    expect(mockPublicClient.getLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        fromBlock: 10n,
        toBlock: 50n,
      }),
    );

    // 3. BE-04: Log relayer CONFIRMED di DB lokal tanpa event VoteCast, tanpa receipt sukses on-chain, dan tanpa tally -> verified: false!
    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      status: ElectionStatus.VOTING,
      auditBundle: null,
    });
    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce({
      electionId: 1,
      nullifier: '555001',
      ballotHash: '12345',
      txHash: txHash64,
      status: RelayerTxStatus.CONFIRMED,
      confirmedAt: new Date(),
    });
    mockPublicClient.getLogs.mockResolvedValueOnce([]);
    mockPublicClient.getTransactionReceipt.mockRejectedValueOnce(
      new Error('Receipt not found'),
    );

    const localOnlyReceipt = await auditService.verifyBallotReceipt(
      1,
      '555001',
    );
    expect(localOnlyReceipt.foundInLocalRelayerLog).toBe(true);
    expect(localOnlyReceipt.localLogConfirmed).toBe(true);
    expect(localOnlyReceipt.txReceiptConfirmed).toBe(false);
    expect(localOnlyReceipt.voteCastEventFound).toBe(false);
    expect(localOnlyReceipt.verified).toBe(false);

    // 4. BE-04: Jika receipt on-chain dikonfirmasi sukses -> txReceiptConfirmed: true & verified: true
    mockPrisma.relayerTransactionLog.findFirst.mockResolvedValueOnce({
      electionId: 1,
      nullifier: '555002',
      ballotHash: '12345',
      txHash: txHash64,
      status: RelayerTxStatus.CONFIRMED,
      confirmedAt: new Date(),
    });
    mockPublicClient.getLogs.mockResolvedValueOnce([]);
    mockPublicClient.getTransactionReceipt.mockResolvedValueOnce({
      status: 'success',
    });

    const receiptConfirmed = await auditService.verifyBallotReceipt(
      1,
      '555002',
    );
    expect(receiptConfirmed.txReceiptConfirmed).toBe(true);
    expect(receiptConfirmed.independentChainVerified).toBe(true);
    expect(receiptConfirmed.verified).toBe(true);
  });
});

