import { OracleEnv, env as defaultEnv } from '../config/env';
import {
  OracleConfirmationPayload,
  SignedEligibilitySnapshot,
} from '../types/snapshot';

export interface ConfirmedRegistrationRecord {
  registrationId: string;
  identityCommitment: string;
  status: string;
  leafIndex: number | null;
  onChainTxHash: string | null;
  onChainConfirmedAt: string | Date | null;
}

export interface OracleConfirmationResponse {
  electionId: number;
  snapshotVersion: number | null;
  confirmedCount: number;
  confirmations: ConfirmedRegistrationRecord[];
}

export interface RetryOptions {
  maxRetries?: number;
  initialDelayMs?: number;
  backoffFactor?: number;
  sleepFn?: (ms: number) => Promise<void>;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Menjalankan operasi asinkron dengan mekanisme exponential backoff retry
 * untuk menangani gangguan jaringan atau timeout RPC/HTTP sementara.
 */
export async function withExponentialBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  const initialDelayMs = options.initialDelayMs ?? 1000;
  const backoffFactor = options.backoffFactor ?? 2;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const shouldRetry = options.shouldRetry ?? (() => true);

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || !shouldRetry(error, attempt)) {
        throw error;
      }
      const delayMs = initialDelayMs * Math.pow(backoffFactor, attempt);
      await sleepFn(delayMs);
    }
  }

  throw lastError;
}

export class RegistryHttpError extends Error {
  public readonly statusCode: number;
  public readonly responseBody: unknown;

  constructor(statusCode: number, message: string, responseBody?: unknown) {
    super(message);
    this.name = 'RegistryHttpError';
    this.statusCode = statusCode;
    this.responseBody = responseBody;
  }
}

export interface VoterRegistryClientOptions {
  config?: Pick<OracleEnv, 'BACKEND_REGISTRY_URL' | 'ORACLE_API_KEY'>;
  baseUrl?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
  retryOptions?: RetryOptions;
}

/**
 * HTTP Client untuk komunikasi antara Eligibility Oracle dan Backend Voter Registry API.
 * Mengambil signed eligibility snapshot dan mengirimkan konfirmasi status registrasi on-chain.
 */
export class VoterRegistryClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly retryOptions: RetryOptions;

  constructor(options: VoterRegistryClientOptions = {}) {
    const cfg = options.config ?? defaultEnv;
    this.baseUrl = (options.baseUrl ?? cfg.BACKEND_REGISTRY_URL).replace(
      /\/+$/,
      '',
    );
    this.apiKey = options.apiKey ?? cfg.ORACLE_API_KEY;
    this.fetchFn = options.fetchFn ?? fetch;
    this.retryOptions = options.retryOptions ?? {
      maxRetries: 3,
      initialDelayMs: 1000,
      backoffFactor: 2,
      shouldRetry: (err) => {
        if (err instanceof RegistryHttpError) {
          // Jangan retry untuk error client 4xx (kecuali 408/429)
          return (
            err.statusCode >= 500 ||
            err.statusCode === 408 ||
            err.statusCode === 429
          );
        }
        return true;
      },
    };
  }

  /**
   * Mengambil signed eligibility snapshot berisi komitmen berstatus PENDING_APPROVAL
   * untuk electionId tertentu (`GET /api/registry/oracle/snapshot/:electionId`).
   */
  async getSignedSnapshot(
    electionId: number,
  ): Promise<SignedEligibilitySnapshot> {
    if (!Number.isInteger(electionId) || electionId <= 0) {
      throw new Error(`electionId tidak valid: ${electionId}`);
    }

    const url = `${this.baseUrl}/oracle/snapshot/${electionId}`;

    return withExponentialBackoff(async () => {
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-oracle-api-key': this.apiKey,
        },
      });

      const body = await this.parseJsonResponse(response);
      if (!response.ok) {
        throw new RegistryHttpError(
          response.status,
          `Gagal mengambil snapshot dari Voter Registry API (HTTP ${response.status})`,
          body,
        );
      }

      return body as SignedEligibilitySnapshot;
    }, this.retryOptions);
  }

  /**
   * Mengirim laporan konfirmasi registrasi on-chain ke Backend Voter Registry API
   * (`POST /api/registry/oracle/confirm`) untuk mengubah status menjadi REGISTERED.
   */
  async confirmRegistrations(
    payload: OracleConfirmationPayload,
  ): Promise<OracleConfirmationResponse> {
    const url = `${this.baseUrl}/oracle/confirm`;

    return withExponentialBackoff(async () => {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-oracle-api-key': this.apiKey,
        },
        body: JSON.stringify(payload),
      });

      const body = await this.parseJsonResponse(response);
      if (!response.ok) {
        throw new RegistryHttpError(
          response.status,
          `Gagal mengirim konfirmasi on-chain ke Voter Registry API (HTTP ${response.status})`,
          body,
        );
      }

      return body as OracleConfirmationResponse;
    }, this.retryOptions);
  }

  /**
   * Menemukan daftar electionId yang sedang aktif (fase REGISTRATION / DRAFT) dari Backend API (OR-03).
   */
  async discoverActiveElections(): Promise<number[]> {
    const candidateUrls = [
      `${this.baseUrl}/oracle/elections`,
      `${this.baseUrl.replace(/\/registry$/, '')}/elections`,
    ];

    for (const url of candidateUrls) {
      try {
        const response = await this.fetchFn(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-oracle-api-key': this.apiKey,
          },
        });

        if (!response.ok) {
          continue;
        }

        const body = await this.parseJsonResponse(response);
        const list = Array.isArray(body)
          ? body
          : Array.isArray((body as { elections?: unknown[] })?.elections)
            ? (body as { elections: unknown[] }).elections
            : [];

        const activeIds: number[] = [];
        for (const item of list) {
          if (typeof item === 'number' && Number.isInteger(item) && item > 0) {
            activeIds.push(item);
            continue;
          }
          if (item && typeof item === 'object') {
            const record = item as {
              electionId?: number;
              status?: string;
              frozenMerkleRoot?: string | null;
            };
            const id = Number(record.electionId);
            if (!Number.isInteger(id) || id <= 0) {
              continue;
            }
            const status = record.status ?? 'REGISTRATION';
            if (
              (status === 'REGISTRATION' || status === 'DRAFT') &&
              !record.frozenMerkleRoot
            ) {
              activeIds.push(id);
            }
          }
        }

        if (activeIds.length > 0) {
          return Array.from(new Set(activeIds)).sort((a, b) => a - b);
        }
      } catch {
        // Lanjutkan ke kandidat URL berikutnya
      }
    }

    return [];
  }

  private async parseJsonResponse(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text.trim()) {
      return {};
    }
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }
}

