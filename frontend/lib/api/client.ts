import { API_BASE_URL } from "@/lib/blockchain/config";
import type { BallotEnvelope } from "../../../packages/crypto/ballot-format";

export type BackendElectionStatus =
  | "DRAFT"
  | "REGISTRATION"
  | "VOTING"
  | "CLOSED"
  | "FINALIZED";

export interface BackendCandidate {
  candidateId: string;
  name: string;
  vision?: string | null;
  metadataUri?: string | null;
}

export interface BackendElectionSummary {
  electionId: number;
  title: string;
  description?: string | null;
  status: BackendElectionStatus;
  semaphoreGroupId?: string | null;
  frozenMerkleRoot?: string | null;
  encryptionKeyId?: string | null;
  startTime: string;
  endTime: string;
  candidatesCount: number;
  registeredVotersCount: number;
  candidates: BackendCandidate[];
}

export interface BackendElectionConfig {
  electionId: number;
  title: string;
  description?: string | null;
  status: BackendElectionStatus;
  startTime: string;
  endTime: string;
  chainId: number;
  votingContract: string;
  electionManagerContract: string;
  semaphoreContract: string;
  groupId: string | null;
  scope: string;
  keyId: string | null;
  publicKey: JsonWebKey | null;
  frozenMerkleRoot: string | null;
  currentMerkleRoot: string | null;
  candidates: BackendCandidate[];
  groupMembers: string[];
  memberDetails: {
    leafIndex: number;
    identityCommitment: string;
    onChainTxHash?: string | null;
  }[];
}

export interface LoginResponse {
  accessToken: string;
  voter: {
    id: string;
    externalId: string;
    fullName: string;
    department: string;
    isEligible: boolean;
  };
}

export interface RegistrationStatusResponse {
  registered: boolean;
  status: "UNREGISTERED" | "PENDING_APPROVAL" | "REGISTERED" | "REJECTED";
  electionId: number;
  identityCommitment?: string | null;
  leafIndex?: number | null;
  onChainTxHash?: string | null;
  registeredAt?: string | null;
  onChainConfirmedAt?: string | null;
}

export interface SubmitVotePayload {
  electionId: number;
  ballot: BallotEnvelope;
  proof: {
    merkleTreeDepth: number;
    merkleTreeRoot: string;
    nullifier: string;
    message: string;
    scope: string;
    points: [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
  };
}

export interface RelayerVoteResponse {
  status: string;
  electionId: number;
  nullifier: string;
  ballotHash?: string;
  txHash?: string | null;
  blockNumber?: number | null;
  relayerLogId?: string;
  message?: string;
}

export interface VerifyBallotReceiptResponse {
  verified: boolean;
  electionId: number;
  query: string;
  foundInLocalRelayerLog: boolean;
  relayerStatus: string | null;
  txReceiptConfirmed: boolean;
  voteCastEventFound: boolean;
  independentChainVerified: boolean;
  includedInTally: boolean;
  tallyValid: boolean | null;
  txHash?: string | null;
  nullifier?: string | null;
  ballotHash?: string | null;
  blockNumber?: number | null;
  confirmedAt?: string | null;
  message?: string;
}

export interface AuditPackageResponse {
  electionId: number;
  title: string;
  status: BackendElectionStatus;
  semaphoreGroupId?: string | null;
  frozenMerkleRoot?: string | null;
  encryptionKeyId?: string | null;
  publicKey?: JsonWebKey | null;
  createdTxHash?: string | null;
  closedTxHash?: string | null;
  candidates: BackendCandidate[];
  registeredGroupMembers: {
    leafIndex: number;
    identityCommitment: string;
    onChainTxHash?: string | null;
    confirmedAt?: string | null;
  }[];
  relayerTransactions?: {
    nullifier: string;
    ballotHash: string;
    txHash?: string | null;
    status: string;
    confirmedAt?: string | null;
  }[];
  auditBundle: {
    id: string;
    auditBundleHash: string;
    recomputedAuditBundleHash: string;
    integrityVerified: boolean;
    totalBallots: number;
    validBallots: number;
    invalidBallots: number;
    results: Record<string, number>;
    exportedBallots: {
      nullifier: string;
      ballotHash: string;
      txHash?: string | null;
      valid: boolean;
    }[];
    publishedTxHash?: string | null;
    createdAt: string;
  } | null;
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === "object" &&
      data !== null &&
      "message" in data &&
      typeof (data as { message: unknown }).message === "string"
        ? (data as { message: string }).message
        : Array.isArray((data as { message?: unknown })?.message)
          ? ((data as { message: string[] }).message).join("; ")
          : `HTTP ${res.status} error from ${path}`;
    throw new Error(errMsg);
  }

  return data as T;
}

export const zkvoteApi = {
  loginVoter: (externalId: string, password: string) =>
    apiRequest<LoginResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ externalId, password }),
    }),

  getProfile: (accessToken: string) =>
    apiRequest<{ voter: LoginResponse["voter"] }>("/auth/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
    }),

  listElections: () => apiRequest<BackendElectionSummary[]>("/elections"),

  getElectionConfig: (electionId: number) =>
    apiRequest<BackendElectionConfig>(`/elections/${electionId}/config`),

  syncElection: (
    electionId: number,
    adminApiKey: string,
    payload: {
      title?: string;
      description?: string;
      status?: BackendElectionStatus;
      semaphoreGroupId?: string;
      frozenMerkleRoot?: string;
      startTime?: string;
      endTime?: string;
      createdTxHash?: string;
      closedTxHash?: string;
      candidates?: { candidateId: string; name: string; vision?: string }[];
    }
  ) =>
    apiRequest<unknown>(`/elections/${electionId}/sync`, {
      method: "POST",
      headers: { "x-admin-api-key": adminApiKey },
      body: JSON.stringify(payload),
    }),

  registerCommitment: (
    accessToken: string,
    electionId: number,
    identityCommitment: string
  ) =>
    apiRequest<unknown>("/registry/register", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ electionId, identityCommitment }),
    }),

  getRegistrationStatus: (accessToken: string, electionId: number) =>
    apiRequest<RegistrationStatusResponse>(`/registry/status/${electionId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }),

  /**
   * Anonymous Relayer submission (CR-05): intentionally sends NO Authorization header.
   */
  submitAnonymousVote: (payload: SubmitVotePayload) =>
    apiRequest<RelayerVoteResponse>("/relayer/vote", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  executeTally: (
    electionId: number,
    adminApiKey: string,
    payload: { skipOnChainPublish?: boolean } = {}
  ) =>
    apiRequest<unknown>(`/tally/${electionId}/execute`, {
      method: "POST",
      headers: { "x-admin-api-key": adminApiKey },
      body: JSON.stringify(payload),
    }),

  getTallyStatus: (electionId: number) =>
    apiRequest<unknown>(`/tally/${electionId}/status`),

  getAuditPackage: (electionId: number) =>
    apiRequest<AuditPackageResponse>(`/audit/${electionId}`),

  verifyBallotReceipt: (electionId: number, nullifierOrTxHash: string) =>
    apiRequest<VerifyBallotReceiptResponse>(
      `/audit/${electionId}/verify-ballot/${encodeURIComponent(nullifierOrTxHash)}`
    ),
};
