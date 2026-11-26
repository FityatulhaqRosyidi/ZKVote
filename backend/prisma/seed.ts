import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient, ElectionStatus, Prisma } from '@prisma/client';
import { generateElectionKeyPair } from '../src/tally/tally';
import { publicKeyId } from '../../packages/crypto/ballot-format';
import { hashPassword } from '../src/common/utils/password.util';

const prisma = new PrismaClient();

interface DptSeedRecord {
  externalId: string;
  fullName: string;
  department: string;
  password: string;
  isEligible: boolean;
}

const DPT_VOTERS: DptSeedRecord[] = [
  {
    externalId: '13521001',
    fullName: 'Ahmad Fauzan Pratama',
    department: 'Teknik Informatika',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521002',
    fullName: 'Siti Aisyah Putri',
    department: 'Teknik Informatika',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521003',
    fullName: 'Budi Santoso Wijaya',
    department: 'Sistem dan Teknologi Informasi',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521004',
    fullName: 'Dewi Lestari Ningrum',
    department: 'Sistem dan Teknologi Informasi',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521005',
    fullName: 'Rizky Ramadhan',
    department: 'Teknik Elektro',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521006',
    fullName: 'Nadia Maharani',
    department: 'Teknik Informatika',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521007',
    fullName: 'Dimas Arya Saputra',
    department: 'Teknik Telekomunikasi',
    password: 'voter123',
    isEligible: true,
  },
  {
    externalId: '13521008',
    fullName: 'Putri Wulandari',
    department: 'Sistem dan Teknologi Informasi',
    password: 'voter123',
    isEligible: true,
  },
  // Pemilih tidak memenuhi syarat (cuti akademik / non-aktif) untuk pengujian penolakan registrasi
  {
    externalId: '13521099',
    fullName: 'Hendra Kusuma (Cuti Akademik)',
    department: 'Teknik Informatika',
    password: 'voter123',
    isEligible: false,
  },
];

async function ensureElectionKeys(electionId: number): Promise<{
  keyId: string;
  publicKey: JsonWebKey;
}> {
  const secretsDir = join(__dirname, '..', 'secrets');
  const privateKeyPath = join(secretsDir, `election-${electionId}-private.jwk`);
  const publicKeyPath = join(secretsDir, `election-${electionId}-public.jwk`);

  await mkdir(secretsDir, { recursive: true, mode: 0o700 });

  if (existsSync(privateKeyPath) && existsSync(publicKeyPath)) {
    const rawPublic = await readFile(publicKeyPath, 'utf-8');
    const parsed = JSON.parse(rawPublic) as {
      keyId: string;
      publicKey: JsonWebKey;
    };
    return parsed;
  }

  const { publicKey, privateKey } = await generateElectionKeyPair();
  const keyId = publicKeyId(publicKey);

  await writeFile(privateKeyPath, JSON.stringify(privateKey, null, 2), {
    mode: 0o600,
  });
  await writeFile(
    publicKeyPath,
    JSON.stringify({ keyId, publicKey }, null, 2),
    { mode: 0o600 },
  );

  return { keyId, publicKey };
}

async function main() {
  console.log('Seeding ZKVote Daftar Pemilih Tetap (DPT) & Election Metadata...');

  // 1. Seed Voters (DPT)
  for (const voter of DPT_VOTERS) {
    const passwordHash = hashPassword(voter.password);
    await prisma.voter.upsert({
      where: { externalId: voter.externalId },
      update: {
        fullName: voter.fullName,
        department: voter.department,
        isEligible: voter.isEligible,
      },
      create: {
        externalId: voter.externalId,
        fullName: voter.fullName,
        department: voter.department,
        passwordHash,
        isEligible: voter.isEligible,
      },
    });
  }
  console.log(`Seeded ${DPT_VOTERS.length} voters in DPT.`);

  // 2. Seed Default Election (electionId = 1)
  const electionId = 1;
  const { keyId, publicKey } = await ensureElectionKeys(electionId);

  const now = new Date();
  const endTime = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // +7 days

  await prisma.electionMetadata.upsert({
    where: { electionId },
    update: {
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey as unknown as Prisma.InputJsonValue,
    },
    create: {
      electionId,
      title: 'Pemilihan Ketua BEM KM 2026',
      description:
        'Pemilihan Umum Raya Ketua Badan Eksekutif Mahasiswa berbasis Blockchain & Zero-Knowledge Proof (Semaphore v4).',
      status: ElectionStatus.REGISTRATION,
      semaphoreGroupId: '1',
      encryptionKeyId: keyId,
      publicKeyJwk: publicKey as unknown as Prisma.InputJsonValue,
      startTime: now,
      endTime,
    },
  });

  // 3. Seed Candidates for Election 1
  const candidates = [
    {
      candidateId: '1',
      name: 'Paslon 01 — Pratama & Nabila',
      vision: 'Transformasi Digital & Transparansi Kemahasiswaan Berbasis Bukti',
      metadataUri: 'ipfs://bafkreicandidate01metadata',
    },
    {
      candidateId: '2',
      name: 'Paslon 02 — Bagas & Larasati',
      vision: 'Kolaborasi Inklusif, Advokasi Responsif, dan Kampus Berkelanjutan',
      metadataUri: 'ipfs://bafkreicandidate02metadata',
    },
    {
      candidateId: '3',
      name: 'Paslon 03 — Farhan & Kirana',
      vision: 'Inovasi Karya Mahasiswa dan Kemandirian Ekosistem Kampus',
      metadataUri: 'ipfs://bafkreicandidate03metadata',
    },
  ];

  for (const candidate of candidates) {
    await prisma.candidateMetadata.upsert({
      where: {
        electionId_candidateId: {
          electionId,
          candidateId: candidate.candidateId,
        },
      },
      update: {
        name: candidate.name,
        vision: candidate.vision,
        metadataUri: candidate.metadataUri,
      },
      create: {
        electionId,
        candidateId: candidate.candidateId,
        name: candidate.name,
        vision: candidate.vision,
        metadataUri: candidate.metadataUri,
      },
    });
  }

  console.log(
    `Seeded Election #${electionId} (Key ID: ${keyId}) with ${candidates.length} candidates.`,
  );
}

main()
  .catch((error) => {
    console.error('Error seeding database:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

