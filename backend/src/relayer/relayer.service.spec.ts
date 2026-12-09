import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ElectionStatus, RelayerTxStatus } from '@prisma/client';
import * as semaphoreCore from '@semaphore-protocol/core';
import {
  BallotEnvelope,
  ballotMessage,
  electionScope,
} from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { RelayerService } from './relayer.service';
import { SubmitVoteDto } from './dto/submit-vote.dto';

jest.mock('@semaphore-protocol/core', () => {
  const actual = jest.requireActual('@semaphore-protocol/core');
  return {
    ...actual,
    verifyProof: jest.fn(),
  };
});

describe('RelayerService (Anonymous Vote Relayer & Sequential Nonce Queue)', () => {
  let relayerService: RelayerService;
  const mockedVerifyProof = semaphoreCore.verifyProof as jest.MockedFunction<
    typeof semaphoreCore.verifyProof
  >;

  const chainId = 1337;
  const votingContract = '0x0000000000000000000000000000000000000002';
  const expectedKeyId =
    '0x1111111111111111111111111111111111111111111111111111111111111111';
  const officialRoot = '12345678901234567890';

  const validBallot: BallotEnvelope = {
    version: 1,
    electionId: '1',
    keyId: expectedKeyId,
    iv: '0x00112233445566778899aabb',
    wrappedKey: '0xaabbccddeeff00112233445566778899',
    ciphertext: '0x99887766554433221100ffeeddccbbaa',
  };

  const validScope = electionScope({
    electionId: '1',
    chainId,
    votingContract,
  }).toString();

  const validMessage = ballotMessage(validBallot).toString();

  const buildValidDto = (nullifier = '999888777666555'): SubmitVoteDto => ({
    electionId: 1,
    ballot: { ...validBallot },
    proof: {
      merkleTreeDepth: 20,
      merkleTreeRoot: officialRoot,
      nullifier,
      message: validMessage,
      scope: validScope,
      points: ['1', '2', '3', '4', '5', '6', '7', '8'],
    },
  });

  const mockPublicClient = {
    readContract: jest.fn().mockResolvedValue(false),
    getTransactionCount: jest.fn().mockResolvedValue(10),
    waitForTransactionReceipt: jest.fn().mockResolvedValue({
      status: 'success',
      blockNumber: 55n,
    }),
  };

  const mockWalletClient = {
    writeContract: jest
      .fn()
      .mockResolvedValue(
        '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      ),
  };

  const mockPrisma = {
    electionMetadata: {
      findUnique: jest.fn(),
    },
    relayerTransactionLog: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  };

  const mockBlockchainService = {
    getChainId: jest.fn().mockReturnValue(chainId),
    getChain: jest.fn().mockReturnValue({ id: chainId }),
    getContractAddresses: jest.fn().mockReturnValue({
      electionManager: '0x0000000000000000000000000000000000000001',
      votingContract,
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
    mockedVerifyProof.mockResolvedValue(true);

    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      status: ElectionStatus.VOTING,
      encryptionKeyId: expectedKeyId,
      frozenMerkleRoot: officialRoot,
      startTime: new Date(Date.now() - 3600_000),
      endTime: new Date(Date.now() + 3600_000),
    });

    mockPrisma.relayerTransactionLog.findUnique.mockResolvedValue(null);
    mockPrisma.relayerTransactionLog.create.mockImplementation(
      async ({ data }) => ({
        id: `log-${data.nullifier}`,
        ...data,
      }),
    );
    mockPrisma.relayerTransactionLog.update.mockImplementation(
      async ({ where, data }) => ({
        id: where.id,
        ...data,
      }),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RelayerService,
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

    relayerService = module.get<RelayerService>(RelayerService);
  });

  it('memvalidasi ZKP & parameter ballot, mengelola nonce sekuensial, dan memanggil VotingContract.castVote', async () => {
    mockPublicClient.getTransactionCount.mockResolvedValue(10);
    mockWalletClient.writeContract
      .mockResolvedValueOnce('0xtxhash1')
      .mockResolvedValueOnce('0xtxhash2');

    const [res1, res2] = await Promise.all([
      relayerService.submitVote(buildValidDto('111')),
      relayerService.submitVote(buildValidDto('222')),
    ]);

    expect(res1.status).toBe(RelayerTxStatus.CONFIRMED);
    expect(res1.txHash).toBe('0xtxhash1');
    expect(res2.status).toBe(RelayerTxStatus.CONFIRMED);
    expect(res2.txHash).toBe('0xtxhash2');

    // Nonce harus sekuensial (10 lalu 11) meskipun kedua transaksi dikirim serentak
    expect(mockWalletClient.writeContract).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ nonce: 10 }),
    );
    expect(mockWalletClient.writeContract).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ nonce: 11 }),
    );
  });

  it('menolak (409 Conflict) saat terdeteksi double voting dengan nullifier yang sama', async () => {
    mockPrisma.relayerTransactionLog.findUnique.mockResolvedValueOnce({
      id: 'log-existing',
      nullifier: '999888777666555',
      status: RelayerTxStatus.CONFIRMED,
    });

    await expect(
      relayerService.submitVote(buildValidDto('999888777666555')),
    ).rejects.toThrow(ConflictException);
  });

  it('menolak (422 Unprocessable Entity) jika bukti ZKP tidak valid', async () => {
    mockedVerifyProof.mockResolvedValueOnce(false);

    await expect(relayerService.submitVote(buildValidDto())).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('menolak (422 Unprocessable Entity) jika ciphertext dimodifikasi (ballotMessage mismatch)', async () => {
    const tampered = buildValidDto();
    tampered.ballot!.ciphertext = '0x0000000000000000';

    await expect(relayerService.submitVote(tampered)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('menolak (403 Forbidden) jika pemilihan tidak sedang dalam fase VOTING', async () => {
    mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
      electionId: 1,
      status: ElectionStatus.CLOSED,
      encryptionKeyId: expectedKeyId,
      frozenMerkleRoot: officialRoot,
      startTime: new Date(Date.now() - 7200_000),
      endTime: new Date(Date.now() - 3600_000),
    });

    await expect(relayerService.submitVote(buildValidDto())).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('memetakan smart contract revert dan error RPC ke HttpException yang tepat dan mencatat REVERTED', async () => {
    mockWalletClient.writeContract.mockRejectedValueOnce(
      new Error('ContractFunctionExecutionError: NullifierAlreadyUsed()'),
    );

    await expect(relayerService.submitVote(buildValidDto())).rejects.toThrow(
      ConflictException,
    );

    mockWalletClient.writeContract.mockRejectedValueOnce(
      new Error('HttpRequestError: RPC connection refused'),
    );

    await expect(
      relayerService.submitVote(buildValidDto('777888999')),
    ).rejects.toThrow(BadGatewayException);
  });

  it('menolak (502 Bad Gateway) apabila pengecekan nullifierUsed ke RPC gagal dan tidak mengembalikannya sebagai false (BE-01 & T08)', async () => {
    mockPublicClient.readContract.mockRejectedValueOnce(
      new Error('HttpRequestError: Besu RPC node unreachable'),
    );

    await expect(
      relayerService.submitVote(buildValidDto('333444555')),
    ).rejects.toThrow(BadGatewayException);
    expect(mockWalletClient.writeContract).not.toHaveBeenCalled();
  });

  it('mempertahankan status SUBMITTED saat terjadi timeout receipt setelah writeContract dan merekonsiliasinya menjadi CONFIRMED tanpa suara ganda (BE-01 & T08)', async () => {
    const nullifier = '555666777888';
    const broadcastedTxHash =
      '0x9999111122223333444455556666777788889999000011112222333344445555';

    let storedLog: any = null;
    mockPrisma.relayerTransactionLog.findUnique.mockImplementation(
      async ({ where }) => {
        if (
          storedLog &&
          (where.id === storedLog.id || where.nullifier === storedLog.nullifier)
        ) {
          return storedLog;
        }
        return null;
      },
    );
    mockPrisma.relayerTransactionLog.create.mockImplementation(
      async ({ data }) => {
        storedLog = { id: 'log-timeout-1', ...data };
        return storedLog;
      },
    );
    mockPrisma.relayerTransactionLog.update.mockImplementation(
      async ({ data }) => {
        storedLog = { ...storedLog, ...data };
        return storedLog;
      },
    );

    mockWalletClient.writeContract.mockResolvedValueOnce(broadcastedTxHash);
    mockPublicClient.waitForTransactionReceipt.mockRejectedValueOnce(
      new Error('WaitForTransactionReceiptTimeoutError: Timed out waiting for receipt'),
    );

    await expect(
      relayerService.submitVote(buildValidDto(nullifier)),
    ).rejects.toThrow(BadGatewayException);

    // Status harus tetap SUBMITTED (bukan REVERTED) karena txHash sudah ter-broadcast
    expect(storedLog.status).toBe(RelayerTxStatus.SUBMITTED);
    expect(storedLog.txHash).toBe(broadcastedTxHash);

    // Rekonsiliasi transaksi menggantung ketika receipt akhirnya tersedia di blockchain
    mockPrisma.relayerTransactionLog.findMany.mockResolvedValueOnce([
      storedLog,
    ]);
    mockPublicClient.waitForTransactionReceipt.mockResolvedValueOnce({
      status: 'success',
      blockNumber: 90n,
    });

    const reconcileRes = await relayerService.reconcilePendingTransactions(1);
    expect(reconcileRes.checkedCount).toBe(1);
    expect(reconcileRes.confirmedCount).toBe(1);
    expect(storedLog.status).toBe(RelayerTxStatus.CONFIRMED);
  });
});

