import { env, loadOracleEnv } from './config/env';
import { OracleStateStore } from './state/oracle-state';
import {
  SnapshotVerifier,
  SnapshotVerificationError,
  computeCommitmentsHash,
  computeSnapshotPayloadHash,
  signEligibilitySnapshot,
  validateIdentityCommitmentBound,
} from './verifier/snapshot-verifier';
import { ExternalEligibilitySourceClient } from './clients/external-source';
import {
  ELECTION_MANAGER_ABI,
  ELECTION_MANAGER_STRUCT_ABI,
  OracleBlockchainClient,
  SEMAPHORE_GROUP_ABI,
  SetMerkleRootTxResult,
} from './clients/blockchain-client';
import {
  RegistryHttpError,
  VoterRegistryClient,
  withExponentialBackoff,
} from './clients/registry-client';
import {
  MerkleRootReconciler,
  computeLocalSemaphoreRoot,
  computeLocalSemaphoreTree,
  sortAndValidateIndexedMembers,
} from './sync/root-reconciler';
import { EligibilitySyncWorker } from './sync/sync-worker';
import {
  buildOracleMetricsSnapshot,
  createOracleHealthServer,
} from './health/health-server';

export {
  env,
  loadOracleEnv,
  OracleStateStore,
  SnapshotVerifier,
  SnapshotVerificationError,
  computeCommitmentsHash,
  computeSnapshotPayloadHash,
  signEligibilitySnapshot,
  validateIdentityCommitmentBound,
  ExternalEligibilitySourceClient,
  OracleBlockchainClient,
  ELECTION_MANAGER_ABI,
  ELECTION_MANAGER_STRUCT_ABI,
  SEMAPHORE_GROUP_ABI,
  SetMerkleRootTxResult,
  VoterRegistryClient,
  RegistryHttpError,
  withExponentialBackoff,
  MerkleRootReconciler,
  computeLocalSemaphoreRoot,
  computeLocalSemaphoreTree,
  sortAndValidateIndexedMembers,
  EligibilitySyncWorker,
  buildOracleMetricsSnapshot,
  createOracleHealthServer,
};

if (require.main === module) {
  const config = loadOracleEnv();
  const stateStore = new OracleStateStore({
    stateFilePath: config.ORACLE_STATE_FILE_PATH,
  });
  const verifier = new SnapshotVerifier({
    expectedSignerAddress: config.REGISTRY_SIGNER_ADDRESS,
    maxTtlSeconds: config.SNAPSHOT_MAX_TTL_SECONDS,
    stateStore,
  });
  const blockchainClient = new OracleBlockchainClient({ config });
  const registryClient = new VoterRegistryClient({ config });
  const externalSourceClient = new ExternalEligibilitySourceClient(
    config.EXTERNAL_REGISTRY_URL,
    fetch,
    { apiKey: config.EXTERNAL_REGISTRY_API_KEY },
  );
  const reconciler = new MerkleRootReconciler(blockchainClient);

  const worker = new EligibilitySyncWorker({
    config,
    registryClient,
    blockchainClient,
    externalSourceClient,
    requireExternalEligibility: config.REQUIRE_EXTERNAL_ELIGIBILITY,
    syncMerkleRootOnChain: config.SYNC_MERKLE_ROOT_ON_CHAIN,
    autoDiscoverElections: config.AUTO_DISCOVER_ELECTIONS,
    verifier,
    stateStore,
    reconciler,
    electionIds: config.ELECTION_IDS,
    batchSize: config.BATCH_SIZE,
    pollIntervalMs: config.POLL_INTERVAL_MS,
  });

  console.log(
    JSON.stringify({
      level: 'info',
      service: 'zkvote-eligibility-oracle',
      msg: 'Eligibility Oracle service initialized',
      chainId: config.CHAIN_ID,
      rpcUrl: config.BESU_RPC_URL,
      oracleAddress: blockchainClient.getOracleAddress(),
      registrySignerAddress: config.REGISTRY_SIGNER_ADDRESS,
      externalRegistryUrl: config.EXTERNAL_REGISTRY_URL,
      requireExternalEligibility: config.REQUIRE_EXTERNAL_ELIGIBILITY,
      stateFilePath: config.ORACLE_STATE_FILE_PATH,
      electionIds: config.ELECTION_IDS,
      autoDiscoverElections: config.AUTO_DISCOVER_ELECTIONS,
      syncMerkleRootOnChain: config.SYNC_MERKLE_ROOT_ON_CHAIN,
      pollIntervalMs: config.POLL_INTERVAL_MS,
      batchSize: config.BATCH_SIZE,
    }),
  );

  const healthServer =
    config.ORACLE_HEALTH_PORT > 0
      ? createOracleHealthServer({
          worker,
          stateStore,
          chainId: config.CHAIN_ID,
          oracleAddress: blockchainClient.getOracleAddress(),
        })
      : null;

  if (healthServer) {
    healthServer.listen(config.ORACLE_HEALTH_PORT, '127.0.0.1', () => {
      console.log(
        JSON.stringify({
          level: 'info',
          service: 'zkvote-eligibility-oracle',
          msg: 'Oracle health/metrics server listening',
          url: `http://127.0.0.1:${config.ORACLE_HEALTH_PORT}/health`,
        }),
      );
    });
  }

  worker.start();

  const shutdown = () => {
    worker.stop();
    if (healthServer) {
      healthServer.close();
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
