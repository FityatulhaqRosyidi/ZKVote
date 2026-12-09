import { PrismaClient, ElectionStatus, RegistrationStatus } from '@prisma/client';

/**
 * T07 — Database Integration Test (PostgreSQL + Prisma)
 * Menguji constraint unik, transaksi atomik, rollback, dan registrasi konkuren
 * langsung terhadap instance PostgreSQL apabila DATABASE_URL aktif.
 */
describe('PostgreSQL Database Integration (T07)', () => {
  const prisma = new PrismaClient();
  let dbAvailable = false;
  const testElectionId = 990001;
  const testVoterExternalId = `T07_VOTER_${Date.now()}`;

  beforeAll(async () => {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      dbAvailable = true;
    } catch {
      dbAvailable = false;
    }
  });

  afterAll(async () => {
    if (dbAvailable) {
      await prisma.voterRegistration
        .deleteMany({ where: { electionId: testElectionId } })
        .catch(() => undefined);
      await prisma.electionMetadata
        .deleteMany({ where: { electionId: testElectionId } })
        .catch(() => undefined);
      await prisma.voter
        .deleteMany({ where: { externalId: testVoterExternalId } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  });

  it('menegakkan unique constraint, registrasi konkuren, serta transaksi & rollback atomik', async () => {
    if (!dbAvailable) {
      // Lingkungan lokal tanpa PostgreSQL aktif: lewati secara aman tanpa false failure
      console.warn(
        '[T07] PostgreSQL tidak aktif pada DATABASE_URL; melewati uji integrasi DB langsung.',
      );
      return;
    }

    const voter = await prisma.voter.create({
      data: {
        externalId: testVoterExternalId,
        fullName: 'T07 Integration Voter',
        passwordHash: 'hashed-password',
        isEligible: true,
      },
    });

    await prisma.electionMetadata.create({
      data: {
        electionId: testElectionId,
        title: 'T07 Integration Election',
        status: ElectionStatus.REGISTRATION,
        semaphoreGroupId: String(testElectionId),
        encryptionKeyId: '0x' + '11'.repeat(32),
        publicKeyJwk: { kty: 'RSA' },
        startTime: new Date(),
        endTime: new Date(Date.now() + 3600_000),
      },
    });

    // 1. Uji registrasi konkuren untuk voter yang sama -> hanya 1 yang berhasil, sisanya P2002
    const results = await Promise.allSettled([
      prisma.voterRegistration.create({
        data: {
          voterId: voter.id,
          electionId: testElectionId,
          identityCommitment: '11111111111111111111',
          status: RegistrationStatus.PENDING_APPROVAL,
        },
      }),
      prisma.voterRegistration.create({
        data: {
          voterId: voter.id,
          electionId: testElectionId,
          identityCommitment: '22222222222222222222',
          status: RegistrationStatus.PENDING_APPROVAL,
        },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // 2. Uji transaksi & rollback atomik
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.electionMetadata.update({
          where: { electionId: testElectionId },
          data: { status: ElectionStatus.VOTING },
        });
        throw new Error('Force rollback');
      }),
    ).rejects.toThrow('Force rollback');

    const afterRollback = await prisma.electionMetadata.findUnique({
      where: { electionId: testElectionId },
    });
    expect(afterRollback?.status).toBe(ElectionStatus.REGISTRATION);
  });
});
