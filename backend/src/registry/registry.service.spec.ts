import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { ElectionStatus, RegistrationStatus } from '@prisma/client';
import { SNARK_FIELD } from '@zkvote/crypto/ballot-format';
import { PrismaService } from '../prisma/prisma.service';
import {
  RegistryService,
  verifySnapshotSignature,
} from './registry.service';

describe('RegistryService (Voter Commitment Registration & Oracle Snapshot)', () => {
  let registryService: RegistryService;

  const mockPrisma = {
    voter: {
      findUnique: jest.fn(),
    },
    electionMetadata: {
      findUnique: jest.fn(),
    },
    voterRegistration: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    eligibilitySnapshot: {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const validCommitment =
    '12345678901234567890123456789012345678901234567890123456789012345';

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RegistryService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'REGISTRY_SIGNING_KEY') {
                return '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
              }
              if (key === 'SNAPSHOT_TTL_SECONDS') {
                return '300';
              }
              return undefined;
            }),
          },
        },
      ],
    }).compile();

    registryService = module.get<RegistryService>(RegistryService);
  });

  describe('registerCommitment', () => {
    it('menerima komitmen valid dari pemilih berhak dan menyimpan status PENDING_APPROVAL', async () => {
      mockPrisma.voter.findUnique.mockResolvedValue({
        id: 'voter-1',
        externalId: '13521001',
        isEligible: true,
      });
      mockPrisma.electionMetadata.findUnique.mockResolvedValue({
        electionId: 1,
        status: ElectionStatus.REGISTRATION,
      });
      mockPrisma.voterRegistration.findUnique.mockResolvedValue(null);
      mockPrisma.voterRegistration.create.mockResolvedValue({
        id: 'reg-1',
        voterId: 'voter-1',
        electionId: 1,
        identityCommitment: validCommitment,
        status: RegistrationStatus.PENDING_APPROVAL,
        registeredAt: new Date('2026-11-13T00:00:00Z'),
      });

      const response = await registryService.registerCommitment('voter-1', {
        electionId: 1,
        identityCommitment: validCommitment,
      });

      expect(response.message).toBe('Registrasi diterima — pending approval');
      expect(response.registration.status).toBe(
        RegistrationStatus.PENDING_APPROVAL,
      );
      expect(response.registration.identityCommitment).toBe(validCommitment);
    });

    it('menolak (400 Bad Request) jika identityCommitment >= SNARK_FIELD atau <= 0', async () => {
      await expect(
        registryService.registerCommitment('voter-1', {
          electionId: 1,
          identityCommitment: SNARK_FIELD.toString(),
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        registryService.registerCommitment('voter-1', {
          electionId: 1,
          identityCommitment: '0',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('menolak (403 Forbidden) jika pemilih tidak memiliki hak pilih (isEligible = false)', async () => {
      mockPrisma.voter.findUnique.mockResolvedValue({
        id: 'voter-ineligible',
        externalId: '13521099',
        isEligible: false,
      });

      await expect(
        registryService.registerCommitment('voter-ineligible', {
          electionId: 1,
          identityCommitment: validCommitment,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('menolak (409 Conflict) jika pemilih mencoba registrasi ganda pada election yang sama', async () => {
      mockPrisma.voter.findUnique.mockResolvedValue({
        id: 'voter-1',
        externalId: '13521001',
        isEligible: true,
      });
      mockPrisma.electionMetadata.findUnique.mockResolvedValue({
        electionId: 1,
        status: ElectionStatus.REGISTRATION,
      });
      mockPrisma.voterRegistration.findUnique.mockResolvedValueOnce({
        id: 'reg-existing',
        voterId: 'voter-1',
        electionId: 1,
      });

      await expect(
        registryService.registerCommitment('voter-1', {
          electionId: 1,
          identityCommitment: validCommitment,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('menolak (409 Conflict) jika identityCommitment sudah dipakai pemilih lain', async () => {
      mockPrisma.voter.findUnique.mockResolvedValue({
        id: 'voter-2',
        externalId: '13521002',
        isEligible: true,
      });
      mockPrisma.electionMetadata.findUnique.mockResolvedValue({
        electionId: 1,
        status: ElectionStatus.REGISTRATION,
      });
      // Cek voterId_electionId -> belum ada
      mockPrisma.voterRegistration.findUnique.mockResolvedValueOnce(null);
      // Cek electionId_identityCommitment -> sudah dipakai
      mockPrisma.voterRegistration.findUnique.mockResolvedValueOnce({
        id: 'reg-existing',
        voterId: 'voter-1',
        electionId: 1,
        identityCommitment: validCommitment,
      });

      await expect(
        registryService.registerCommitment('voter-2', {
          electionId: 1,
          identityCommitment: validCommitment,
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('createSignedEligibilitySnapshot & confirmOnChainRegistrations', () => {
    it('menghasilkan SignedEligibilitySnapshot dengan tanda tangan ECDSA valid dan versi monotonik', async () => {
      mockPrisma.electionMetadata.findUnique.mockResolvedValue({
        electionId: 1,
        semaphoreGroupId: '1',
      });
      mockPrisma.voterRegistration.findMany.mockResolvedValue([
        {
          id: 'reg-1',
          identityCommitment: validCommitment,
        },
      ]);
      mockPrisma.eligibilitySnapshot.findFirst.mockResolvedValue({
        electionId: 1,
        version: 3,
      });
      mockPrisma.eligibilitySnapshot.create.mockResolvedValue({
        id: 'snap-4',
      });

      const snapshot =
        await registryService.createSignedEligibilitySnapshot(1);

      expect(snapshot.electionId).toBe(1);
      expect(snapshot.groupId).toBe('1');
      expect(snapshot.version).toBe(4);
      expect(snapshot.commitments).toEqual([
        {
          registrationId: 'reg-1',
          identityCommitment: validCommitment,
        },
      ]);
      expect(snapshot.expiresAt).toBeGreaterThan(snapshot.issuedAt);

      const recoveredSigner = verifySnapshotSignature(snapshot);
      expect(recoveredSigner).toBe(snapshot.signerAddress);
      expect(recoveredSigner).toBe(
        '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      );
    });

    it('memperbarui status ke REGISTERED, menyimpan txHash dan leafIndex saat konfirmasi Oracle diterima', async () => {
      const confirmedAt = new Date('2026-11-13T01:00:00Z');
      mockPrisma.electionMetadata.findUnique.mockResolvedValue({
        electionId: 1,
      });
      mockPrisma.voterRegistration.findUnique.mockResolvedValue({
        id: 'reg-1',
        electionId: 1,
        identityCommitment: validCommitment,
        status: RegistrationStatus.PENDING_APPROVAL,
      });
      mockPrisma.voterRegistration.update.mockResolvedValue({
        id: 'reg-1',
        electionId: 1,
        identityCommitment: validCommitment,
        status: RegistrationStatus.REGISTERED,
        leafIndex: 0,
        onChainTxHash: '0xabc123',
        onChainConfirmedAt: confirmedAt,
      });

      const result = await registryService.confirmOnChainRegistrations({
        electionId: 1,
        snapshotVersion: 4,
        confirmations: [
          {
            registrationId: 'reg-1',
            identityCommitment: validCommitment,
            txHash: '0xabc123',
            leafIndex: 0,
          },
        ],
      });

      expect(result.confirmedCount).toBe(1);
      expect(result.confirmations[0]).toEqual({
        registrationId: 'reg-1',
        identityCommitment: validCommitment,
        status: RegistrationStatus.REGISTERED,
        leafIndex: 0,
        onChainTxHash: '0xabc123',
        onChainConfirmedAt: confirmedAt,
      });
      expect(mockPrisma.eligibilitySnapshot.updateMany).toHaveBeenCalledWith({
        where: { electionId: 1, version: 4 },
        data: { processed: true },
      });
    });

    it('menangani replay callback yang identik secara idempoten dan menolak overwrite konflik atau callback di luar fase registrasi (OR-05)', async () => {
      const confirmedAt = new Date('2026-11-13T01:00:00Z');
      mockPrisma.electionMetadata.findUnique.mockResolvedValue({
        electionId: 1,
        status: ElectionStatus.REGISTRATION,
      });
      mockPrisma.voterRegistration.findUnique.mockResolvedValue({
        id: 'reg-1',
        electionId: 1,
        identityCommitment: validCommitment,
        status: RegistrationStatus.REGISTERED,
        leafIndex: 0,
        onChainTxHash: '0xabc123',
        onChainConfirmedAt: confirmedAt,
      });

      // 1. Replay identik -> sukses idempoten tanpa memanggil voterRegistration.update lagi
      const replayResult = await registryService.confirmOnChainRegistrations({
        electionId: 1,
        snapshotVersion: 4,
        confirmations: [
          {
            registrationId: 'reg-1',
            identityCommitment: validCommitment,
            txHash: '0xabc123',
            leafIndex: 0,
          },
        ],
      });
      expect(replayResult.confirmedCount).toBe(1);
      expect(mockPrisma.voterRegistration.update).not.toHaveBeenCalled();

      // 2. Overwrite dengan leafIndex atau txHash berbeda -> harus ditolak (409 Conflict)
      await expect(
        registryService.confirmOnChainRegistrations({
          electionId: 1,
          snapshotVersion: 4,
          confirmations: [
            {
              registrationId: 'reg-1',
              identityCommitment: validCommitment,
              txHash: '0xdef456',
              leafIndex: 1,
            },
          ],
        }),
      ).rejects.toThrow(ConflictException);

      // 3. Pemilihan sudah berada pada fase VOTING -> callback ditolak (403 Forbidden)
      mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
        electionId: 1,
        status: ElectionStatus.VOTING,
      });
      await expect(
        registryService.confirmOnChainRegistrations({
          electionId: 1,
          confirmations: [
            {
              registrationId: 'reg-1',
              identityCommitment: validCommitment,
              txHash: '0xabc123',
              leafIndex: 0,
            },
          ],
        }),
      ).rejects.toThrow(ForbiddenException);

      // 4. Snapshot version yang tidak ditemukan di database -> ditolak (404 NotFoundException)
      mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
        electionId: 1,
        status: ElectionStatus.REGISTRATION,
      });
      mockPrisma.eligibilitySnapshot.findFirst.mockResolvedValueOnce(null);
      await expect(
        registryService.confirmOnChainRegistrations({
          electionId: 1,
          snapshotVersion: 999,
          confirmations: [
            {
              registrationId: 'reg-1',
              identityCommitment: validCommitment,
              txHash: '0xabc123',
              leafIndex: 0,
            },
          ],
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('menyertakan externalId pemilih pada SignedEligibilitySnapshot untuk verifikasi DPT eksternal (OR-01)', async () => {
      mockPrisma.electionMetadata.findUnique.mockResolvedValueOnce({
        electionId: 1,
        semaphoreGroupId: '1',
      });
      mockPrisma.voterRegistration.findMany.mockResolvedValueOnce([
        {
          id: 'reg-ext-1',
          identityCommitment: validCommitment,
          voter: { externalId: '13521001' },
        },
      ]);
      mockPrisma.eligibilitySnapshot.findFirst.mockResolvedValueOnce(null);
      mockPrisma.eligibilitySnapshot.create.mockResolvedValueOnce({
        id: 'snap-ext-1',
      });

      const snapshot =
        await registryService.createSignedEligibilitySnapshot(1);

      expect(snapshot.commitments).toEqual([
        {
          registrationId: 'reg-ext-1',
          identityCommitment: validCommitment,
          externalId: '13521001',
        },
      ]);
      expect(verifySnapshotSignature(snapshot)).toBe(snapshot.signerAddress);
    });
  });
});

