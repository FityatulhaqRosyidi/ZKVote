"use client";

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
} from "react";
import { BESU_CHAIN_ID, CONTRACT_ADDRESSES } from "@/lib/blockchain/config";
import { fetchLiveEvents, fetchLiveValidators } from "@/lib/blockchain/live-chain";
import {
  AuditPackageResponse,
  BackendElectionConfig,
  BackendElectionStatus,
  RegistrationStatusResponse,
  SubmitVotePayload,
  VerifyBallotReceiptResponse,
  zkvoteApi,
} from "@/lib/api/client";
import {
  readCommitmentMeta,
  readRawEncryptedIdentity,
  sha256Hex,
  StoredEncryptedIdentityRecord,
} from "@/lib/crypto/helpers";

export type EffectiveElectionStatus =
  | "DRAFT"
  | "REGISTRATION"
  | "FROZEN"
  | "VOTING"
  | "CLOSED"
  | "FINALIZED";

export interface Candidate {
  id: string;
  ballotNumber: string;
  name: string;
  vision: string;
  votes?: number;
}

export interface ElectionRecord {
  id: number;
  title: string;
  description: string;
  status: EffectiveElectionStatus;
  groupId: string;
  keyId: string;
  publicKeyJwk: JsonWebKey | null;
  merkleRoot: string | null;
  merkleTreeDepth: number;
  isGroupFrozen: boolean;
  startTime: string;
  endTime: string;
  eligibleVotersCount: number;
  registeredCommitmentsCount: number;
  votesCastCount: number;
  invalidBallotCount: number;
  oracleSnapshotVersion: number;
  auditBundleHash?: string;
  tallyPublishedTx?: string;
  groupMembers: string[];
  candidates: Candidate[];
}

export type ReceiptStatus =
  | "relayer_queued"
  | "pending_rpc"
  | "reverted"
  | "confirmed_onchain"
  | "tallied_final";

export interface VoteReceipt {
  id: string;
  electionId: number;
  electionTitle: string;
  nullifier: string;
  ballotHash: string;
  txHash: string | null;
  blockNumber: number | null;
  status: ReceiptStatus;
  relayerLogId: string;
  relayerAcceptedAt: string;
  confirmedAt: string | null;
  voteCastEventFound: boolean;
  txReceiptConfirmed: boolean;
  includedInTally: boolean;
  revertReason?: string;
  merkleRootUsed: string;
  keyIdUsed: string;
}

export interface OnChainEventRecord {
  id: string;
  blockNumber: number;
  timestamp: string;
  contract: "ElectionManager" | "VotingContract" | "ResultsRegistry" | "Semaphore";
  eventName: string;
  txHash: string;
  electionId: number;
  summary: string;
  actor: string;
}

export interface ValidatorNode {
  id: string;
  name: string;
  address: `0x${string}`;
  status: "active" | "degraded";
  blockHeight: number;
  peers: number | null;
  latencyMs: number | null;
}

export interface VoterRegistrationSession {
  authenticated: boolean;
  accessToken: string | null;
  externalId: string;
  fullName: string;
  department: string;
  isEligible: boolean;
  registrationStatus:
    | "UNREGISTERED"
    | "PENDING_APPROVAL"
    | "REGISTERED"
    | "REJECTED";
  registeredCommitment?: string | null;
  leafIndex?: number | null;
  onChainTxHash?: string | null;
  registeredElectionId?: number;
}

const INITIAL_ELECTIONS: ElectionRecord[] = [
  {
    id: 1,
    title: "Pemilihan Ketua BEM KM 2026",
    description: "Komisi Pemilihan Umum Mahasiswa (KPUM)",
    status: "VOTING",
    groupId: "1",
    keyId:
      "0x8a4e9f2c1b07d4e6f512a98b7c6d3e14202611120001aabbccddeeff00112233",
    publicKeyJwk: null,
    merkleRoot:
      "189401278349012837490128374901283749012837490128374901283749012837",
    merkleTreeDepth: 20,
    isGroupFrozen: true,
    startTime: "2026-12-09T08:00:00+07:00",
    endTime: "2026-12-12T17:00:00+07:00",
    eligibleVotersCount: 1640,
    registeredCommitmentsCount: 1284,
    votesCastCount: 742,
    invalidBallotCount: 0,
    oracleSnapshotVersion: 14,
    groupMembers: [],
    candidates: [
      {
        id: "1",
        ballotNumber: "01",
        name: "Paslon 01 — Nadia Kusuma & Raka Pratama",
        vision:
          "Open student budget ledger, interoperable research micro-grants, and verified campus transit schedule.",
      },
      {
        id: "2",
        ballotNumber: "02",
        name: "Paslon 02 — Dimas Arya & Siti Rahmawati",
        vision:
          "Expanded 24-hour laboratory access, transparent UKT appeal mediation, and industry mentorship tracks.",
      },
      {
        id: "3",
        ballotNumber: "03",
        name: "Paslon 03 — Bagus Mahendra & Clarissa Tan",
        vision:
          "Decentralized faculty council representation, open-access syllabus archive, and expanded counseling hours.",
      },
    ],
  },
  {
    id: 2,
    title: "Pemilihan Ketua Himpunan Informatika 2026",
    description: "HMIF Election Committee",
    status: "REGISTRATION",
    groupId: "2",
    keyId:
      "0x4c19d702a3b85e11c0f9a2234b6d8e9120261112000299887766554433221100",
    publicKeyJwk: null,
    merkleRoot:
      "948271635490182736451092837465109283746510928374651092837465109283",
    merkleTreeDepth: 20,
    isGroupFrozen: false,
    startTime: "2026-12-14T08:00:00+07:00",
    endTime: "2026-12-15T18:00:00+07:00",
    eligibleVotersCount: 420,
    registeredCommitmentsCount: 318,
    votesCastCount: 0,
    invalidBallotCount: 0,
    oracleSnapshotVersion: 6,
    groupMembers: [],
    candidates: [
      {
        id: "1",
        ballotNumber: "01",
        name: "Farhan Al-Rasyid",
        vision:
          "Shared GPU lab cluster scheduling, competitive programming clinic, and open engineering study groups.",
      },
      {
        id: "2",
        ballotNumber: "02",
        name: "Ayu Lestari",
        vision:
          "Cross-cohort internship mentoring, modular open-source curriculum tools, and student welfare desk.",
      },
    ],
  },
  {
    id: 3,
    title: "Referendum Alokasi Dana Riset Mahasiswa 2025/2026",
    description: "Senat Akademik Mahasiswa",
    status: "FINALIZED",
    groupId: "3",
    keyId:
      "0x7f11b489d3c02a66e4091b225f8a0c31202611120003112233445566778899aa",
    publicKeyJwk: null,
    merkleRoot:
      "618492038475619283746501928374650192837465019283746501928374650192",
    merkleTreeDepth: 20,
    isGroupFrozen: true,
    startTime: "2026-11-10T08:00:00+07:00",
    endTime: "2026-11-12T17:00:00+07:00",
    eligibleVotersCount: 950,
    registeredCommitmentsCount: 812,
    votesCastCount: 704,
    invalidBallotCount: 4,
    oracleSnapshotVersion: 11,
    auditBundleHash:
      "0x9d34f1a82e7b0c46159a8e203d74f6c18b52a9e041c3d7f28e610b49a2c5f831",
    tallyPublishedTx:
      "0x5a0e81b9c3d42f71608a4e91c2b3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1",
    groupMembers: [],
    candidates: [
      {
        id: "1",
        ballotNumber: "01",
        name: "Opsi A — Prioritas Hibah Riset Terapan & Publikasi",
        vision:
          "65% applied undergraduate research micro-grants, 35% conference travel & publication fees.",
        votes: 418,
      },
      {
        id: "2",
        ballotNumber: "02",
        name: "Opsi B — Infrastruktur Laboratorium Bersama",
        vision:
          "60% shared hardware & dataset infrastructure, 40% student research stipends.",
        votes: 282,
      },
    ],
  },
];

