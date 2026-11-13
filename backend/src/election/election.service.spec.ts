import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ElectionStatus, RegistrationStatus } from '@prisma/client';
import { Group, Identity } from '@semaphore-protocol/core';
import { electionScope } from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { ElectionService } from './election.service';

describe('ElectionService (Blockchain Read API & Election Configuration Sync)', () => {
  let electionService: ElectionService;

  const mockPrisma = {
    electionMetadata: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    voterRegistration: {
      findMany: jest.fn(),
    },
    candidateMetadata: {
      upsert: jest.fn(),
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
    readOnChainElection: jest.fn().mockResolvedValue(null),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ElectionService,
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

    electionService = module.get<ElectionService>(ElectionService);
  });

  it('mengembalikan konfigurasi pemilihan lengkap termasuk scope, publicKey, kandidat, dan groupMembers terurut', async () => {
    const id1 = new Identity();
    const id2 = new Identity();
    const commitments = [
      id1.commitment.toString(),
      id2.commitment.toString(),
    ];
    const expectedGroup = new Group([id1.commitment, id2.commitment]);
    const expectedRoot = expectedGroup.root.toString();

    mockPrisma.electionMetadata.findUnique.mockResolvedValue({
      electionId: 1,
      title: 'Pemilihan Ketua BEM KM 2026',
      description: 'Deskripsi pemilihan',
      status: ElectionStatus.VOTING,
      semaphoreGroupId: '1',
      frozenMerkleRoot: expectedRoot,
      encryptionKeyId: '0xkeyid123',
      publicKeyJwk: { kty: 'RSA', n: 'abc', e: 'AQAB' },
      startTime: new Date('2026-11-13T00:00:00Z'),
      endTime: new Date('2026-11-20T00:00:00Z'),
      candidates: [
        {
          candidateId: '1',
          name: 'Paslon 01',
          vision: 'Visi 1',
          metadataUri: null,
        },
        {
          candidateId: '2',
          name: 'Paslon 02',
          vision: 'Visi 2',
          metadataUri: null,
        },
      ],
    });

    mockPrisma.voterRegistration.findMany.mockResolvedValue([
      {
        id: 'reg-1',
        leafIndex: 0,
        identityCommitment: commitments[0],
        onChainTxHash: '0xtx1',
        status: RegistrationStatus.REGISTERED,
      },
      {
        id: 'reg-2',
        leafIndex: 1,
        identityCommitment: commitments[1],
        onChainTxHash: '0xtx2',
        status: RegistrationStatus.REGISTERED,
      },
    ]);

    const config = await electionService.getElectionConfig(1);

    const expectedScope = electionScope({
      electionId: '1',
      chainId: 1337,
      votingContract: '0x0000000000000000000000000000000000000002',
    }).toString();

    expect(config.electionId).toBe(1);
    expect(config.scope).toBe(expectedScope);
    expect(config.keyId).toBe('0xkeyid123');
    expect(config.publicKey).toEqual({ kty: 'RSA', n: 'abc', e: 'AQAB' });
    expect(config.frozenMerkleRoot).toBe(expectedRoot);
    expect(config.currentMerkleRoot).toBe(expectedRoot);
    expect(config.groupMembers).toEqual(commitments);
    expect(config.candidates).toHaveLength(2);
  });

  it('melempar NotFoundException (404) jika electionId tidak ditemukan', async () => {
    mockPrisma.electionMetadata.findUnique.mockResolvedValue(null);

    await expect(electionService.getElectionConfig(999)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('mensinkronisasi pemilihan, men-generate kunci RSA-OAEP, dan membekukan Merkle root saat beralih ke VOTING', async () => {
    const id1 = new Identity();
    const id2 = new Identity();
    const expectedGroup = new Group([id1.commitment, id2.commitment]);
    const expectedRoot = expectedGroup.root.toString();

    mockPrisma.electionMetadata.findUnique
      .mockResolvedValueOnce({
        electionId: 1,
        title: 'Pemilihan Ketua BEM KM 2026',
        description: 'Deskripsi',
        status: ElectionStatus.REGISTRATION,
        semaphoreGroupId: '1',
        frozenMerkleRoot: null,
        startTime: new Date('2026-11-13T00:00:00Z'),
        endTime: new Date('2026-11-20T00:00:00Z'),
      })
      .mockResolvedValueOnce({
        electionId: 1,
        title: 'Pemilihan Ketua BEM KM 2026',
        description: 'Deskripsi',
        status: ElectionStatus.VOTING,
        semaphoreGroupId: '1',
        frozenMerkleRoot: expectedRoot,
        encryptionKeyId: '0xgenerated',
        publicKeyJwk: { kty: 'RSA', n: 'abc', e: 'AQAB' },
        startTime: new Date('2026-11-13T00:00:00Z'),
        endTime: new Date('2026-11-20T00:00:00Z'),
        candidates: [],
      });

    mockPrisma.voterRegistration.findMany.mockResolvedValue([
      {
        id: 'reg-1',
        leafIndex: 0,
        identityCommitment: id1.commitment.toString(),
        onChainTxHash: '0xtx1',
        status: RegistrationStatus.REGISTERED,
      },
      {
        id: 'reg-2',
        leafIndex: 1,
        identityCommitment: id2.commitment.toString(),
        onChainTxHash: '0xtx2',
        status: RegistrationStatus.REGISTERED,
      },
    ]);

    mockPrisma.electionMetadata.upsert.mockImplementation(
      async ({ create }) => create,
    );

    const synced = await electionService.syncElection(1, {
      status: ElectionStatus.VOTING,
    });

    expect(synced.election.status).toBe(ElectionStatus.VOTING);
    expect(synced.election.frozenMerkleRoot).toBe(expectedRoot);
    expect(synced.election.encryptionKeyId).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

