import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { Wallet } from 'ethers';
import { loadOracleEnv } from '../src/config/env';
import { OracleStateStore } from '../src/state/oracle-state';
import {
  SNARK_FIELD,
  SnapshotVerificationError,
  SnapshotVerifier,
  signEligibilitySnapshot,
} from '../src/verifier/snapshot-verifier';
import { ExternalEligibilitySourceClient } from '../src/clients/external-source';
import {
  createRegistryMockFetch,
  createRegistryMockServer,
} from '../../registry-mock/src/server';

const REGISTRY_SIGNER_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const REGISTRY_SIGNER_ADDRESS = new Wallet(REGISTRY_SIGNER_PRIVATE_KEY).address;

const ATTACKER_PRIVATE_KEY =
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';

const FIXED_NOW = 1_760_000_000;

describe('Konfigurasi Environment Oracle & Integrasi Registry Mock', () => {
  it('memvalidasi konfigurasi default environment dengan benar', () => {
    const config = loadOracleEnv({});
    assert.equal(config.CHAIN_ID, 20261112);
    assert.equal(config.BESU_RPC_URL, 'http://127.0.0.1:8545');
    assert.equal(config.REGISTRY_SIGNER_ADDRESS, REGISTRY_SIGNER_ADDRESS);
    assert.equal(config.SNAPSHOT_MAX_TTL_SECONDS, 300);
    assert.equal(config.BATCH_SIZE, 20);
  });

  it('menolak konfigurasi environment yang memiliki alamat kontrak atau private key tidak valid', () => {
    assert.throws(
      () =>
        loadOracleEnv({
          ORACLE_PRIVATE_KEY: '0x1234',
        }),
      /ORACLE_PRIVATE_KEY/,
    );

    assert.throws(
      () =>
        loadOracleEnv({
          ELECTION_MANAGER_ADDRESS: 'bukan-alamat-eth',
        }),
      /ELECTION_MANAGER_ADDRESS/,
    );
  });

  it('menjalankan server registry-mock dan memverifikasi kelayakan pemilih eksternal', async () => {
    const server = createRegistryMockServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const address = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const client = new ExternalEligibilitySourceClient(
        baseUrl,
        createRegistryMockFetch(),
      );

      const health = await client.checkHealth();
      assert.equal(health.status, 'ok');
      assert.equal(health.service, 'zkvote-registry-mock');
      assert.equal(health.totalVoters, 9);
      assert.equal(health.eligibleVoters, 8);

      const eligibleVoter = await client.verifyVoterEligibility({
        externalId: '13521001',
        electionId: 1,
        identityCommitment: '12345678901234567890',
      });
      assert.equal(eligibleVoter.eligible, true);
      assert.ok(
        eligibleVoter.externalEligibilityProof?.startsWith('0x'),
        'Harus mengembalikan externalEligibilityProof hex',
      );

      const ineligibleVoter = await client.verifyVoterEligibility({
        externalId: '13521099', // Cuti akademik
        electionId: 1,
      });
      assert.equal(ineligibleVoter.eligible, false);
      assert.equal(ineligibleVoter.reason, 'VOTER_INELIGIBLE_OR_INACTIVE');

      const unknownVoter = await client.verifyVoterEligibility({
        externalId: '99999999',
        electionId: 1,
      });
      assert.equal(unknownVoter.eligible, false);
      assert.equal(unknownVoter.reason, 'NOT_FOUND_IN_DPT');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});

describe('SnapshotVerifier — Validasi Kriptografis, Expiry, Anti-Replay & SNARK Bound', () => {
  it('menerima SignedEligibilitySnapshot yang valid dan memulihkan alamat penanda tangan yang tepat', async () => {
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      maxTtlSeconds: 300,
    });

    const snapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 1,
        issuedAt: FIXED_NOW - 10,
        expiresAt: FIXED_NOW + 290,
        commitments: [
          {
            registrationId: 'reg-001',
            identityCommitment: '10928374109283741092837410928374',
          },
          {
            registrationId: 'reg-002',
            identityCommitment: '0x123456789abcdef',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    const result = verifier.verify(snapshot, {
      nowTimestampSeconds: FIXED_NOW,
      lastProcessedVersion: 0,
      electionState: {
        electionId: 1,
        groupId: '1',
        phase: 'REGISTRATION',
        frozenMerkleRoot: null,
      },
    });

    assert.equal(result.valid, true);
    assert.equal(result.recoveredSigner, REGISTRY_SIGNER_ADDRESS);
    assert.equal(result.version, 1);
    assert.equal(result.normalizedCommitments.length, 2);
    assert.equal(
      result.normalizedCommitments[1].identityCommitment,
      BigInt('0x123456789abcdef').toString(),
    );
  });

  it('menolak snapshot yang dimodifikasi setelah ditandatangani (tampered commitment / metadata)', async () => {
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
    });

    const snapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 1,
        issuedAt: FIXED_NOW - 5,
        expiresAt: FIXED_NOW + 295,
        commitments: [
          {
            registrationId: 'reg-001',
            identityCommitment: '9999999999999999999',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    // Skenario A: penyerang mengubah nilai identityCommitment tanpa memperbarui hash
    const tamperedCommitmentSnapshot = {
      ...snapshot,
      commitments: [
        {
          registrationId: 'reg-001',
          identityCommitment: '8888888888888888888',
        },
      ],
    };

    assert.throws(
      () =>
        verifier.verify(tamperedCommitmentSnapshot, {
          nowTimestampSeconds: FIXED_NOW,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'HASH_MISMATCH',
    );

    // Skenario B: penyerang menghapus field hash opsional agar dihitung ulang, namun signature tetap lama
    const tamperedWithoutOptionalHashes = {
      ...tamperedCommitmentSnapshot,
      commitmentsHash: undefined,
      payloadHash: undefined,
      signerAddress: undefined,
    };

    assert.throws(
      () =>
        verifier.verify(tamperedWithoutOptionalHashes, {
          nowTimestampSeconds: FIXED_NOW,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'UNAUTHORIZED_SIGNER',
    );
  });

  it('menolak snapshot yang ditandatangani oleh private key tidak sah', async () => {
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
    });

    const forgedSnapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 1,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 120,
        commitments: [
          {
            registrationId: 'reg-forged-1',
            identityCommitment: '424242424242424242',
          },
        ],
      },
      ATTACKER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(forgedSnapshot, {
          nowTimestampSeconds: FIXED_NOW,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'UNAUTHORIZED_SIGNER',
    );
  });

  it('menolak snapshot yang sudah kedaluwarsa (expired) atau memiliki TTL melebihi batas', async () => {
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      maxTtlSeconds: 300,
    });

    const expiredSnapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 2,
        issuedAt: FIXED_NOW - 400,
        expiresAt: FIXED_NOW - 100,
        commitments: [
          {
            registrationId: 'reg-exp-1',
            identityCommitment: '111111111111111111',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(expiredSnapshot, {
          nowTimestampSeconds: FIXED_NOW,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'SNAPSHOT_EXPIRED',
    );

    const excessiveTtlSnapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 2,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 3600, // 1 jam > maxTtlSeconds (300s)
        commitments: [
          {
            registrationId: 'reg-ttl-1',
            identityCommitment: '222222222222222222',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(excessiveTtlSnapshot, {
          nowTimestampSeconds: FIXED_NOW,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'INVALID_TIMESTAMP',
    );
  });

  it('menolak replay snapshot dengan versi yang sama atau lebih lama (anti-replay)', async () => {
    const stateStore = new OracleStateStore();
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
      stateStore,
    });

    const snapshotV3 = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 3,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 180,
        commitments: [
          {
            registrationId: 'reg-v3-1',
            identityCommitment: '333333333333333333',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    // Eksekusi pertama untuk version 3 berhasil
    const verified = verifier.verify(snapshotV3, {
      nowTimestampSeconds: FIXED_NOW,
    });
    assert.equal(verified.valid, true);

    // Simpan bahwa version 3 sudah diproses
    stateStore.markSnapshotProcessed(1, 3, ['333333333333333333']);

    // Percobaan replay snapshot version 3 harus ditolak
    assert.throws(
      () =>
        verifier.verify(snapshotV3, {
          nowTimestampSeconds: FIXED_NOW + 5,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'REPLAY_VERSION',
    );

    // Percobaan mengirim snapshot versi lebih lama (version 2) juga harus ditolak
    const snapshotV2 = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 2,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 180,
        commitments: [
          {
            registrationId: 'reg-v2-1',
            identityCommitment: '444444444444444444',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(snapshotV2, {
          nowTimestampSeconds: FIXED_NOW + 5,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'REPLAY_VERSION',
    );
  });

  it('menolak identityCommitment di luar batas SNARK_FIELD, duplikat dalam batch, atau sudah terdaftar on-chain', async () => {
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
    });

    // 1. Nilai >= SNARK_FIELD harus gagal
    assert.throws(
      () => {
        verifier.verify(
          {
            electionId: 1,
            groupId: '1',
            version: 1,
            issuedAt: FIXED_NOW,
            expiresAt: FIXED_NOW + 120,
            commitments: [
              {
                registrationId: 'reg-overflow',
                identityCommitment: SNARK_FIELD.toString(),
              },
            ],
            signature: '0x' + '11'.repeat(65),
          },
          { nowTimestampSeconds: FIXED_NOW },
        );
      },
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'INVALID_COMMITMENT',
    );

    // 2. Duplikat identityCommitment di dalam batch yang sama
    const duplicateBatchSnapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 1,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 120,
        commitments: [
          {
            registrationId: 'reg-dup-1',
            identityCommitment: '777777777777777777',
          },
          {
            registrationId: 'reg-dup-2',
            identityCommitment: '777777777777777777',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(duplicateBatchSnapshot, {
          nowTimestampSeconds: FIXED_NOW,
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'DUPLICATE_COMMITMENT_IN_BATCH',
    );

    // 3. Komitmen sudah terdaftar di Semaphore Group on-chain
    const validSingleSnapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 1,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 120,
        commitments: [
          {
            registrationId: 'reg-existing-1',
            identityCommitment: '555555555555555555',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(validSingleSnapshot, {
          nowTimestampSeconds: FIXED_NOW,
          existingOnChainCommitments: ['555555555555555555'],
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'COMMITMENT_ALREADY_REGISTERED_ONCHAIN',
    );
  });

  it('menolak snapshot apabila pemilihan sudah berpindah ke fase VOTING atau Merkle root telah dibekukan', async () => {
    const verifier = new SnapshotVerifier({
      expectedSignerAddress: REGISTRY_SIGNER_ADDRESS,
    });

    const snapshot = await signEligibilitySnapshot(
      {
        electionId: 1,
        groupId: '1',
        version: 1,
        issuedAt: FIXED_NOW,
        expiresAt: FIXED_NOW + 120,
        commitments: [
          {
            registrationId: 'reg-phase-1',
            identityCommitment: '666666666666666666',
          },
        ],
      },
      REGISTRY_SIGNER_PRIVATE_KEY,
    );

    assert.throws(
      () =>
        verifier.verify(snapshot, {
          nowTimestampSeconds: FIXED_NOW,
          electionState: {
            electionId: 1,
            groupId: '1',
            phase: 'VOTING',
          },
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'ELECTION_NOT_IN_REGISTRATION',
    );

    assert.throws(
      () =>
        verifier.verify(snapshot, {
          nowTimestampSeconds: FIXED_NOW,
          electionState: {
            electionId: 1,
            groupId: '1',
            phase: 'REGISTRATION',
            frozenMerkleRoot:
              '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
          },
        }),
      (err: unknown) =>
        err instanceof SnapshotVerificationError &&
        err.code === 'MERKLE_ROOT_FROZEN',
    );
  });
});
