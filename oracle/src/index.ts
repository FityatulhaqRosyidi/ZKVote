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
  OracleBlockchainClient,
  SEMAPHORE_GROUP_ABI,
} from './clients/blockchain-client';
import {
  RegistryHttpError,
  VoterRegistryClient,
  withExponentialBackoff,
} from './clients/registry-client';
import {
  MerkleRootReconciler,
  computeLocalSemaphoreRoot,
  sortAndValidateIndexedMembers,
} from './sync/root-reconciler';
import { EligibilitySyncWorker } from './sync/sync-worker';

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
  SEMAPHORE_GROUP_ABI,
  VoterRegistryClient,
  RegistryHttpError,
  withExponentialBackoff,
  MerkleRootReconciler,
  computeLocalSemaphoreRoot,
  sortAndValidateIndexedMembers,
  EligibilitySyncWorker,
};

if (require.main === module) {
  const config = loadOracleEnv();
  const stateStore = new OracleStateStore();
  const verifier = new SnapshotVerifier({
    expectedSignerAddress: config.REGISTRY_SIGNER_ADDRESS,
    maxTtlSeconds: config.SNAPSHOT_MAX_TTL_SECONDS,
    stateStore,
  });
  const blockchainClient = new OracleBlockchainClient({ config });
  const registryClient = new VoterRegistryClient({ config });
  const reconciler = new MerkleRootReconciler(blockchainClient);

  const worker = new EligibilitySyncWorker({
    config,
    registryClient,
    blockchainClient,
    verifier,
    stateStore,
    reconciler,
    electionIds: [1],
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
      pollIntervalMs: config.POLL_INTERVAL_MS,
      batchSize: config.BATCH_SIZE,
    }),
  );

  worker.start();

  const shutdown = () => {
    worker.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
