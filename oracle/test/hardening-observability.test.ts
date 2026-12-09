import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRegistryMockFetch } from '../../registry-mock/src/server';
import { loadOracleEnv } from '../src/config/env';
import { ExternalEligibilitySourceClient } from '../src/clients/external-source';
import { OracleStateStore } from '../src/state/oracle-state';
import { buildOracleMetricsSnapshot } from '../src/health/health-server';

describe('Oracle Hardening & Observability (OP-01 & OP-03)', () => {
  it('menolak secret default dan alamat placeholder pada NODE_ENV=production (OP-01)', () => {
    assert.throws(
      () =>
        loadOracleEnv({
          NODE_ENV: 'production',
        }),
      /OP-01 Security/,
    );

    const validProdConfig = loadOracleEnv({
      NODE_ENV: 'production',
      CHAIN_ID: '20261112',
      ORACLE_PRIVATE_KEY: '0x' + 'ab'.repeat(32),
      ORACLE_API_KEY: 'prod-oracle-api-key-very-strong-1234',
      REGISTRY_SIGNER_ADDRESS: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      ELECTION_MANAGER_ADDRESS: '0x1111111111111111111111111111111111111111',
      SEMAPHORE_CONTRACT_ADDRESS: '0x2222222222222222222222222222222222222222',
    });

    assert.equal(validProdConfig.NODE_ENV, 'production');
    assert.equal(validProdConfig.CHAIN_ID, 20261112);
  });

  it('membatasi akses registry-mock menggunakan x-api-key (OP-01)', async () => {
    const protectedFetch = createRegistryMockFetch({
      apiKey: 'secret-dpt-api-key-2026',
    });

    const unauthorizedClient = new ExternalEligibilitySourceClient(
      'http://127.0.0.1:3002',
      protectedFetch,
    );
    await assert.rejects(
      () =>
        unauthorizedClient.verifyVoterEligibility({
          externalId: '13521001',
          electionId: 1,
        }),
      /HTTP 401/,
    );

    const authorizedClient = new ExternalEligibilitySourceClient(
      'http://127.0.0.1:3002',
      protectedFetch,
      { apiKey: 'secret-dpt-api-key-2026' },
    );
    const res = await authorizedClient.verifyVoterEligibility({
      externalId: '13521001',
      electionId: 1,
    });
    assert.equal(res.eligible, true);
    assert.equal(res.externalId, '13521001');
  });

  it('menghasilkan snapshot metrik observability Oracle tanpa membocorkan identitas pemilih (OP-03)', () => {
    const stateStore = new OracleStateStore();
    stateStore.markSnapshotProcessed(1, 3, ['101', '202']);

    const metrics = buildOracleMetricsSnapshot({
      worker: { getActiveElectionIds: () => [1] },
      stateStore,
      chainId: 20261112,
      oracleAddress: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
    });

    assert.equal(metrics.status, 'ok');
    assert.equal(metrics.activeElectionsCount, 1);
    assert.deepEqual(metrics.elections[0], {
      electionId: 1,
      lastProcessedSnapshotVersion: 3,
      registeredCommitmentsCount: 2,
      hasPendingCallbackConfirmation: false,
      pendingConfirmationCount: 0,
    });
  });
});
