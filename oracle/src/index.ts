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
};

if (require.main === module) {
  const config = loadOracleEnv();
  const stateStore = new OracleStateStore();
  const verifier = new SnapshotVerifier({
    expectedSignerAddress: config.REGISTRY_SIGNER_ADDRESS,
    maxTtlSeconds: config.SNAPSHOT_MAX_TTL_SECONDS,
    stateStore,
  });

  console.log(
    JSON.stringify({
      level: 'info',
      service: 'zkvote-eligibility-oracle',
      msg: 'Eligibility Oracle service initialized',
      chainId: config.CHAIN_ID,
      rpcUrl: config.BESU_RPC_URL,
      registrySignerAddress: config.REGISTRY_SIGNER_ADDRESS,
      pollIntervalMs: config.POLL_INTERVAL_MS,
      batchSize: config.BATCH_SIZE,
      verifierReady: Boolean(verifier),
    }),
  );
}

