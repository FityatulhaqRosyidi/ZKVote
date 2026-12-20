"use client";

import React, { useEffect, useState } from "react";
import {
  Shield,
  Plus,
  RefreshCw,
  Lock,
  Play,
  Square,
  Scale,
  AlertTriangle,
  CheckCircle2,
  Wallet,
  KeyRound,
} from "lucide-react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { zkvoteApi } from "@/lib/api/client";
import { useZKVote } from "@/lib/store/zkvote-store";
import { StatusBadge } from "@/components/shell";
import {
  BESU_CHAIN_ID,
  CONTRACT_ADDRESSES,
  ELECTION_MANAGER_ABI,
  SEMAPHORE_ABI,
} from "@/lib/blockchain/config";
import { truncateHash } from "@/lib/crypto/helpers";

export default function AdminConsolePage() {
  const {
    activeElection,
    createElection,
    syncEligibilityOracle,
    freezeMerkleGroup,
    openElectionVoting,
    closeElectionVoting,
    runTallyAndPublish,
    dataMode,
  } = useZKVote();

  const { address, isConnected, chainId } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: BESU_CHAIN_ID });

  // The backend reads the chain right after this returns, so wait until the tx is in a block.
  const sendTx = async (params: Parameters<typeof writeContractAsync>[0]) => {
    if (!publicClient) throw new Error("Besu RPC client is not available.");
    const hash = await writeContractAsync(params);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`Transaction ${hash} reverted on-chain.`);
    }
    return hash;
  };

  const [adminApiKey, setAdminApiKey] = useState("zkvote-admin-secret-key");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("Komisi Pemilihan Umum Mahasiswa");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");

  // Default window: starts now, ends in 24 hours (inputs are interpreted as WIB, UTC+7).
  useEffect(() => {
    const wib = (ms: number) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 16);
    setStartTime(wib(Date.now()));
    setEndTime(wib(Date.now() + 24 * 3_600_000));
  }, []);
  const [candidatesText, setCandidatesText] = useState(
    "Paslon 01 — Rina Kartika | Open lab scheduling & transparent student budget\nPaslon 02 — Budi Santoso | Expanded research micro-grants & mentorship"
  );
  const [createStatus, setCreateStatus] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingDangerAction, setPendingDangerAction] = useState<
    "freeze" | "close" | "tally" | null
  >(null);

  const canExecuteAdmin =
    dataMode === "simulated" || (isConnected && chainId === BESU_CHAIN_ID);

  const handleCreateElection = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateStatus(null);
    setCreateError(null);

    if (!title.trim()) {
      setCreateError("Enter an election title before deploying.");
      return;
    }

    const parsedCandidates = candidatesText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name = "Candidate", vision = ""] = line
          .split("|")
          .map((s) => s.trim());
        return { name, vision };
      });

    if (parsedCandidates.length < 2) {
      setCreateError(
        "Provide at least 2 candidates (one per line: Name | Vision)."
      );
      return;
    }

    const startMs = new Date(`${startTime}:00+07:00`).getTime();
    const endMs = new Date(`${endTime}:00+07:00`).getTime();
    if (!(endMs > startMs && endMs > Date.now())) {
      setCreateError("End time must be in the future and after the start time.");
      return;
    }

    setBusyAction("create");
    try {
      let onChainTxHash: string | undefined;

      let onChainElectionId: number | undefined;

      if (dataMode === "live") {
        if (!publicClient) throw new Error("Besu RPC client is not available.");
        onChainElectionId = Number(
          await publicClient.readContract({
            address: CONTRACT_ADDRESSES.electionManager,
            abi: ELECTION_MANAGER_ABI,
            functionName: "nextElectionId",
          })
        );
        // createElection() will create this Semaphore group. The oracle stops serving an
        // election if the backend reports a different group, even for a moment.
        const groupId = await publicClient.readContract({
          address: CONTRACT_ADDRESSES.semaphore,
          abi: SEMAPHORE_ABI,
          functionName: "groupCounter",
        });
        // The backend creates this election's RSA key, so it must exist before createElection().
        await zkvoteApi.syncElection(onChainElectionId, adminApiKey, {
          title: title.trim(),
          description: description.trim() || "Election Committee",
          status: "REGISTRATION",
          semaphoreGroupId: String(groupId),
          startTime: new Date(startMs).toISOString(),
          endTime: new Date(endMs).toISOString(),
          candidates: parsedCandidates.map((c, idx) => ({
            candidateId: String(idx + 1),
            name: c.name,
            vision: c.vision,
          })),
        });
        const { keyId } = await zkvoteApi.getElectionConfig(onChainElectionId);

        const startSec = BigInt(
          Math.floor(new Date(`${startTime}:00+07:00`).getTime() / 1000)
        );
        const endSec = BigInt(
          Math.floor(new Date(`${endTime}:00+07:00`).getTime() / 1000)
        );
        const candidateIds = parsedCandidates.map((_, idx) => BigInt(idx + 1));

        onChainTxHash = await sendTx({
          address: CONTRACT_ADDRESSES.electionManager,
          abi: ELECTION_MANAGER_ABI,
          functionName: "createElection",
          args: [
            title.trim(),
            keyId as `0x${string}`,
            candidateIds,
            startSec,
            endSec,
          ],
        });
      }

      const created = await createElection({
        title: title.trim(),
        description: description.trim() || "Election Committee",
        startTime: `${startTime}:00+07:00`,
        endTime: `${endTime}:00+07:00`,
        candidates: parsedCandidates,
        adminApiKey,
        onChainTxHash,
        onChainElectionId,
      });

      setTitle("");
      setCreateStatus(
        `Election #${created.id} initialized on ElectionManager with Group #${created.groupId} and RSA-OAEP keyId ${truncateHash(created.keyId, 10, 6)}.`
      );
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Failed to create election."
      );
    } finally {
      setBusyAction(null);
    }
  };

  const runLifecycleAction = async (
    key: string,
    fn: () => Promise<void>,
    successMsg: string
  ) => {
    setBusyAction(key);
    setActionNotice(null);
    setActionError(null);
    try {
      await fn();
      setActionNotice(successMsg);
      setPendingDangerAction(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "On-chain / API transition failed."
      );
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--color-ink)] sm:text-2xl">
            Election Administrator Console
          </h1>
          <p className="mt-1 max-w-[72ch] text-sm text-[var(--color-ink-secondary)]">
            Deploy elections on{" "}
            <code className="font-mono text-xs">ElectionManager.sol</code> via
            MetaMask, sync metadata and RSA-OAEP keys via{" "}
            <code className="font-mono text-xs">POST /api/elections/:id/sync</code>,
            and trigger guarded lifecycle &amp; tally transitions.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3 py-1.5 text-xs">
          <Wallet className="h-3.5 w-3.5 text-[var(--color-cobalt)]" />
          {isConnected && address ? (
            <span className="font-mono text-[var(--color-ink)]">
              Admin Signer: {truncateHash(address, 8, 6)}
            </span>
          ) : (
            <span className="text-[var(--color-ink-secondary)]">
              Simulated Admin Role (Connect MetaMask for Live Besu)
            </span>
          )}
        </div>
      </div>

      {!canExecuteAdmin && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] px-4 py-3 text-xs text-[var(--color-vermilion)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Live API &amp; Besu mode requires MetaMask connected to Chain ID{" "}
            <strong className="font-mono">{BESU_CHAIN_ID}</strong> with an
            authorized <code className="font-mono">ADMIN_ROLE</code> wallet.
          </span>
        </div>
      )}

      {dataMode === "live" && (
        <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)] p-4">
          <label
            htmlFor="admin-api-key"
            className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-ink-secondary)]"
          >
            <KeyRound className="h-3.5 w-3.5 text-[var(--color-cobalt)]" />
            Backend Admin API Key (<code className="font-mono">x-admin-api-key</code>, kept in memory only)
          </label>
          <input
            id="admin-api-key"
            type="password"
            value={adminApiKey}
            onChange={(e) => setAdminApiKey(e.target.value)}
            className="mt-1.5 w-full max-w-md rounded-sm border border-[var(--color-seam-strong)] px-3 py-1.5 font-mono text-xs"
          />
        </section>
      )}

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-seam)] px-5 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <Shield className="h-4 w-4 text-[var(--color-cobalt)]" />
            <h2 className="text-base font-semibold text-[var(--color-ink)]">
              Lifecycle Control — Election #{activeElection.id}:{" "}
              {activeElection.title}
            </h2>
          </div>
          <StatusBadge status={activeElection.status} />
        </div>

        <div className="space-y-5 p-5">
          <dl className="grid grid-cols-1 gap-3 border-b border-[var(--color-seam)] pb-5 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-[var(--color-ink-muted)]">Effective Status</dt>
              <dd className="mt-0.5 font-mono font-semibold text-[var(--color-ink)]">
                {activeElection.status}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--color-ink-muted)]">Oracle Commitments</dt>
              <dd className="mt-0.5 font-mono font-semibold text-[var(--color-ink)] tabular-nums">
                {activeElection.registeredCommitmentsCount.toLocaleString()} /{" "}
                {activeElection.eligibleVotersCount.toLocaleString()}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--color-ink-muted)]">Merkle Root</dt>
              <dd className="mt-0.5 font-mono text-[var(--color-ink)]">
                {activeElection.merkleRoot
                  ? truncateHash(activeElection.merkleRoot, 10, 8)
                  : "Unset"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--color-ink-muted)]">RSA-OAEP Key ID</dt>
              <dd className="mt-0.5 font-mono text-[var(--color-ink)]">
                {truncateHash(activeElection.keyId, 10, 8)}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={
                !canExecuteAdmin || busyAction !== null
              }
              onClick={() =>
                runLifecycleAction(
                  "sync",
                  () => syncEligibilityOracle(activeElection.id, adminApiKey),
                  "Synchronized election metadata & Eligibility Oracle commitments."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${busyAction === "sync" ? "animate-spin" : ""}`}
              />
              Sync Backend &amp; Oracle
            </button>

            <button
              type="button"
              disabled={
                !canExecuteAdmin ||
                activeElection.status !== "FROZEN" ||
                busyAction !== null
              }
              onClick={() =>
                runLifecycleAction(
                  "open",
                  async () => {
                    if (dataMode === "live") {
                      await sendTx({
                        address: CONTRACT_ADDRESSES.electionManager,
                        abi: ELECTION_MANAGER_ABI,
                        functionName: "openVotingNow",
                        args: [BigInt(activeElection.id)],
                      });
                    }
                    await openElectionVoting(activeElection.id, adminApiKey);
                  },
                  "openVotingNow() executed. Anonymous Voting Booth is now live."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-sm bg-[var(--color-cobalt)] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              Open Voting Now
            </button>
          </div>

          {actionNotice && (
            <div className="flex items-center gap-2 rounded-sm border border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-emerald)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{actionNotice}</span>
            </div>
          )}

          {actionError && (
            <div className="flex items-center gap-2 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-vermilion)]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          )}

          {/* Deliberately Isolated Irreversible Transitions */}
          <div className="mt-8 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)]/45 p-4">
            <div className="flex items-center gap-2 text-xs font-bold text-[var(--color-vermilion)]">
              <AlertTriangle className="h-4 w-4" />
              Irreversible On-Chain Transitions (Confirmation Required)
            </div>
            <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
              Calls <code className="font-mono">ElectionManager.freezeElection()</code>,{" "}
              <code className="font-mono">closeVotingNow()</code>, or{" "}
              <code className="font-mono">POST /api/tally/:id/execute</code>{" "}
              (individual RSA-OAEP decryption + <code className="font-mono">ResultsRegistry.publishResults()</code>).
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={
                  !canExecuteAdmin ||
                  activeElection.isGroupFrozen ||
                  busyAction !== null
                }
                onClick={() => setPendingDangerAction("freeze")}
                className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--color-vermilion)] hover:bg-[var(--color-vermilion-tint)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Lock className="h-3.5 w-3.5" />
                Freeze Merkle Group Root
              </button>

              <button
                type="button"
                disabled={
                  !canExecuteAdmin ||
                  activeElection.status !== "VOTING" ||
                  busyAction !== null
                }
                onClick={() => setPendingDangerAction("close")}
                className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--color-vermilion)] hover:bg-[var(--color-vermilion-tint)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Square className="h-3.5 w-3.5" />
                Close Voting Window
              </button>

              <button
                type="button"
                disabled={
                  !canExecuteAdmin ||
                  activeElection.status !== "CLOSED" ||
                  busyAction !== null
                }
                onClick={() => setPendingDangerAction("tally")}
                className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--color-vermilion)] hover:bg-[var(--color-vermilion-tint)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Scale className="h-3.5 w-3.5" />
                Decrypt Tally &amp; Publish to ResultsRegistry
              </button>
            </div>

            {pendingDangerAction && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-vermilion-border)] pt-3.5 text-xs">
                <span className="font-semibold text-[var(--color-vermilion)]">
                  {pendingDangerAction === "freeze"
                    ? `Confirm freezeElection(${activeElection.id})? Registration closes permanently.`
                    : pendingDangerAction === "close"
                      ? `Confirm closeVotingNow(${activeElection.id})? No more castVote() calls will succeed.`
                      : `Confirm individual RSA-OAEP decryption and immutable ResultsRegistry.publishResults()?`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => {
                      if (pendingDangerAction === "freeze") {
                        void runLifecycleAction(
                          "freeze",
                          async () => {
                            if (dataMode === "live") {
                              await sendTx({
                                address: CONTRACT_ADDRESSES.electionManager,
                                abi: ELECTION_MANAGER_ABI,
                                functionName: "freezeElection",
                                args: [BigInt(activeElection.id)],
                              });
                            }
                            await freezeMerkleGroup(
                              activeElection.id,
                              adminApiKey
                            );
                          },
                          "Merkle root frozen via freezeElection()."
                        );
                      } else if (pendingDangerAction === "close") {
                        void runLifecycleAction(
                          "close",
                          async () => {
                            if (dataMode === "live") {
                              await sendTx({
                                address: CONTRACT_ADDRESSES.electionManager,
                                abi: ELECTION_MANAGER_ABI,
                                functionName: "closeVotingNow",
                                args: [BigInt(activeElection.id)],
                              });
                            }
                            await closeElectionVoting(
                              activeElection.id,
                              adminApiKey
                            );
                          },
                          "Voting window closed via closeVotingNow()."
                        );
                      } else {
                        void runLifecycleAction(
                          "tally",
                          () =>
                            runTallyAndPublish(activeElection.id, adminApiKey),
                          "Ballots decrypted individually and final tally + auditHash published to ResultsRegistry."
                        );
                      }
                    }}
                    className="rounded-sm bg-[var(--color-vermilion)] px-3.5 py-1.5 font-semibold text-white hover:bg-[#921d1a]"
                  >
                    Confirm &amp; Execute
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDangerAction(null)}
                    className="rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3 py-1.5 font-medium text-[var(--color-ink)]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            Create New Election (ElectionManager.createElection + Backend Sync)
          </h2>
        </div>

        <form onSubmit={handleCreateElection} className="space-y-4 p-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="new-el-title"
                className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                Election Title
              </label>
              <input
                id="new-el-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Pemilihan Ketua Senat Fakultas 2026"
                className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="new-el-desc"
                className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                Description / Committee
              </label>
              <input
                id="new-el-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="new-el-start"
                className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                Voting Start Time (WIB)
              </label>
              <input
                id="new-el-start"
                type="datetime-local"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 font-mono text-xs"
              />
            </div>

            <div>
              <label
                htmlFor="new-el-end"
                className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                Voting End Time (WIB)
              </label>
              <input
                id="new-el-end"
                type="datetime-local"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 font-mono text-xs"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="new-el-candidates"
              className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
            >
              Candidates Slate (one per line:{" "}
              <span className="font-mono">Name | Vision</span>)
            </label>
            <textarea
              id="new-el-candidates"
              rows={3}
              value={candidatesText}
              onChange={(e) => setCandidatesText(e.target.value)}
              className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 font-mono text-xs leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-[var(--color-ink-muted)]">
              Calls <code className="font-mono">createElection(title, keyId, candidateIds, startTime, endTime)</code>{" "}
              and syncs candidates to NestJS.
            </span>
            <button
              type="submit"
              disabled={!canExecuteAdmin || busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {busyAction === "create"
                ? "Deploying Election..."
                : "Create Election & Sync"}
            </button>
          </div>

          {createStatus && (
            <p className="text-xs font-medium text-[var(--color-emerald)]">
              {createStatus}
            </p>
          )}
          {createError && (
            <p className="text-xs font-medium text-[var(--color-vermilion)]">
              {createError}
            </p>
          )}
        </form>
      </section>
    </div>
  );
}