const INITIAL_RECEIPTS: VoteReceipt[] = [
  {
    id: "rcpt-01",
    electionId: 3,
    electionTitle: "Referendum Alokasi Dana Riset Mahasiswa 2025/2026",
    nullifier:
      "369817492018374659102837465192837465192837465192837465192837465192",
    ballotHash:
      "0x8f20a4d19c7e3b6501a8d4f29e6c1b3074a5d8e2f901c4b63e7a2d5f80c1e942",
    txHash:
      "0x7b3d91a04e8c2f6510b9a3d7e4f2c81690a5b3e7c1d4f82069a3e5b7c2d8f104",
    blockNumber: 148219,
    status: "tallied_final",
    relayerLogId: "rel-20261112-0704",
    relayerAcceptedAt: "2026-11-12T14:21:08+07:00",
    confirmedAt: "2026-11-12T14:21:11+07:00",
    voteCastEventFound: true,
    txReceiptConfirmed: true,
    includedInTally: true,
    merkleRootUsed:
      "618492038475619283746501928374650192837465019283746501928374650192",
    keyIdUsed:
      "0x7f11b489d3c02a66e4091b225f8a0c31202611120003112233445566778899aa",
  },
  {
    id: "rcpt-02",
    electionId: 1,
    electionTitle: "Pemilihan Ketua BEM KM 2026",
    nullifier:
      "264918273645109283746510928374651092837465109283746510928374651092",
    ballotHash:
      "0x1e4c9a7b2d50f836a1c4e9b70d2f5a83c6e1b9d40f7a2c5e8b3d6f0a9c1e4b72",
    txHash:
      "0x9e1a4c7b3d8f2056a4c9e1b7d3f8026a5c1e9b4d7f2a8036c5e1b9d4f7a2083c",
    blockNumber: 152904,
    status: "confirmed_onchain",
    relayerLogId: "rel-20261210-0742",
    relayerAcceptedAt: "2026-12-10T10:18:42+07:00",
    confirmedAt: "2026-12-10T10:18:45+07:00",
    voteCastEventFound: true,
    txReceiptConfirmed: true,
    includedInTally: false,
    merkleRootUsed:
      "189401278349012837490128374901283749012837490128374901283749012837",
    keyIdUsed:
      "0x8a4e9f2c1b07d4e6f512a98b7c6d3e14202611120001aabbccddeeff00112233",
  },
  {
    id: "rcpt-03",
    electionId: 1,
    electionTitle: "Pemilihan Ketua BEM KM 2026",
    nullifier:
      "884910293847561928374650192837465019283746501928374650192837465011",
    ballotHash:
      "0x6a9d2e4f1b8c3075a2d9e4f1c8b30765d2a9e4f1b8c30756a2d9e4f1c8b30789",
    txHash:
      "0x2c4e8a1b9d3f7056a2c4e8b1d9f30756c2a4e8b1d9f30756a2c4e8b1d9f30711",
    blockNumber: null,
    status: "pending_rpc",
    relayerLogId: "rel-20261210-0743",
    relayerAcceptedAt: "2026-12-10T11:54:12+07:00",
    confirmedAt: null,
    voteCastEventFound: false,
    txReceiptConfirmed: false,
    includedInTally: false,
    merkleRootUsed:
      "189401278349012837490128374901283749012837490128374901283749012837",
    keyIdUsed:
      "0x8a4e9f2c1b07d4e6f512a98b7c6d3e14202611120001aabbccddeeff00112233",
  },
  {
    id: "rcpt-04",
    electionId: 1,
    electionTitle: "Pemilihan Ketua BEM KM 2026",
    nullifier:
      "264918273645109283746510928374651092837465109283746510928374651092",
    ballotHash:
      "0x0d5b8e3a1f9c4276b0d5e8a3f1c94276d0b5e8a3f1c94276b0d5e8a3f1c94299",
    txHash:
      "0xf1a9d3c7e5b20846f1a9d3c7e5b20846f1a9d3c7e5b20846f1a9d3c7e5b20802",
    blockNumber: 152908,
    status: "reverted",
    relayerLogId: "rel-20261210-0744",
    relayerAcceptedAt: "2026-12-10T10:22:04+07:00",
    confirmedAt: "2026-12-10T10:22:06+07:00",
    voteCastEventFound: false,
    txReceiptConfirmed: false,
    includedInTally: false,
    revertReason:
      "VotingContract: DoubleVotingDetected (nullifier already recorded on-chain)",
    merkleRootUsed:
      "189401278349012837490128374901283749012837490128374901283749012837",
    keyIdUsed:
      "0x8a4e9f2c1b07d4e6f512a98b7c6d3e14202611120001aabbccddeeff00112233",
  },
];

