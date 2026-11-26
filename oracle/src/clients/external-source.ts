export interface ExternalEligibilityVerificationResult {
  eligible: boolean;
  externalId: string;
  electionId: number;
  department?: string;
  academicStatus?: string;
  externalEligibilityProof?: string;
  reason?: string;
}

export interface ExternalDptHealthResponse {
  status: string;
  service: string;
  totalVoters: number;
  eligibleVoters: number;
  dptDigest: string;
}

/**
 * Adapter HTTP ke sumber data kelayakan pemilih eksternal (`registry-mock`).
 */
export class ExternalEligibilitySourceClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(baseUrl: string, fetchFn: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchFn = fetchFn;
  }

  async checkHealth(): Promise<ExternalDptHealthResponse> {
    const response = await this.fetchFn(`${this.baseUrl}/health`);
    if (!response.ok) {
      throw new Error(
        `External registry healthcheck gagal dengan status HTTP ${response.status}`,
      );
    }
    return (await response.json()) as ExternalDptHealthResponse;
  }

  async verifyVoterEligibility(params: {
    externalId: string;
    electionId: number;
    identityCommitment?: string;
  }): Promise<ExternalEligibilityVerificationResult> {
    const response = await this.fetchFn(
      `${this.baseUrl}/api/dpt/verify-eligibility`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(params),
      },
    );

    if (response.status === 404) {
      return (await response.json()) as ExternalEligibilityVerificationResult;
    }

    if (!response.ok) {
      throw new Error(
        `Gagal memverifikasi kelayakan eksternal: HTTP ${response.status}`,
      );
    }

    return (await response.json()) as ExternalEligibilityVerificationResult;
  }
}
