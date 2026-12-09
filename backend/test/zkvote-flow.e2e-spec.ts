import {
  ConflictException,
  ForbiddenException,
  INestApplication,
  UnprocessableEntityException,
  ValidationPipe,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  ElectionStatus,
  RegistrationStatus,
  RelayerTxStatus,
} from '@prisma/client';
import * as semaphoreCore from '@semaphore-protocol/core';
import { Group, Identity } from '@semaphore-protocol/core';
import { hexlify } from 'ethers';
import { Hex } from 'viem';
import {
  BallotEnvelope,
  ballotAAD,
  ballotMessage,
  electionScope,
} from '@zkvote/crypto/ballot-format';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { BlockchainService } from '../src/blockchain/blockchain.service';
import { hashPassword } from '../src/common/utils/password.util';
import { AuthController } from '../src/auth/auth.controller';
import { RegistryController } from '../src/registry/registry.controller';
import { verifySnapshotSignature } from '../src/registry/registry.service';
import { ElectionController } from '../src/election/election.controller';
import { RelayerController } from '../src/relayer/relayer.controller';
import { TallyController } from '../src/tally/tally.controller';
import { AuditController } from '../src/audit/audit.controller';
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy';
import { JwtService } from '@nestjs/jwt';

jest.mock('@semaphore-protocol/core', () => {
  const actual = jest.requireActual('@semaphore-protocol/core');
  return {
    ...actual,
    verifyProof: jest.fn(),
  };
});