const INITIAL_EVENTS: OnChainEventRecord[] = [
  {
    id: "evt-105",
    blockNumber: 152904,
    timestamp: "2026-12-10 10:18:45",
    contract: "VotingContract",
    eventName: "VoteCast",
    txHash:
      "0x9e1a4c7b3d8f2056a4c9e1b7d3f8026a5c1e9b4d7f2a8036c5e1b9d4f7a2083c",
    electionId: 1,
    summary:
      "Nullifier 2649182736...651092 accepted; ballotHash 0x1e4c9a7b...1e4b72 recorded",
    actor: "Relayer 0xB8a1...49C0",
  },
  {
    id: "evt-104",
    blockNumber: 152881,
    timestamp: "2026-12-10 09:42:19",
    contract: "VotingContract",
    eventName: "VoteCast",
    txHash:
      "0x4b7e2c91d0f83a561e4b7c29d0f83a561e4b7c29d0f83a561e4b7c29d0f83a11",
    electionId: 1,
    summary:
      "Nullifier 8192047123...901244 accepted; Semaphore v4 Groth16 proof verified",
    actor: "Relayer 0xB8a1...49C0",
  },
  {
    id: "evt-103",
    blockNumber: 151012,
    timestamp: "2026-12-09 07:55:12",
    contract: "ElectionManager",
    eventName: "MerkleRootFrozen",
    txHash:
      "0x88c2f4a19d3e7b6052a1c8f4d9e3b76052a1c8f4d9e3b76052a1c8f4d9e3b701",
    electionId: 1,
    summary: "Frozen root 1894012783...12837 (depth 20, 1,284 commitments)",
    actor: "Admin 0x31F0...92A4",
  },
  {
    id: "evt-102",
    blockNumber: 150980,
    timestamp: "2026-12-09 07:40:03",
    contract: "Semaphore",
    eventName: "MembersAdded",
    txHash:
      "0x3d9a7b12c4e8f05612a9d3b7c4e8f05612a9d3b7c4e8f05612a9d3b7c4e8f022",
    electionId: 2,
    summary: "Eligibility Oracle synced batch #6 (42 commitments) to Group #2",
    actor: "Oracle 0x90E2...11D8",
  },
  {
    id: "evt-101",
    blockNumber: 148410,
    timestamp: "2026-11-12 18:14:27",
    contract: "ResultsRegistry",
    eventName: "ResultsPublished",
    txHash:
      "0x5a0e81b9c3d42f71608a4e91c2b3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1",
    electionId: 3,
    summary:
      "Published 700 valid + 4 invalid ballots; auditHash 0x9d34f1a8...2c5f831",
    actor: "TallyRole 0x62C8...77E1",
  },
];

const INITIAL_VALIDATORS: ValidatorNode[] = [
  {
    id: "val-1",
    name: "besu-validator-01",
    address: "0x1A4c90E2b88F01D2a36B0C4c9eE294D0f6a80101",
    status: "active",
    blockHeight: 152916,
    peers: 3,
    latencyMs: 18,
  },
  {
    id: "val-2",
    name: "besu-validator-02",
    address: "0x2B5d01F3c99A12E3b47C1D5d0fF305E1a7b90202",
    status: "active",
    blockHeight: 152916,
    peers: 3,
    latencyMs: 22,
  },
  {
    id: "val-3",
    name: "besu-validator-03",
    address: "0x3C6e12A4d00B23F4c58D2E6e1aA416F2b8c00303",
    status: "active",
    blockHeight: 152916,
    peers: 3,
    latencyMs: 24,
  },
  {
    id: "val-4",
    name: "besu-validator-04",
    address: "0x4D7f23B5e11C34A5d69E3F7f2bB527A3c9d10404",
    status: "active",
    blockHeight: 152916,
    peers: 3,
    latencyMs: 27,
  },
];

const DATA_MODE_KEY = "zkvote:data-mode";

interface ZKVoteContextValue {
  elections: ElectionRecord[];
  activeElectionId: number;
  activeElection: ElectionRecord;
  liveElectionConfig: BackendElectionConfig | null;
  liveAuditPackage: AuditPackageResponse | null;
  backendSyncError: string | null;
  setActiveElectionId: (id: number) => void;
  refreshLiveData: () => Promise<void>;
  receipts: VoteReceipt[];
  events: OnChainEventRecord[];
  validators: ValidatorNode[];
  dataMode: "simulated" | "live";
  setDataMode: (mode: "simulated" | "live") => void;
  voterSession: VoterRegistrationSession;
  rawVault: StoredEncryptedIdentityRecord | null;
  storedCommitment: string | null;
  refreshVaultFromStorage: () => void;
  authenticateVoter: (
    externalId: string,
    password: string
  ) => Promise<{ ok: boolean; message: string }>;
  logoutVoterSession: () => void;
  registerCommitment: (
    electionId: number,
    commitment: string
  ) => Promise<{
    ok: boolean;
    message: string;
    leafIndex?: number | null;
    txHash?: string | null;
  }>;
  refreshRegistrationStatus: (
    electionId: number
  ) => Promise<RegistrationStatusResponse | null>;
  submitAnonymousRelayedVote: (params: {
    electionId: number;
    payload?: SubmitVotePayload;
    simulatedSummary?: {
      nullifier: string;
      ballotHash: string;
      keyId: string;
    };
    simulateTimeout?: boolean;
  }) => Promise<VoteReceipt>;
  verifyReceiptRemote: (
    electionId: number,
    query: string
  ) => Promise<VerifyBallotReceiptResponse | null>;
  reconcilePendingReceipt: (receiptId: string) => Promise<void>;
  createElection: (input: {
    title: string;
    description: string;
    startTime: string;
    endTime: string;
    candidates: { name: string; vision: string }[];
    adminApiKey?: string;
    onChainTxHash?: string;
    onChainElectionId?: number;
  }) => Promise<Pick<ElectionRecord, "id" | "groupId" | "keyId">>;
  syncEligibilityOracle: (electionId: number, adminApiKey?: string) => Promise<void>;
  freezeMerkleGroup: (electionId: number, adminApiKey?: string) => Promise<void>;
  openElectionVoting: (electionId: number, adminApiKey?: string) => Promise<void>;
  closeElectionVoting: (electionId: number, adminApiKey?: string) => Promise<void>;
  runTallyAndPublish: (electionId: number, adminApiKey?: string) => Promise<void>;
}

const ZKVoteContext = createContext<ZKVoteContextValue | null>(null);

