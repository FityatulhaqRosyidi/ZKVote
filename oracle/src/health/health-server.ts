import { Server, createServer } from 'node:http';
import { OracleStateStore } from '../state/oracle-state';
import { EligibilitySyncWorker } from '../sync/sync-worker';

export interface OracleHealthServerDependencies {
  worker: Pick<EligibilitySyncWorker, 'getActiveElectionIds'>;
  stateStore: Pick<
    OracleStateStore,
    | 'getStateFilePath'
    | 'getLastProcessedVersion'
    | 'getRegisteredCommitments'
    | 'getPendingConfirmation'
  >;
  chainId: number;
  oracleAddress: string;
}

export function buildOracleMetricsSnapshot(
  deps: OracleHealthServerDependencies,
) {
  const activeElectionIds = deps.worker.getActiveElectionIds();
  const elections = activeElectionIds.map((electionId) => {
    const pending = deps.stateStore.getPendingConfirmation(electionId);
    return {
      electionId,
      lastProcessedSnapshotVersion:
        deps.stateStore.getLastProcessedVersion(electionId),
      registeredCommitmentsCount:
        deps.stateStore.getRegisteredCommitments(electionId).size,
      hasPendingCallbackConfirmation: Boolean(pending),
      pendingConfirmationCount: pending?.confirmations.length ?? 0,
    };
  });

  return {
    status: 'ok',
    service: 'zkvote-eligibility-oracle',
    chainId: deps.chainId,
    oracleAddress: deps.oracleAddress,
    stateFilePersisted: Boolean(deps.stateStore.getStateFilePath()),
    activeElectionsCount: activeElectionIds.length,
    elections,
    timestamp: new Date().toISOString(),
  };
}

/**
 * HTTP server ringan untuk healthcheck dan metrik observability Eligibility Oracle (OP-03).
 * Hanya mengekspos agregat operasional tanpa data identitas pemilih maupun surat suara.
 */
export function createOracleHealthServer(
  deps: OracleHealthServerDependencies,
): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && (url.pathname === '/health' || url.pathname === '/metrics')) {
      const payload =
        url.pathname === '/health'
          ? {
              status: 'ok',
              service: 'zkvote-eligibility-oracle',
              chainId: deps.chainId,
              activeElectionsCount: deps.worker.getActiveElectionIds().length,
              timestamp: new Date().toISOString(),
            }
          : buildOracleMetricsSnapshot(deps);

      const body = JSON.stringify(payload);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    const notFound = JSON.stringify({ error: 'NOT_FOUND' });
    res.writeHead(404, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(notFound),
    });
    res.end(notFound);
  });
}