async function encryptClientBallot(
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

function createInMemoryPrismaAndBlockchain() {
  const voters = new Map<string, any>();
  const elections = new Map<number, any>();
  const candidates = new Map<string, any>();
  const registrations = new Map<string, any>();
  const snapshots = new Map<string, any>();
  const relayerLogs = new Map<string, any>();
  const auditBundles = new Map<number, any>();

  const seedVoters = [
    {
      id: 'voter-1',
      externalId: '13521001',
      fullName: 'Ahmad Fauzan Pratama',
      department: 'Teknik Informatika',
      passwordHash: hashPassword('voter123'),
      isEligible: true,
    },
    {
      id: 'voter-2',
      externalId: '13521002',
      fullName: 'Siti Aisyah Putri',
      department: 'Teknik Informatika',
      passwordHash: hashPassword('voter123'),
      isEligible: true,
    },
    {
      id: 'voter-ineligible',
      externalId: '13521099',
      fullName: 'Hendra Kusuma (Cuti)',
      department: 'Teknik Informatika',
      passwordHash: hashPassword('voter123'),
      isEligible: false,
    },
  ];
  for (const v of seedVoters) {
    voters.set(v.id, v);
  }

  const onChainNullifiers = new Set<string>();
  const onChainVoteCastLogs: any[] = [];
  const onChainPublishedResults: any[] = [];
  let currentNonce = 0;
  let currentBlock = 100n;

  const mockPublicClient = {
    readContract: jest.fn(async ({ functionName, args }) => {
      if (functionName === 'nullifierUsed') {
        const [, nullifier] = args as [bigint, bigint];
        return onChainNullifiers.has(nullifier.toString());
      }
      throw new Error('Contract view function not mocked');
    }),
    getTransactionCount: jest.fn(async () => currentNonce),
    waitForTransactionReceipt: jest.fn(async ({ hash }) => ({
      transactionHash: hash,
      status: 'success',
      blockNumber: ++currentBlock,
    })),
    getLogs: jest.fn(async () => onChainVoteCastLogs),
  };

  const mockWalletClient = {
    writeContract: jest.fn(async ({ functionName, args, nonce }) => {
      currentNonce = typeof nonce === 'number' ? nonce + 1 : currentNonce + 1;
      const txHash = `0x${currentNonce.toString(16).padStart(64, '0')}` as Hex;

      if (functionName === 'castVote') {
        const [electionId, ballot, proof] = args as [
          bigint,
          {
            version: number;
            keyId: Hex;
            iv: Hex;
            wrappedKey: Hex;
            ciphertext: Hex;
          },
          {
            merkleTreeDepth: bigint;
            merkleTreeRoot: bigint;
            nullifier: bigint;
            message: bigint;
            scope: bigint;
            points: readonly bigint[];
          },
        ];
        onChainNullifiers.add(proof.nullifier.toString());
        onChainVoteCastLogs.push({
          args: {
            electionId,
            nullifier: proof.nullifier,
            ballotHash: '0x' + '00'.repeat(32),
            message: proof.message,
            version: ballot.version,
            keyId: ballot.keyId,
            iv: ballot.iv,
            wrappedKey: ballot.wrappedKey,
            ciphertext: ballot.ciphertext,
          },
          transactionHash: txHash,
          blockNumber: currentBlock + 1n,
        });
      } else if (functionName === 'publishResults') {
        const [electionId, , candidateCounts, , auditBundleHash] = args as [
          bigint,
          bigint[],
          bigint[],
          bigint,
          Hex,
        ];
        onChainPublishedResults.push({
          electionId: Number(electionId),
          candidateCounts,
          auditBundleHash,
          txHash,
        });
      }

      return txHash;
    }),
  };

  const mockBlockchainService = {
    getChainId: () => 1337,
    getChain: () => ({ id: 1337, name: 'ZKVote Besu Local' }),
    getContractAddresses: () => ({
      electionManager: '0x0000000000000000000000000000000000000001',
      votingContract: '0x0000000000000000000000000000000000000002',
      resultsRegistry: '0x0000000000000000000000000000000000000003',
      semaphoreContract: '0x0000000000000000000000000000000000000004',
    }),
    getPublicClient: () => mockPublicClient,
    getWalletClient: () => mockWalletClient,
    getRelayerAccount: () => ({
      address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    }),
    readOnChainElection: async () => null,
  };

  const mockPrisma = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    voter: {
      findUnique: jest.fn(async ({ where }) => {
        if (where.id) return voters.get(where.id) ?? null;
        if (where.externalId) {
          for (const v of voters.values()) {
            if (v.externalId === where.externalId) return v;
          }
        }
        return null;
      }),
    },
    electionMetadata: {
      findMany: jest.fn(async () => {
        return Array.from(elections.values()).map((e) => ({
          ...e,
          candidates: Array.from(candidates.values()).filter(
            (c) => c.electionId === e.electionId,
          ),
          _count: {
            registrations: Array.from(registrations.values()).filter(
              (r) =>
                r.electionId === e.electionId &&
                r.status === RegistrationStatus.REGISTERED,
            ).length,
          },
        }));
      }),
      findUnique: jest.fn(async ({ where, include }) => {
        const e = elections.get(where.electionId);
        if (!e) return null;
        return {
          ...e,
          ...(include?.candidates
            ? {
                candidates: Array.from(candidates.values())
                  .filter((c) => c.electionId === e.electionId)
                  .sort((a, b) => a.candidateId.localeCompare(b.candidateId)),
              }
            : {}),
          ...(include?.auditBundle
            ? {
                auditBundle: auditBundles.get(e.electionId) ?? null,
              }
            : {}),
        };
      }),
      upsert: jest.fn(async ({ where, update, create }) => {
        const existing = elections.get(where.electionId);
        const next = existing
          ? { ...existing, ...update, updatedAt: new Date() }
          : {
              ...create,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
        elections.set(where.electionId, next);
        return next;
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = elections.get(where.electionId);
        const next = { ...existing, ...data, updatedAt: new Date() };
        elections.set(where.electionId, next);
        return next;
      }),
    },
    candidateMetadata: {
      upsert: jest.fn(async ({ where, update, create }) => {
        const key = `${where.electionId_candidateId.electionId}:${where.electionId_candidateId.candidateId}`;
        const existing = candidates.get(key);
        const next = existing
          ? { ...existing, ...update }
          : { id: `cand-${key}`, ...create };
        candidates.set(key, next);
        return next;
      }),
    },
    voterRegistration: {
      findUnique: jest.fn(async ({ where }) => {
        if (where.id) return registrations.get(where.id) ?? null;
        if (where.voterId_electionId) {
          for (const r of registrations.values()) {
            if (
              r.voterId === where.voterId_electionId.voterId &&
              r.electionId === where.voterId_electionId.electionId
            ) {
              return r;
            }
          }
        }
        if (where.electionId_identityCommitment) {
          for (const r of registrations.values()) {
            if (
              r.electionId ===
                where.electionId_identityCommitment.electionId &&
              r.identityCommitment ===
                where.electionId_identityCommitment.identityCommitment
            ) {
              return r;
            }
          }
        }
        return null;
      }),
      findMany: jest.fn(async ({ where }) => {
        return Array.from(registrations.values())
          .filter((r) => {
            if (
              where?.electionId !== undefined &&
              r.electionId !== where.electionId
            ) {
              return false;
            }
            if (where?.status !== undefined && r.status !== where.status) {
              return false;
            }
            return true;
          })
          .sort((a, b) => (a.leafIndex ?? 999) - (b.leafIndex ?? 999));
      }),
      create: jest.fn(async ({ data }) => {
        const id = `reg-${registrations.size + 1}`;
        const record = {
          id,
          leafIndex: null,
          onChainTxHash: null,
          registeredAt: new Date(),
          onChainConfirmedAt: null,
          rejectionReason: null,
          ...data,
        };
        registrations.set(id, record);
        return record;
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = registrations.get(where.id);
        const next = { ...existing, ...data };
        registrations.set(where.id, next);
        return next;
      }),
    },
    eligibilitySnapshot: {
      findFirst: jest.fn(async ({ where }) => {
        const list = Array.from(snapshots.values())
          .filter((s) => s.electionId === where.electionId)
          .sort((a, b) => b.version - a.version);
        return list[0] ?? null;
      }),
      create: jest.fn(async ({ data }) => {
        const id = `snap-${snapshots.size + 1}`;
        const record = { id, createdAt: new Date(), ...data };
        snapshots.set(id, record);
        return record;
      }),
      updateMany: jest.fn(async ({ where, data }) => {
        let count = 0;
        for (const [k, s] of snapshots.entries()) {
          if (
            s.electionId === where.electionId &&
            s.version === where.version
          ) {
            snapshots.set(k, { ...s, ...data });
            count += 1;
          }
        }
        return { count };
      }),
    },
    relayerTransactionLog: {
      findUnique: jest.fn(async ({ where }) => {
        if (where.id) return relayerLogs.get(where.id) ?? null;
        if (where.nullifier) {
          for (const l of relayerLogs.values()) {
            if (l.nullifier === where.nullifier) return l;
          }
        }
        return null;
      }),
      findFirst: jest.fn(async ({ where }) => {
        for (const l of relayerLogs.values()) {
          if (l.electionId !== where.electionId) continue;
          if (
            where.OR?.some(
              (cond: any) =>
                (cond.nullifier && l.nullifier === cond.nullifier) ||
                (cond.txHash && l.txHash === cond.txHash),
            )
          ) {
            return l;
          }
        }
        return null;
      }),
      findMany: jest.fn(async ({ where }) => {
        return Array.from(relayerLogs.values()).filter((l) => {
          if (
            where?.electionId !== undefined &&
            l.electionId !== where.electionId
          ) {
            return false;
          }
          if (where?.status !== undefined && l.status !== where.status) {
            return false;
          }
          return true;
        });
      }),
      create: jest.fn(async ({ data }) => {
        const id = `rlog-${relayerLogs.size + 1}`;
        const record = {
          id,
          txHash: null,
          errorMessage: null,
          createdAt: new Date(),
          confirmedAt: null,
          ...data,
        };
        relayerLogs.set(id, record);
        return record;
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = relayerLogs.get(where.id);
        const next = { ...existing, ...data };
        relayerLogs.set(where.id, next);
        return next;
      }),
    },
    auditBundle: {
      upsert: jest.fn(async ({ where, update, create }) => {
        const existing = auditBundles.get(where.electionId);
        const next = existing
          ? { ...existing, ...update }
          : {
              id: `audit-${where.electionId}`,
              createdAt: new Date(),
              ...create,
            };
        auditBundles.set(where.electionId, next);
        return next;
      }),
    },
  };

  return {
    mockPrisma,
    mockBlockchainService,
    onChainPublishedResults,
  };
}

describe('ZKVote Full E2E Lifecycle (Registry + Oracle + Relayer + Tally + Audit)', () => {
  let app: INestApplication;
  let authController: AuthController;
  let registryController: RegistryController;
  let electionController: ElectionController;
  let relayerController: RelayerController;
  let tallyController: TallyController;
  let auditController: AuditController;
  let jwtService: JwtService;
  let jwtStrategy: JwtStrategy;
  let harness: ReturnType<typeof createInMemoryPrismaAndBlockchain>;

  const mockedVerifyProof = semaphoreCore.verifyProof as jest.MockedFunction<
    typeof semaphoreCore.verifyProof
  >;

  beforeAll(async () => {
    harness = createInMemoryPrismaAndBlockchain();
    mockedVerifyProof.mockResolvedValue(true);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(harness.mockPrisma)
      .overrideProvider(BlockchainService)
      .useValue(harness.mockBlockchainService)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    authController = app.get(AuthController);
    registryController = app.get(RegistryController);
    electionController = app.get(ElectionController);
    relayerController = app.get(RelayerController);
    tallyController = app.get(TallyController);
    auditController = app.get(AuditController);
    jwtService = app.get(JwtService);
    jwtStrategy = app.get(JwtStrategy);
  });

  afterAll(async () => {
    await app.close();
  });

  it('menjalankan siklus pemilihan penuh: Sync Election -> Login & Registrasi DPT -> Signed Snapshot & Konfirmasi Oracle -> Voting ZKP via Relayer -> Tally Dekripsi -> Verifikasi Audit', async () => {
    // =========================================================================
    // 1. Inisialisasi Pemilihan #1 & kunci enkripsi RSA-OAEP
    // =========================================================================
    const syncRegRes = await electionController.syncElection(1, {
      title: 'Pemilihan Ketua BEM KM 2026',
      status: ElectionStatus.REGISTRATION,
      semaphoreGroupId: '1',
      candidates: [
        { candidateId: '1', name: 'Paslon 01 — Pratama & Nabila' },
        { candidateId: '2', name: 'Paslon 02 — Bagas & Larasati' },
      ],
    });

    expect(syncRegRes.election.status).toBe(ElectionStatus.REGISTRATION);
    expect(syncRegRes.config.candidates).toHaveLength(2);

    // =========================================================================
    // 2. Login Pemilih, Registrasi Komitmen, & Sinkronisasi Eligibility Oracle
    // =========================================================================
    const loginVoter1 = await authController.login({
      externalId: '13521001',
      password: 'voter123',
    });
    const voter1Auth = await jwtStrategy.validate(
      jwtService.verify(loginVoter1.accessToken),
    );

    const loginVoter2 = await authController.login({
      externalId: '13521002',
      password: 'voter123',
    });
    const voter2Auth = await jwtStrategy.validate(
      jwtService.verify(loginVoter2.accessToken),
    );

    const loginIneligible = await authController.login({
      externalId: '13521099',
      password: 'voter123',
    });
    const ineligibleAuth = await jwtStrategy.validate(
      jwtService.verify(loginIneligible.accessToken),
    );

    const identity1 = new Identity();
    const identity2 = new Identity();
    const identityIneligible = new Identity();

    // Pemilih tidak berhak ditolak (403 Forbidden)
    await expect(
      registryController.registerCommitment(ineligibleAuth, {
        electionId: 1,
        identityCommitment: identityIneligible.commitment.toString(),
      }),
    ).rejects.toThrow(ForbiddenException);

    // Pemilih 1 & Pemilih 2 mendaftarkan identityCommitment
    const reg1 = await registryController.registerCommitment(voter1Auth, {
      electionId: 1,
      identityCommitment: identity1.commitment.toString(),
    });
    expect(reg1.registration.status).toBe(RegistrationStatus.PENDING_APPROVAL);

    await registryController.registerCommitment(voter2Auth, {
      electionId: 1,
      identityCommitment: identity2.commitment.toString(),
    });

    // Percobaan registrasi ganda oleh Pemilih 1 ditolak (409 Conflict)
    await expect(
      registryController.registerCommitment(voter1Auth, {
        electionId: 1,
        identityCommitment: new Identity().commitment.toString(),
      }),
    ).rejects.toThrow(ConflictException);

    // Eligibility Oracle mengambil Signed Eligibility Snapshot
    const snapshot = await registryController.getOracleSnapshot(1);
    expect(snapshot.version).toBe(1);
    expect(snapshot.commitments).toHaveLength(2);
    expect(verifySnapshotSignature(snapshot)).toBe(snapshot.signerAddress);

    // Eligibility Oracle mengonfirmasi pendaftaran komitmen ke Semaphore Group on-chain
    await registryController.confirmOracleRegistrations({
      electionId: 1,
      snapshotVersion: snapshot.version,
      confirmations: snapshot.commitments.map((item, index) => ({
        registrationId: item.registrationId,
        identityCommitment: item.identityCommitment,
        txHash: `0xoracleaddmember${index + 1}`,
        leafIndex: index,
      })),
    });

    const statusVoter1 = await registryController.getRegistrationStatus(
      voter1Auth,
      1,
    );
    expect(statusVoter1.status).toBe(RegistrationStatus.REGISTERED);
    expect(statusVoter1.leafIndex).toBe(0);

    // =========================================================================
    // 3. Pembekuan Merkle Root (Status VOTING) & Pengambilan Konfigurasi oleh Client
    // =========================================================================
    await electionController.syncElection(1, {
      status: ElectionStatus.VOTING,
    });

    const electionConfig = await electionController.getElectionConfig(1);
    expect(electionConfig.status).toBe(ElectionStatus.VOTING);
    expect(electionConfig.groupMembers).toEqual([
      identity1.commitment.toString(),
      identity2.commitment.toString(),
    ]);

    const clientGroup = new Group(
      electionConfig.groupMembers.map((c) => BigInt(c)),
    );
    expect(clientGroup.root.toString()).toBe(electionConfig.frozenMerkleRoot);

    const scopeBigInt = electionScope({
      electionId: String(electionConfig.electionId),
      chainId: electionConfig.chainId,
      votingContract: electionConfig.votingContract,
    });
    expect(scopeBigInt.toString()).toBe(electionConfig.scope);

    // =========================================================================
    // 4. Pembuatan Bukti ZKP Semaphore & Pengiriman Suara Anonim via Relayer
    // =========================================================================
    const ballot1 = await encryptClientBallot(
      '1',
      '1',
      electionConfig.publicKey as unknown as JsonWebKey,
      electionConfig.keyId,
    );
    const nullifierVoter1 = '100000000000000000001';
    const proof1 = {
      merkleTreeDepth: 20,
      merkleTreeRoot: electionConfig.frozenMerkleRoot!,
      nullifier: nullifierVoter1,
      message: ballotMessage(ballot1).toString(),
      scope: scopeBigInt.toString(),
      points: ['1', '2', '3', '4', '5', '6', '7', '8'] as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ],
    };

    const voteRes1 = await relayerController.submitVote({
      ballot: ballot1,
      proof: proof1,
    });
    expect(voteRes1.status).toBe(RelayerTxStatus.CONFIRMED);
    expect(voteRes1.nullifier).toBe(nullifierVoter1);

    // Percobaan double voting oleh Pemilih 1 dengan nullifier sama -> 409 Conflict
    const ballot1Duplicate = await encryptClientBallot(
      '1',
      '2',
      electionConfig.publicKey as unknown as JsonWebKey,
      electionConfig.keyId,
    );
    await expect(
      relayerController.submitVote({
        ballot: ballot1Duplicate,
        proof: {
          ...proof1,
          message: ballotMessage(ballot1Duplicate).toString(),
        },
      }),
    ).rejects.toThrow(ConflictException);

    // Percobaan pengiriman proof palsu -> 422 Unprocessable Entity
    mockedVerifyProof.mockResolvedValueOnce(false);
    const ballotFake = await encryptClientBallot(
      '1',
      '2',
      electionConfig.publicKey as unknown as JsonWebKey,
      electionConfig.keyId,
    );
    await expect(
      relayerController.submitVote({
        ballot: ballotFake,
        proof: {
          ...proof1,
          nullifier: '999999999999999999999',
          message: ballotMessage(ballotFake).toString(),
        },
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Pemilih 2 mengirim suara sah untuk Kandidat "2"
    const ballot2 = await encryptClientBallot(
      '1',
      '2',
      electionConfig.publicKey as unknown as JsonWebKey,
      electionConfig.keyId,
    );
    const nullifierVoter2 = '200000000000000000002';
    const proof2 = {
      merkleTreeDepth: 20,
      merkleTreeRoot: electionConfig.frozenMerkleRoot!,
      nullifier: nullifierVoter2,
      message: ballotMessage(ballot2).toString(),
      scope: scopeBigInt.toString(),
      points: ['1', '2', '3', '4', '5', '6', '7', '8'] as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ],
    };

    const voteRes2 = await relayerController.submitVote({
      ballot: ballot2,
      proof: proof2,
    });
    expect(voteRes2.status).toBe(RelayerTxStatus.CONFIRMED);

    // =========================================================================
    // 5. Penutupan Pemilihan (Status CLOSED), Tally Dekripsi Suara, & Publikasi Hasil
    // =========================================================================
    await electionController.syncElection(1, {
      status: ElectionStatus.CLOSED,
    });

    const tallyRes = await tallyController.executeTally(1, {});
    expect(tallyRes.status).toBe(ElectionStatus.FINALIZED);
    expect(tallyRes.totalBallots).toBe(2);
    expect(tallyRes.validBallots).toBe(2);
    expect(tallyRes.results).toEqual({
      '1': 1,
      '2': 1,
    });
    expect(harness.onChainPublishedResults).toHaveLength(1);
    expect(harness.onChainPublishedResults[0].auditBundleHash).toBe(
      tallyRes.auditBundleHash,
    );

    // =========================================================================
    // 6. Audit Independen & Verifikasi Resi Suara Pemilih
    // =========================================================================
    const auditRes = await auditController.getAuditPackage(1);
    expect(auditRes.auditBundle?.integrityVerified).toBe(true);
    expect(auditRes.auditBundle?.recomputedAuditBundleHash).toBe(
      tallyRes.auditBundleHash,
    );
    expect(auditRes.auditBundle?.results).toEqual({
      '1': 1,
      '2': 1,
    });

    const receiptVerifyRes = await auditController.verifyBallotReceipt(
      1,
      nullifierVoter1,
    );
    expect(receiptVerifyRes.verified).toBe(true);
    expect(receiptVerifyRes.includedInTally).toBe(true);
    expect(receiptVerifyRes.tallyValid).toBe(true);
  });
});