export function ZKVoteProvider({ children }: { children: React.ReactNode }) {
  const [elections, setElections] = useState<ElectionRecord[]>(INITIAL_ELECTIONS);
  const [activeElectionId, setActiveElectionId] = useState<number>(1);
  const [liveElectionConfig, setLiveElectionConfig] =
    useState<BackendElectionConfig | null>(null);
  const [liveAuditPackage, setLiveAuditPackage] =
    useState<AuditPackageResponse | null>(null);
  const [backendSyncError, setBackendSyncError] = useState<string | null>(null);

  const [receipts, setReceipts] = useState<VoteReceipt[]>(INITIAL_RECEIPTS);
  const [events, setEvents] = useState<OnChainEventRecord[]>(INITIAL_EVENTS);
  const [validators, setValidators] = useState<ValidatorNode[]>(INITIAL_VALIDATORS);
  const [dataMode, setDataModeState] = useState<"simulated" | "live">("simulated");
  const [liveEvents, setLiveEvents] = useState<OnChainEventRecord[]>([]);
  const [liveValidators, setLiveValidators] = useState<ValidatorNode[]>([]);

  // Read after mount so the server and first client render stay identical.
  useEffect(() => {
    if (window.localStorage.getItem(DATA_MODE_KEY) === "live") {
      setDataModeState("live");
    }
  }, []);

  const setDataMode = useCallback((mode: "simulated" | "live") => {
    window.localStorage.setItem(DATA_MODE_KEY, mode);
    setDataModeState(mode);
  }, []);

  useEffect(() => {
    if (dataMode !== "live") return;
    let cancelled = false;
    const load = () => {
      fetchLiveEvents()
        .then((list) => !cancelled && setLiveEvents(list))
        .catch(() => !cancelled && setLiveEvents([]));
      fetchLiveValidators()
        .then((list) => !cancelled && setLiveValidators(list))
        .catch(() => !cancelled && setLiveValidators([]));
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [dataMode]);

  const [rawVault, setRawVault] = useState<StoredEncryptedIdentityRecord | null>(
    null
  );
  const [storedCommitment, setStoredCommitment] = useState<string | null>(null);

  const [voterSession, setVoterSession] = useState<VoterRegistrationSession>({
    authenticated: false,
    accessToken: null,
    externalId: "",
    fullName: "",
    department: "",
    isEligible: false,
    registrationStatus: "UNREGISTERED",
  });

  const refreshVaultFromStorage = useCallback(() => {
    setRawVault(readRawEncryptedIdentity());
    setStoredCommitment(readCommitmentMeta()?.commitment ?? null);
  }, []);

  useEffect(() => {
    refreshVaultFromStorage();
  }, [refreshVaultFromStorage]);

  const refreshLiveData = useCallback(async () => {
    if (dataMode !== "live") {
      setBackendSyncError(null);
      return;
    }
    try {
      setBackendSyncError(null);
      const list = await zkvoteApi.listElections();
      if (list.length > 0) {
        const mapped: ElectionRecord[] = list.map((el) => ({
          id: el.electionId,
          title: el.title,
          description: el.description ?? "ZKVote Election",
          status: el.status as EffectiveElectionStatus,
          groupId: el.semaphoreGroupId ?? String(el.electionId),
          keyId: el.encryptionKeyId ?? "0x0",
          publicKeyJwk: null,
          merkleRoot: el.frozenMerkleRoot ?? null,
          merkleTreeDepth: 20,
          isGroupFrozen:
            el.status === "VOTING" ||
            el.status === "CLOSED" ||
            el.status === "FINALIZED",
          startTime: el.startTime,
          endTime: el.endTime,
          eligibleVotersCount: el.registeredVotersCount,
          registeredCommitmentsCount: el.registeredVotersCount,
          votesCastCount: 0,
          invalidBallotCount: 0,
          oracleSnapshotVersion: 1,
          groupMembers: [],
          candidates: el.candidates.map((c, idx) => ({
            id: c.candidateId,
            ballotNumber: String(idx + 1).padStart(2, "0"),
            name: c.name,
            vision: c.vision ?? "",
          })),
        }));
        setElections(mapped);
        const targetId = mapped.some((m) => m.id === activeElectionId)
          ? activeElectionId
          : mapped[0].id;
        setActiveElectionId(targetId);

        const [cfg, audit] = await Promise.all([
          zkvoteApi.getElectionConfig(targetId).catch(() => null),
          zkvoteApi.getAuditPackage(targetId).catch(() => null),
        ]);
        setLiveElectionConfig(cfg);
        setLiveAuditPackage(audit);

        if (cfg || audit) {
          setElections((prev) =>
            prev.map((e) =>
              e.id === targetId
                ? {
                    ...e,
                    keyId: cfg?.keyId ?? e.keyId,
                    publicKeyJwk: cfg?.publicKey ?? e.publicKeyJwk,
                    merkleRoot:
                      cfg?.frozenMerkleRoot ??
                      cfg?.currentMerkleRoot ??
                      e.merkleRoot,
                    groupMembers: cfg?.groupMembers ?? e.groupMembers,
                    votesCastCount:
                      audit?.auditBundle?.totalBallots ??
                      audit?.relayerTransactions?.length ??
                      e.votesCastCount,
                    invalidBallotCount:
                      audit?.auditBundle?.invalidBallots ?? e.invalidBallotCount,
                    auditBundleHash:
                      audit?.auditBundle?.auditBundleHash ?? e.auditBundleHash,
                    tallyPublishedTx:
                      audit?.auditBundle?.publishedTxHash ?? e.tallyPublishedTx,
                    candidates: e.candidates.map((c) => ({
                      ...c,
                      votes:
                        audit?.auditBundle?.results?.[c.id] ?? c.votes,
                    })),
                  }
                : e
            )
          );
        }
      }
    } catch (err) {
      setBackendSyncError(
        err instanceof Error
          ? err.message
          : "Unable to reach ZKVote NestJS API."
      );
    }
  }, [activeElectionId, dataMode]);

  useEffect(() => {
    if (dataMode === "live") {
      void refreshLiveData();
    } else {
      setBackendSyncError(null);
      setLiveElectionConfig(null);
      setLiveAuditPackage(null);
    }
  }, [dataMode, activeElectionId, refreshLiveData]);

  const activeElection =
    elections.find((e) => e.id === activeElectionId) ?? elections[0];

  const nextBlock = useCallback(() => {
    let nextH = 152917;
    setValidators((prev) => {
      nextH = (prev[0]?.blockHeight ?? 152916) + 1;
      return prev.map((v) => ({ ...v, blockHeight: nextH }));
    });
    return nextH;
  }, []);

  const authenticateVoter = useCallback(
    async (externalId: string, password: string) => {
      const cleaned = externalId.trim();
      if (!cleaned) {
        return { ok: false, message: "Enter your NIM/NIK (e.g. 13521001)." };
      }

      if (dataMode === "live") {
        try {
          const res = await zkvoteApi.loginVoter(cleaned, password);
          let regStatus: RegistrationStatusResponse | null = null;
          try {
            regStatus = await zkvoteApi.getRegistrationStatus(
              res.accessToken,
              activeElection.id
            );
          } catch {
            // Optional if election doesn't exist yet
          }

          setVoterSession({
            authenticated: true,
            accessToken: res.accessToken,
            externalId: res.voter.externalId,
            fullName: res.voter.fullName,
            department: res.voter.department,
            isEligible: res.voter.isEligible,
            registrationStatus: regStatus?.status ?? "UNREGISTERED",
            registeredCommitment: regStatus?.identityCommitment ?? null,
            leafIndex: regStatus?.leafIndex ?? null,
            onChainTxHash: regStatus?.onChainTxHash ?? null,
            registeredElectionId: regStatus?.registered
              ? activeElection.id
              : undefined,
          });
          return {
            ok: true,
            message: res.voter.isEligible
              ? "Authenticated via NestJS Voter Registry (JWT issued)."
              : "Authenticated, but DPT marks this voter as ineligible.",
          };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : "Login failed.",
          };
        }
      }

      // Simulated Demo mode aligned with backend/prisma/seed.ts test records
      const seededRoster: Record<
        string,
        { fullName: string; department: string; isEligible: boolean }
      > = {
        "13521001": {
          fullName: "Ahmad Fauzan Pratama",
          department: "Teknik Informatika",
          isEligible: true,
        },
        "13521002": {
          fullName: "Siti Aisyah Putri",
          department: "Teknik Informatika",
          isEligible: true,
        },
        "13521003": {
          fullName: "Budi Santoso Wijaya",
          department: "Sistem dan Teknologi Informasi",
          isEligible: true,
        },
        "13521099": {
          fullName: "Hendra Kusuma (Cuti Akademik)",
          department: "Teknik Informatika",
          isEligible: false,
        },
      };

      if (!password.trim()) {
        return {
          ok: false,
          message: "Enter password (seeded demo default: voter123).",
        };
      }

      const match = seededRoster[cleaned] ?? {
        fullName: `Mahasiswa Terdaftar (${cleaned})`,
        department: "STEI — Teknik Informatika",
        isEligible: true,
      };

      setVoterSession((prev) => ({
        ...prev,
        authenticated: true,
        accessToken: "demo-jwt-session",
        externalId: cleaned,
        fullName: match.fullName,
        department: match.department,
        isEligible: match.isEligible,
      }));

      return {
        ok: true,
        message: match.isEligible
          ? "Eligibility verified against DPT Registry (Simulated Demo)."
          : "Voter record found, but marked ineligible (Cuti Akademik) — commitment registration blocked.",
      };
    },
    [activeElection.id, dataMode]
  );

  const logoutVoterSession = useCallback(() => {
    setVoterSession({
      authenticated: false,
      accessToken: null,
      externalId: "",
      fullName: "",
      department: "",
      isEligible: false,
      registrationStatus: "UNREGISTERED",
    });
  }, []);

  const refreshRegistrationStatus = useCallback(
    async (electionId: number) => {
      if (dataMode !== "live" || !voterSession.accessToken) return null;
      try {
        const st = await zkvoteApi.getRegistrationStatus(
          voterSession.accessToken,
          electionId
        );
        setVoterSession((prev) => ({
          ...prev,
          registrationStatus: st.status,
          registeredCommitment: st.identityCommitment ?? prev.registeredCommitment,
          leafIndex: st.leafIndex ?? prev.leafIndex,
          onChainTxHash: st.onChainTxHash ?? prev.onChainTxHash,
          registeredElectionId: st.registered ? electionId : prev.registeredElectionId,
        }));
        return st;
      } catch {
        return null;
      }
    },
    [dataMode, voterSession.accessToken]
  );

  const registerCommitment = useCallback(
    async (electionId: number, commitment: string) => {
      if (dataMode === "live") {
        if (!voterSession.accessToken) {
          return {
            ok: false,
            message: "Sign in via Voter Registry first to obtain a short-lived JWT.",
          };
        }
        try {
          await zkvoteApi.registerCommitment(
            voterSession.accessToken,
            electionId,
            commitment
          );
          const status = await refreshRegistrationStatus(electionId);
          return {
            ok: true,
            message:
              "Commitment accepted by NestJS Registry (PENDING_APPROVAL) — awaiting Eligibility Oracle on-chain sync.",
            leafIndex: status?.leafIndex ?? null,
            txHash: status?.onChainTxHash ?? null,
          };
        } catch (err) {
          return {
            ok: false,
            message:
              err instanceof Error ? err.message : "Commitment registration failed.",
          };
        }
      }

      const target = elections.find((e) => e.id === electionId);
      if (!target) {
        return { ok: false, message: "Selected election was not found." };
      }
      if (target.isGroupFrozen) {
        return {
          ok: false,
          message:
            "Merkle group root is already frozen for this election. New commitments cannot be registered.",
        };
      }
      if (
        voterSession.registrationStatus === "REGISTERED" &&
        voterSession.registeredElectionId === electionId
      ) {
        return {
          ok: false,
          message:
            "Double-registration blocked: this NIM already holds a confirmed commitment in this election.",
        };
      }

      const blockNumber = nextBlock();
      const txHash = await sha256Hex(
        `oracle:addMember:${electionId}:${commitment}:${blockNumber}`
      );
      const leafIndex = target.registeredCommitmentsCount;
      const newRootHex = await sha256Hex(
        `merkle:root:${electionId}:${commitment}:${leafIndex}`
      );
      const newRootDec = BigInt(newRootHex).toString();

      setElections((prev) =>
        prev.map((e) =>
          e.id === electionId
            ? {
                ...e,
                registeredCommitmentsCount: e.registeredCommitmentsCount + 1,
                merkleRoot: newRootDec,
                oracleSnapshotVersion: e.oracleSnapshotVersion + 1,
                groupMembers: [...e.groupMembers, commitment],
              }
            : e
        )
      );

      setVoterSession((prev) => ({
        ...prev,
        registrationStatus: "REGISTERED",
        registeredCommitment: commitment,
        leafIndex,
        onChainTxHash: txHash,
        registeredElectionId: electionId,
      }));

      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "Semaphore",
          eventName: "MemberAdded",
          txHash,
          electionId,
          summary: `Oracle added commitment ${commitment.slice(0, 12)}... at leaf #${leafIndex}`,
          actor: "Oracle 0x90E2...11D8",
        },
        ...prev,
      ]);

      return {
        ok: true,
        message:
          "Commitment validated and confirmed on Besu QBFT via Eligibility Oracle.",
        leafIndex,
        txHash,
      };
    },
    [
      dataMode,
      elections,
      nextBlock,
      refreshRegistrationStatus,
      voterSession.accessToken,
      voterSession.registeredElectionId,
      voterSession.registrationStatus,
    ]
  );

  const submitAnonymousRelayedVote = useCallback(
    async (params: {
      electionId: number;
      payload?: SubmitVotePayload;
      simulatedSummary?: {
        nullifier: string;
        ballotHash: string;
        keyId: string;
      };
      simulateTimeout?: boolean;
    }): Promise<VoteReceipt> => {
      const target =
        elections.find((e) => e.id === params.electionId) ?? activeElection;
      const nowIso = new Date().toISOString();

      if (dataMode === "live" && params.payload) {
        const res = await zkvoteApi.submitAnonymousVote(params.payload);
        const isConfirmed =
          res.status?.toUpperCase() === "CONFIRMED" || Boolean(res.blockNumber);
        const liveReceipt: VoteReceipt = {
          id: `rcpt-${Date.now()}`,
          electionId: target.id,
          electionTitle: target.title,
          nullifier: res.nullifier ?? params.payload.proof.nullifier,
          ballotHash: res.ballotHash ?? params.payload.proof.message,
          txHash: res.txHash ?? null,
          blockNumber: res.blockNumber ?? null,
          status: isConfirmed ? "confirmed_onchain" : "pending_rpc",
          relayerLogId: res.relayerLogId ?? `rel-${Date.now().toString().slice(-6)}`,
          relayerAcceptedAt: nowIso,
          confirmedAt: isConfirmed ? nowIso : null,
          voteCastEventFound: isConfirmed,
          txReceiptConfirmed: isConfirmed,
          includedInTally: false,
          merkleRootUsed: params.payload.proof.merkleTreeRoot,
          keyIdUsed: params.payload.ballot.keyId,
        };
        setReceipts((prev) => [liveReceipt, ...prev]);
        return liveReceipt;
      }

      const nullifier =
        params.simulatedSummary?.nullifier ??
        params.payload?.proof.nullifier ??
        "0";
      const ballotHash =
        params.simulatedSummary?.ballotHash ??
        params.payload?.proof.message ??
        "0x0";
      const keyIdUsed =
        params.simulatedSummary?.keyId ??
        params.payload?.ballot.keyId ??
        target.keyId;

      const duplicate = receipts.find(
        (r) =>
          r.electionId === target.id &&
          r.nullifier === nullifier &&
          (r.status === "confirmed_onchain" || r.status === "tallied_final")
      );

      const blockNumber = nextBlock();
      const txHash = await sha256Hex(
        `besu:castVote:${BESU_CHAIN_ID}:${target.id}:${nullifier}:${Date.now()}`
      );

      if (duplicate) {
        const revertedReceipt: VoteReceipt = {
          id: `rcpt-${Date.now()}`,
          electionId: target.id,
          electionTitle: target.title,
          nullifier,
          ballotHash,
          txHash,
          blockNumber,
          status: "reverted",
          relayerLogId: `rel-${Date.now().toString().slice(-6)}`,
          relayerAcceptedAt: nowIso,
          confirmedAt: nowIso,
          voteCastEventFound: false,
          txReceiptConfirmed: false,
          includedInTally: false,
          revertReason:
            "VotingContract: DoubleVotingDetected — atomic on-chain nullifier check rejected duplicate proof.",
          merkleRootUsed: target.merkleRoot ?? "0",
          keyIdUsed,
        };
        setReceipts((prev) => [revertedReceipt, ...prev]);
        return revertedReceipt;
      }

      if (params.simulateTimeout) {
        const pendingReceipt: VoteReceipt = {
          id: `rcpt-${Date.now()}`,
          electionId: target.id,
          electionTitle: target.title,
          nullifier,
          ballotHash,
          txHash,
          blockNumber: null,
          status: "pending_rpc",
          relayerLogId: `rel-${Date.now().toString().slice(-6)}`,
          relayerAcceptedAt: nowIso,
          confirmedAt: null,
          voteCastEventFound: false,
          txReceiptConfirmed: false,
          includedInTally: false,
          merkleRootUsed: target.merkleRoot ?? "0",
          keyIdUsed,
        };
        setReceipts((prev) => [pendingReceipt, ...prev]);
        return pendingReceipt;
      }

      const confirmedReceipt: VoteReceipt = {
        id: `rcpt-${Date.now()}`,
        electionId: target.id,
        electionTitle: target.title,
        nullifier,
        ballotHash,
        txHash,
        blockNumber,
        status: "confirmed_onchain",
        relayerLogId: `rel-${Date.now().toString().slice(-6)}`,
        relayerAcceptedAt: nowIso,
        confirmedAt: nowIso,
        voteCastEventFound: true,
        txReceiptConfirmed: true,
        includedInTally: false,
        merkleRootUsed: target.merkleRoot ?? "0",
        keyIdUsed,
      };

      setReceipts((prev) => [confirmedReceipt, ...prev]);
      setElections((prev) =>
        prev.map((e) =>
          e.id === target.id ? { ...e, votesCastCount: e.votesCastCount + 1 } : e
        )
      );
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "VotingContract",
          eventName: "VoteCast",
          txHash,
          electionId: target.id,
          summary: `Nullifier ${nullifier.slice(0, 12)}... accepted; encrypted BallotEnvelope emitted`,
          actor: "Relayer 0xB8a1...49C0",
        },
        ...prev,
      ]);

      return confirmedReceipt;
    },
    [activeElection, dataMode, elections, nextBlock, receipts]
  );

  const verifyReceiptRemote = useCallback(
    async (electionId: number, query: string) => {
      if (dataMode !== "live") return null;
      return zkvoteApi.verifyBallotReceipt(electionId, query);
    },
    [dataMode]
  );

  const reconcilePendingReceipt = useCallback(
    async (receiptId: string) => {
      const target = receipts.find((r) => r.id === receiptId);
      if (!target || target.status !== "pending_rpc") return;

      if (dataMode === "live") {
        const verified = await zkvoteApi.verifyBallotReceipt(
          target.electionId,
          target.txHash ?? target.nullifier
        );
        if (verified.verified) {
          setReceipts((prev) =>
            prev.map((r) =>
              r.id === receiptId
                ? {
                    ...r,
                    status: verified.includedInTally
                      ? "tallied_final"
                      : "confirmed_onchain",
                    blockNumber: verified.blockNumber ?? r.blockNumber,
                    confirmedAt: verified.confirmedAt ?? new Date().toISOString(),
                    voteCastEventFound: verified.voteCastEventFound,
                    txReceiptConfirmed: verified.txReceiptConfirmed,
                    includedInTally: verified.includedInTally,
                  }
                : r
            )
          );
        }
        return;
      }

      const blockNumber = nextBlock();
      const nowIso = new Date().toISOString();

      setReceipts((prev) =>
        prev.map((r) =>
          r.id === receiptId
            ? {
                ...r,
                status: "confirmed_onchain",
                blockNumber,
                confirmedAt: nowIso,
                voteCastEventFound: true,
                txReceiptConfirmed: true,
              }
            : r
        )
      );
      setElections((prev) =>
        prev.map((e) =>
          e.id === target.electionId
            ? { ...e, votesCastCount: e.votesCastCount + 1 }
            : e
        )
      );
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "VotingContract",
          eventName: "VoteCast",
          txHash: target.txHash ?? "0x0",
          electionId: target.electionId,
          summary: `Reconciled VoteCast for nullifier ${target.nullifier.slice(0, 12)}...`,
          actor: "Relayer 0xB8a1...49C0",
        },
        ...prev,
      ]);
    },
    [dataMode, nextBlock, receipts]
  );

  const createElection = useCallback(
    async (input: {
      title: string;
      description: string;
      startTime: string;
      endTime: string;
      candidates: { name: string; vision: string }[];
      adminApiKey?: string;
      onChainTxHash?: string;
      onChainElectionId?: number;
    }) => {
      const newId =
        input.onChainElectionId ??
        Math.max(...elections.map((e) => e.id), 0) + 1;

      if (dataMode === "live" && input.adminApiKey) {
        await zkvoteApi.syncElection(newId, input.adminApiKey, {
          title: input.title,
          description: input.description,
          status: "REGISTRATION",
          startTime: input.startTime,
          endTime: input.endTime,
          createdTxHash: input.onChainTxHash,
          candidates: input.candidates.map((c, idx) => ({
            candidateId: String(idx + 1),
            name: c.name,
            vision: c.vision,
          })),
        });
        const config = await zkvoteApi.getElectionConfig(newId);
        await refreshLiveData();
        setActiveElectionId(newId);
        return {
          id: newId,
          groupId: config.groupId ?? String(newId),
          keyId: config.keyId ?? "0x0",
        };
      }

      const blockNumber = nextBlock();
      const keyId = await sha256Hex(
        `rsa-oaep-pubkey:${newId}:${input.title}:${blockNumber}`
      );
      const txHash =
        input.onChainTxHash ??
        (await sha256Hex(`ElectionCreated:${newId}:${keyId}`));
      const initialRoot = BigInt(
        await sha256Hex(`semaphore:emptyRoot:${newId}`)
      ).toString();

      const created: ElectionRecord = {
        id: newId,
        title: input.title,
        description: input.description,
        status: "REGISTRATION",
        groupId: String(newId),
        keyId,
        publicKeyJwk: null,
        merkleRoot: initialRoot,
        merkleTreeDepth: 20,
        isGroupFrozen: false,
        startTime: input.startTime,
        endTime: input.endTime,
        eligibleVotersCount: 500,
        registeredCommitmentsCount: 0,
        votesCastCount: 0,
        invalidBallotCount: 0,
        oracleSnapshotVersion: 1,
        groupMembers: [],
        candidates: input.candidates.map((c, idx) => ({
          id: String(idx + 1),
          ballotNumber: String(idx + 1).padStart(2, "0"),
          name: c.name,
          vision: c.vision,
        })),
      };

      setElections((prev) => [created, ...prev.filter((e) => e.id !== newId)]);
      setActiveElectionId(newId);
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "ElectionManager",
          eventName: "ElectionCreated",
          txHash,
          electionId: newId,
          summary: `Created election #${newId} with RSA-OAEP keyId ${keyId.slice(0, 12)}...`,
          actor: "Admin",
        },
        ...prev,
      ]);

      return created;
    },
    [dataMode, elections, nextBlock, refreshLiveData]
  );

  const syncEligibilityOracle = useCallback(
    async (electionId: number, adminApiKey?: string) => {
      if (dataMode === "live" && adminApiKey) {
        await zkvoteApi.syncElection(electionId, adminApiKey, {});
        await refreshLiveData();
        return;
      }

      const target = elections.find((e) => e.id === electionId);
      if (!target || target.isGroupFrozen) return;
      const blockNumber = nextBlock();
      const added = Math.min(
        18,
        Math.max(
          0,
          target.eligibleVotersCount - target.registeredCommitmentsCount
        )
      );
      const newRootHex = await sha256Hex(
        `oracle:sync:${electionId}:${blockNumber}:${added}`
      );
      const newRoot = BigInt(newRootHex).toString();
      const txHash = await sha256Hex(`oracle:batch:${electionId}:${newRootHex}`);

      setElections((prev) =>
        prev.map((e) =>
          e.id === electionId
            ? {
                ...e,
                registeredCommitmentsCount:
                  e.registeredCommitmentsCount + added,
                merkleRoot: newRoot,
                oracleSnapshotVersion: e.oracleSnapshotVersion + 1,
              }
            : e
        )
      );
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "Semaphore",
          eventName: "MembersAdded",
          txHash,
          electionId,
          summary: `Oracle reconciled snapshot v${target.oracleSnapshotVersion + 1} (+${added} commitments)`,
          actor: "Oracle 0x90E2...11D8",
        },
        ...prev,
      ]);
    },
    [dataMode, elections, nextBlock, refreshLiveData]
  );

  const freezeMerkleGroup = useCallback(
    async (electionId: number, adminApiKey?: string) => {
      if (dataMode === "live" && adminApiKey) {
        await zkvoteApi.syncElection(electionId, adminApiKey, {});
        await refreshLiveData();
        return;
      }

      const target = elections.find((e) => e.id === electionId);
      if (!target || target.isGroupFrozen) return;
      const blockNumber = nextBlock();
      const txHash = await sha256Hex(
        `ElectionManager:freezeElection:${electionId}:${blockNumber}`
      );

      setElections((prev) =>
        prev.map((e) =>
          e.id === electionId
            ? { ...e, isGroupFrozen: true, status: "FROZEN" }
            : e
        )
      );
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "ElectionManager",
          eventName: "MerkleRootFrozen",
          txHash,
          electionId,
          summary: `Locked Merkle root ${(target.merkleRoot ?? "0").slice(0, 12)}... (depth ${target.merkleTreeDepth})`,
          actor: "Admin",
        },
        ...prev,
      ]);
    },
    [dataMode, elections, nextBlock, refreshLiveData]
  );

  const openElectionVoting = useCallback(
    async (electionId: number, adminApiKey?: string) => {
      if (dataMode === "live" && adminApiKey) {
        await zkvoteApi.syncElection(electionId, adminApiKey, {
          status: "VOTING",
        });
        await refreshLiveData();
        return;
      }

      const blockNumber = nextBlock();
      const txHash = await sha256Hex(
        `ElectionManager:openVotingNow:${electionId}:${blockNumber}`
      );
      setElections((prev) =>
        prev.map((e) =>
          e.id === electionId
            ? { ...e, status: "VOTING", isGroupFrozen: true }
            : e
        )
      );
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "ElectionManager",
          eventName: "VotingOpenedEarly",
          txHash,
          electionId,
          summary: `VotingContract enabled for election #${electionId}`,
          actor: "Admin",
        },
        ...prev,
      ]);
    },
    [dataMode, nextBlock, refreshLiveData]
  );

  const closeElectionVoting = useCallback(
    async (electionId: number, adminApiKey?: string) => {
      if (dataMode === "live" && adminApiKey) {
        await zkvoteApi.syncElection(electionId, adminApiKey, {
          status: "CLOSED",
        });
        await refreshLiveData();
        return;
      }

      const blockNumber = nextBlock();
      const txHash = await sha256Hex(
        `ElectionManager:closeVotingNow:${electionId}:${blockNumber}`
      );
      setElections((prev) =>
        prev.map((e) =>
          e.id === electionId ? { ...e, status: "CLOSED" } : e
        )
      );
      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "ElectionManager",
          eventName: "ElectionClosed",
          txHash,
          electionId,
          summary:
            "Voting window closed on-chain; ready for post-close RSA-OAEP ballot decryption",
          actor: "Admin",
        },
        ...prev,
      ]);
    },
    [dataMode, nextBlock, refreshLiveData]
  );

  const runTallyAndPublish = useCallback(
    async (electionId: number, adminApiKey?: string) => {
      if (dataMode === "live" && adminApiKey) {
        await zkvoteApi.executeTally(electionId, adminApiKey, {
          skipOnChainPublish: false,
        });
        await refreshLiveData();
        return;
      }

      const target = elections.find((e) => e.id === electionId);
      if (!target) return;
      const blockNumber = nextBlock();
      const auditBundleHash = await sha256Hex(
        `ResultsRegistry:auditBundle:${electionId}:${target.votesCastCount}:${blockNumber}`
      );
      const tallyPublishedTx = await sha256Hex(
        `ResultsRegistry:publishResults:${electionId}:${auditBundleHash}`
      );

      const totalCast = Math.max(
        target.votesCastCount,
        target.candidates.length * 10
      );
      const invalidCount = Math.min(3, Math.floor(totalCast * 0.005));
      const validPool = totalCast - invalidCount;

      const updatedCandidates = target.candidates.map((c, idx) => {
        if (idx === target.candidates.length - 1) {
          const prior = target.candidates
            .slice(0, idx)
            .reduce(
              (acc, _, i) => acc + Math.floor(validPool * (i === 0 ? 0.48 : 0.31)),
              0
            );
          return { ...c, votes: Math.max(0, validPool - prior) };
        }
        return {
          ...c,
          votes: Math.floor(validPool * (idx === 0 ? 0.48 : 0.31)),
        };
      });

      setElections((prev) =>
        prev.map((e) =>
          e.id === electionId
            ? {
                ...e,
                status: "FINALIZED",
                votesCastCount: totalCast,
                invalidBallotCount: invalidCount,
                auditBundleHash,
                tallyPublishedTx,
                candidates: updatedCandidates,
              }
            : e
        )
      );

      setReceipts((prev) =>
        prev.map((r) =>
          r.electionId === electionId && r.status === "confirmed_onchain"
            ? { ...r, status: "tallied_final", includedInTally: true }
            : r
        )
      );

      setEvents((prev) => [
        {
          id: `evt-${Date.now()}`,
          blockNumber,
          timestamp: new Date().toLocaleTimeString("en-GB", { hour12: false }),
          contract: "ResultsRegistry",
          eventName: "ResultsPublished",
          txHash: tallyPublishedTx,
          electionId,
          summary: `Published ${validPool} valid + ${invalidCount} invalid ballots; markTallied() executed`,
          actor: "TallyRole",
        },
        ...prev,
      ]);
    },
    [dataMode, elections, nextBlock, refreshLiveData]
  );

  return (
    <ZKVoteContext.Provider
      value={{
        elections,
        activeElectionId,
        activeElection,
        liveElectionConfig,
        liveAuditPackage,
        backendSyncError,
        setActiveElectionId,
        refreshLiveData,
        // Live mode shows only what really happened: no sample receipts, events, or nodes.
        receipts:
          dataMode === "live"
            ? receipts.filter((r) => !INITIAL_RECEIPTS.some((s) => s.id === r.id))
            : receipts,
        events: dataMode === "live" ? liveEvents : events,
        validators: dataMode === "live" ? liveValidators : validators,
        dataMode,
        setDataMode,
        voterSession,
        rawVault,
        storedCommitment,
        refreshVaultFromStorage,
        authenticateVoter,
        logoutVoterSession,
        registerCommitment,
        refreshRegistrationStatus,
        submitAnonymousRelayedVote,
        verifyReceiptRemote,
        reconcilePendingReceipt,
        createElection,
        syncEligibilityOracle,
        freezeMerkleGroup,
        openElectionVoting,
        closeElectionVoting,
        runTallyAndPublish,
      }}
    >
      {children}
    </ZKVoteContext.Provider>
  );
}

export function useZKVote() {
  const ctx = useContext(ZKVoteContext);
  if (!ctx) {
    throw new Error("useZKVote must be used inside ZKVoteProvider");
  }
  return ctx;
}
