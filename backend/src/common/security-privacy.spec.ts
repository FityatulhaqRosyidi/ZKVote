import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lastValueFrom, of } from 'rxjs';
import { AppService } from '../app.service';
import { PrismaService } from '../prisma/prisma.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { AdminGuard } from './guards/admin.guard';
import { OracleApiKeyGuard } from './guards/oracle-api-key.guard';
import { PrivacyLoggingInterceptor } from './interceptors/privacy-logging.interceptor';
import { computeAuditBundleHash } from '../tally/tally.service';

function createHttpContext(headers: Record<string, string | undefined>) {
  const req = {
    method: 'POST',
    url: '/api/relayer/vote',
    headers: { ...headers },
  };
  return {
    req,
    context: {
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext,
  };
}

describe('Security, Privacy & Observability Suite (OP-03 & T13)', () => {
  const configService = {
    get: jest.fn((key: string) => {
      if (key === 'ADMIN_API_KEY') return 'super-secret-admin-key-1234';
      if (key === 'ORACLE_API_KEY') return 'super-secret-oracle-key-5678';
      return undefined;
    }),
  } as unknown as ConfigService;

  describe('Access Control Guards (T13)', () => {
    it('AdminGuard menolak request tanpa key atau key salah dan meloloskan key valid', () => {
      const guard = new AdminGuard(configService);

      expect(() => guard.canActivate(createHttpContext({}).context)).toThrow(
        UnauthorizedException,
      );
      expect(() =>
        guard.canActivate(
          createHttpContext({ 'x-admin-api-key': 'wrong-key' }).context,
        ),
      ).toThrow(UnauthorizedException);
      expect(
        guard.canActivate(
          createHttpContext({
            'x-admin-api-key': 'super-secret-admin-key-1234',
          }).context,
        ),
      ).toBe(true);
    });

    it('OracleApiKeyGuard menolak key tidak valid dan menerima x-oracle-api-key maupun Bearer token', () => {
      const guard = new OracleApiKeyGuard(configService);

      expect(() => guard.canActivate(createHttpContext({}).context)).toThrow(
        UnauthorizedException,
      );
      expect(() =>
        guard.canActivate(
          createHttpContext({ 'x-oracle-api-key': 'bad-key' }).context,
        ),
      ).toThrow(UnauthorizedException);
      expect(
        guard.canActivate(
          createHttpContext({
            'x-oracle-api-key': 'super-secret-oracle-key-5678',
          }).context,
        ),
      ).toBe(true);
      expect(
        guard.canActivate(
          createHttpContext({
            authorization: 'Bearer super-secret-oracle-key-5678',
          }).context,
        ),
      ).toBe(true);
    });
  });

  describe('Privacy Logging Interceptor (T13)', () => {
    it('menghapus header IP dan kredensial dari request sebelum handler relayer dijalankan', async () => {
      const interceptor = new PrivacyLoggingInterceptor();
      const { req, context } = createHttpContext({
        'x-forwarded-for': '203.0.113.10',
        'x-real-ip': '203.0.113.10',
        'cf-connecting-ip': '203.0.113.10',
        authorization: 'Bearer voter-jwt-token',
        cookie: 'session=abc',
        'content-type': 'application/json',
      });

      const result = await lastValueFrom(
        interceptor.intercept(context, {
          handle: () => of({ ok: true }),
        }),
      );

      expect(result).toEqual({ ok: true });
      expect(req.headers['x-forwarded-for']).toBeUndefined();
      expect(req.headers['x-real-ip']).toBeUndefined();
      expect(req.headers['cf-connecting-ip']).toBeUndefined();
      expect(req.headers['authorization']).toBeUndefined();
      expect(req.headers['cookie']).toBeUndefined();
      expect(req.headers['content-type']).toBe('application/json');
    });
  });

  describe('Besu Quorum Observability (OP-03)', () => {
    it('melaporkan status quorum QBFT sehat dan terdegradasi tanpa membocorkan identitas pemilih', async () => {
      const mockPrisma = {
        $queryRaw: jest.fn().mockResolvedValue([1]),
        relayerTransactionLog: { findMany: jest.fn().mockResolvedValue([]) },
        voterRegistration: { findMany: jest.fn().mockResolvedValue([]) },
      } as unknown as PrismaService;

      const mockRequest = jest.fn();
      const mockBlockchain = {
        getChainId: () => 20261112,
        getContractAddresses: () => ({
          electionManager: '0x1',
          votingContract: '0x2',
          resultsRegistry: '0x3',
          semaphoreContract: '0x4',
        }),
        getPublicClient: () => ({
          getBlockNumber: jest.fn().mockResolvedValue(120n),
          request: mockRequest,
        }),
      } as unknown as BlockchainService;

      const appService = new AppService(mockPrisma, mockBlockchain);

      // 4 validator, 3 peers (total 4 node aktif >= ceil(8/3)=3) -> quorumHealthy: true
      mockRequest
        .mockResolvedValueOnce('0x3')
        .mockResolvedValueOnce(['0xv1', '0xv2', '0xv3', '0xv4']);
      const healthyMetrics = await appService.getObservabilityMetrics();
      expect(healthyMetrics.blockchain.rpcConnected).toBe(true);
      expect(healthyMetrics.blockchain.peerCount).toBe(3);
      expect(healthyMetrics.blockchain.validatorCount).toBe(4);
      expect(healthyMetrics.blockchain.quorumHealthy).toBe(true);

      // 4 validator, 1 peer (total 2 node aktif < 3) -> quorumHealthy: false
      mockRequest
        .mockResolvedValueOnce('0x1')
        .mockResolvedValueOnce(['0xv1', '0xv2', '0xv3', '0xv4']);
      const degradedMetrics = await appService.getObservabilityMetrics();
      expect(degradedMetrics.blockchain.quorumHealthy).toBe(false);
    });
  });

  describe('Tally Hashing Performance Sanity (T13)', () => {
    it('menghitung canonical auditBundleHash untuk 500 ballot di bawah 250ms', () => {
      const ballots = Array.from({ length: 500 }, (_, i) => ({
        nullifier: String(100000 + i),
        ballotHash: String(200000 + i),
        txHash: `0x${i.toString(16).padStart(64, '0')}`,
        valid: true,
      }));

      const start = performance.now();
      const hash = computeAuditBundleHash({
        electionId: 1,
        encryptionKeyId: '0x' + 'ab'.repeat(32),
        frozenMerkleRoot: '123456789',
        totalBallots: 500,
        validBallots: 500,
        invalidBallots: 0,
        results: { '1': 300, '2': 200 },
        ballots,
      });
      const elapsedMs = performance.now() - start;

      expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(elapsedMs).toBeLessThan(250);
    });
  });
});
