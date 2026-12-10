"use client";

import React, { useState } from "react";
import Link from "next/link";
import type { Identity } from "@semaphore-protocol/core";
import {
  Lock,
  ShieldCheck,
  KeyRound,
  Cpu,
  Send,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  EyeOff,
  FileCheck2,
  LogOut,
} from "lucide-react";
import { useZKVote, VoteReceipt } from "@/lib/store/zkvote-store";
import { BESU_CHAIN_ID, CONTRACT_ADDRESSES } from "@/lib/blockchain/config";
import { buildElectionGroup } from "@/lib/semaphore/group";
import { createVoteSubmission } from "@/lib/semaphore/prover";
import {
  buildSimulatedCanonicalBallot,
  createIdentity,
  getCommitment,
  loadIdentity,
  truncateHash,
} from "@/lib/crypto/helpers";
import { NullifierSealMatrix, VerificationLadder } from "@/components/nullifier-seal";

type ProofStage =
  | "idle"
  | "encrypting"
  | "proving"
  | "relaying"
  | "done"
  | "error";

export default function AnonymousVotingPage() {
  const {
    elections,
    activeElection,
    liveElectionConfig,
    setActiveElectionId,
    voterSession,
    logoutVoterSession,
    rawVault,
    dataMode,
    submitAnonymousRelayedVote,
  } = useZKVote();

  const [unlockPassphrase, setUnlockPassphrase] = useState("");
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [identityCommitment, setIdentityCommitment] = useState<string | null>(
    null
  );
  const [identityError, setIdentityError] = useState<string | null>(null);

  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(
    null
  );
  const [confirmFinalChoice, setConfirmFinalChoice] = useState(false);
  const [simulateTimeout, setSimulateTimeout] = useState(false);

  const [stage, setStage] = useState<ProofStage>("idle");
  const [stageError, setStageError] = useState<string | null>(null);
  const [proofSummary, setProofSummary] = useState<{
    ballotHash: string;
    nullifier: string;
    message: string;
  } | null>(null);
  const [submittedReceipt, setSubmittedReceipt] = useState<VoteReceipt | null>(
    null
  );

  const liveVotingElection = elections.find((e) => e.status === "VOTING");
  const isVotingOpen = activeElection.status === "VOTING";

  const handleUnlockVault = async (e: React.FormEvent) => {
    e.preventDefault();
    setIdentityError(null);
    if (!rawVault) {
      setIdentityError("No encrypted Semaphore vault found in this browser.");
      return;
    }
    try {
      const id = await loadIdentity(unlockPassphrase);
      setIdentity(id);
      setIdentityCommitment(getCommitment(id));
      setUnlockPassphrase("");
    } catch (err) {
      setIdentityError(
        err instanceof Error
          ? err.message
          : "Passphrase failed to decrypt local Semaphore vault."
      );
    }
  };

  const handleLoadDemoIdentity = () => {
    setIdentityError(null);
    const demoId = createIdentity();
    setIdentity(demoId);
    setIdentityCommitment(getCommitment(demoId));
  };

  const handleCastEncryptedVote = async () => {
    if (!identity || !identityCommitment || !selectedCandidateId) return;
    setStageError(null);
    setSubmittedReceipt(null);
    setStage("encrypting");

    try {
      if (dataMode === "live") {
        if (
          !liveElectionConfig ||
          !liveElectionConfig.publicKey ||
          !liveElectionConfig.frozenMerkleRoot
        ) {
          throw new Error(
            "Live election config (publicKey / frozenMerkleRoot / groupMembers) is not loaded from /api/elections/:id/config."
          );
        }

        const group = buildElectionGroup(liveElectionConfig.groupMembers);
        setStage("proving");

        // Canonical repo prover (frontend/lib/semaphore/prover.ts — untouched!)
        const { ballot, proof } = await createVoteSubmission(
          identity,
          group,
          liveElectionConfig.frozenMerkleRoot,
          {
            electionId: String(liveElectionConfig.electionId),
            chainId: liveElectionConfig.chainId,
            votingContract: liveElectionConfig.votingContract,
          },
          selectedCandidateId,
          liveElectionConfig.publicKey
        );

        setProofSummary({
          ballotHash: ballot.ciphertext.slice(0, 66),
          nullifier: String(proof.nullifier),
          message: String(proof.message),
        });

        setStage("relaying");
        const receipt = await submitAnonymousRelayedVote({
          electionId: liveElectionConfig.electionId,
          payload: {
            electionId: liveElectionConfig.electionId,
            ballot,
            proof: {
              merkleTreeDepth: proof.merkleTreeDepth,
              merkleTreeRoot: String(proof.merkleTreeRoot),
              nullifier: String(proof.nullifier),
              message: String(proof.message),
              scope: String(proof.scope),
              points: proof.points.map(String) as [
                string,
                string,
                string,
                string,
                string,
                string,
                string,
                string,
              ],
            },
          },
        });
        setSubmittedReceipt(receipt);
        setStage("done");
        return;
      }

      // Simulated Demo mode still runs canonical encryptBallot() + electionScope() + ballotMessage()
      await new Promise((r) => setTimeout(r, 320));
      setStage("proving");

      const canonical = await buildSimulatedCanonicalBallot({
        electionId: activeElection.id,
        chainId: BESU_CHAIN_ID,
        votingContract: CONTRACT_ADDRESSES.votingContract,
        merkleRoot: activeElection.merkleRoot ?? "0",
        candidateId: selectedCandidateId,
        identityCommitment,
        publicKeyJwk: activeElection.publicKeyJwk,
      });

      await new Promise((r) => setTimeout(r, 420));
      setProofSummary({
        ballotHash: canonical.ballotHash,
        nullifier: canonical.nullifier,
        message: canonical.message,
      });

      setStage("relaying");
      await new Promise((r) => setTimeout(r, 360));

      const receipt = await submitAnonymousRelayedVote({
        electionId: activeElection.id,
        simulatedSummary: {
          nullifier: canonical.nullifier,
          ballotHash: canonical.ballotHash,
          keyId: canonical.keyId,
        },
        simulateTimeout,
      });

      setSubmittedReceipt(receipt);
      setStage("done");
    } catch (err) {
      setStage("error");
      setStageError(
        err instanceof Error
          ? err.message
          : "Proof generation or relayer submission failed."
      );
    }
  };

  const selectedCandidate = activeElection.candidates.find(
    (c) => c.id === selectedCandidateId
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--color-ink)] sm:text-2xl">
            Anonymous Voting Booth
          </h1>
          <p className="mt-1 max-w-[70ch] text-sm text-[var(--color-ink-secondary)]">
            Encrypt your ballot with RSA-OAEP + AES-GCM and generate a Semaphore v4
            membership proof strictly inside your browser via{" "}
            <code className="font-mono text-xs">createVoteSubmission()</code>. No JWT,
            secret, or plaintext choice is sent to the relayer.
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] px-3 py-1.5 text-xs font-semibold text-[var(--color-cobalt)]">
          <EyeOff className="h-3.5 w-3.5" />
          Anonymous Relayer Path (No JWT Sent)
        </div>
      </div>

      {voterSession.authenticated && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] px-4 py-3 text-xs text-[var(--color-amber)]"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <strong className="font-semibold">
                Registration session still active (NIM {voterSession.externalId}).
              </strong>{" "}
              Per CR-05 privacy guidance, clear your identified registration JWT
              before casting an anonymous ballot.
            </span>
          </div>
          <button
            type="button"
            onClick={logoutVoterSession}
            className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-surface)] px-3 py-1.5 font-semibold text-[var(--color-amber)] hover:bg-[#faebd1]"
          >
            <LogOut className="h-3.5 w-3.5" />
            Clear Registration Session
          </button>
        </div>
      )}

      {!isVotingOpen && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] px-4 py-3 text-sm text-[var(--color-amber)]">
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Election <strong>#{activeElection.id}</strong> is currently{" "}
              <strong>{activeElection.status}</strong>. VotingContract only accepts
              proofs while an election is live with a frozen Merkle root.
            </span>
          </div>
          {liveVotingElection && (
            <button
              type="button"
              onClick={() => setActiveElectionId(liveVotingElection.id)}
              className="rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-amber)] hover:bg-[#faebd1]"
            >
              Switch to #{liveVotingElection.id} (Live Voting)
            </button>
          )}
        </div>
      )}

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3">
          <h2 className="text-sm font-semibold text-[var(--color-ink)]">
            Verified On-Chain Election Parameters (Election #{activeElection.id})
          </h2>
          <span className="font-mono text-xs text-[var(--color-ink-muted)]">
            Chain ID {BESU_CHAIN_ID} · Group #{activeElection.groupId}
          </span>
        </div>
        <dl className="grid grid-cols-1 divide-y divide-[var(--color-seam)] text-xs md:grid-cols-3 md:divide-x md:divide-y-0">
          <div className="px-5 py-3">
            <dt className="text-[var(--color-ink-muted)]">Frozen Merkle Root</dt>
            <dd className="mt-1 font-mono text-[var(--color-ink)]">
              {activeElection.merkleRoot
                ? truncateHash(activeElection.merkleRoot, 14, 10)
                : "Not frozen"}
            </dd>
          </div>
          <div className="px-5 py-3">
            <dt className="text-[var(--color-ink-muted)]">
              RSA-OAEP Public Key ID
            </dt>
            <dd className="mt-1 font-mono text-[var(--color-ink)]">
              {truncateHash(activeElection.keyId, 14, 10)}
            </dd>
          </div>
          <div className="px-5 py-3">
            <dt className="text-[var(--color-ink-muted)]">Tree Depth &amp; Members</dt>
            <dd className="mt-1 font-mono text-[var(--color-ink)] tabular-nums">
              depth={activeElection.merkleTreeDepth} ·{" "}
              {activeElection.registeredCommitmentsCount.toLocaleString()} leaves
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
              <h2 className="text-base font-semibold text-[var(--color-ink)]">
                1. Load Local Semaphore v4 Identity
              </h2>
              {identity && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-emerald)]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Unlocked in Memory
                </span>
              )}
            </div>

            <div className="space-y-3 p-5">
              {identity && identityCommitment ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] px-3.5 py-3 text-xs text-[var(--color-emerald)]">
                  <div>
                    <div className="font-semibold">
                      Semaphore secret ready for client-side Groth16 proof generation
                    </div>
                    <div className="mt-0.5 font-mono">
                      Commitment: {truncateHash(identityCommitment, 14, 10)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIdentity(null);
                      setIdentityCommitment(null);
                      setProofSummary(null);
                      setSubmittedReceipt(null);
                      setStage("idle");
                    }}
                    className="rounded-sm border border-[var(--color-emerald-border)] bg-[var(--color-surface)] px-2.5 py-1 font-semibold text-[var(--color-emerald)]"
                  >
                    Lock Identity
                  </button>
                </div>
              ) : (
                <>
                  {rawVault ? (
                    <form
                      onSubmit={handleUnlockVault}
                      className="flex flex-col gap-2.5 sm:flex-row sm:items-end"
                    >
                      <div className="flex-1">
                        <label
                          htmlFor="vote-vault-pass"
                          className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                        >
                          Local Vault Passphrase (12+ characters)
                        </label>
                        <input
                          id="vote-vault-pass"
                          type="password"
                          value={unlockPassphrase}
                          onChange={(e) => setUnlockPassphrase(e.target.value)}
                          placeholder="Decrypt evoting:semaphore-identity:v1"
                          className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 text-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        className="inline-flex items-center justify-center gap-1.5 rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--color-cobalt-hover)]"
                      >
                        <KeyRound className="h-4 w-4" />
                        Unlock
                      </button>
                    </form>
                  ) : (
                    <p className="text-xs text-[var(--color-ink-secondary)]">
                      No encrypted vault is saved in this browser yet. Register in{" "}
                      <Link
                        href="/elections"
                        className="font-semibold text-[var(--color-cobalt)] underline"
                      >
                        Voter Registration
                      </Link>{" "}
                      or load a simulated Semaphore v4 identity below to test the
                      voting booth.
                    </p>
                  )}

                  {dataMode === "simulated" && (
                    <div className="flex items-center justify-between border-t border-[var(--color-seam)] pt-3">
                      <span className="text-xs text-[var(--color-ink-muted)]">
                        Simulated Demo helper (uses real Semaphore Identity):
                      </span>
                      <button
                        type="button"
                        onClick={handleLoadDemoIdentity}
                        className="rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--color-ink)] hover:bg-[#e4eaf1]"
                      >
                        Load Simulated Eligible Identity
                      </button>
                    </div>
                  )}
                </>
              )}

              {identityError && (
                <p className="text-xs font-medium text-[var(--color-vermilion)]">
                  {identityError}
                </p>
              )}
            </div>
          </section>

          <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
            <div className="border-b border-[var(--color-seam)] px-5 py-3.5">
              <h2 className="text-base font-semibold text-[var(--color-ink)]">
                2. Select Official Ballot Option
              </h2>
            </div>

            <fieldset
              className="divide-y divide-[var(--color-seam)]"
              disabled={!isVotingOpen}
            >
              <legend className="sr-only">
                Candidates for {activeElection.title}
              </legend>
              {activeElection.candidates.map((cand) => {
                const checked = selectedCandidateId === cand.id;
                return (
                  <label
                    key={cand.id}
                    className={`flex cursor-pointer items-start gap-4 px-5 py-4 transition-colors duration-150 ${
                      checked
                        ? "bg-[var(--color-cobalt-tint)]"
                        : "hover:bg-[var(--color-surface-subtle)]/70"
                    } ${!isVotingOpen ? "cursor-not-allowed opacity-60" : ""}`}
                  >
                    <input
                      type="radio"
                      name="ballot-candidate"
                      value={cand.id}
                      checked={checked}
                      onChange={() => {
                        setSelectedCandidateId(cand.id);
                        setConfirmFinalChoice(false);
                      }}
                      className="mt-1 h-4 w-4 accent-[var(--color-cobalt)]"
                    />
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] font-mono text-sm font-bold text-[var(--color-ink)] tabular-nums">
                      {cand.ballotNumber}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-[var(--color-ink)]">
                        {cand.name}
                      </div>
                      {cand.vision && (
                        <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
                          {cand.vision}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </fieldset>
          </section>
        </div>

        <div className="space-y-6 lg:col-span-5">
          <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
            <div className="border-b border-[var(--color-seam)] px-5 py-3.5">
              <h2 className="text-base font-semibold text-[var(--color-ink)]">
                3. Encrypt, Prove &amp; Relay Ballot
              </h2>
            </div>

            <div className="space-y-4 p-5">
              <div className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface-subtle)] p-3.5 text-xs">
                <div className="font-semibold text-[var(--color-ink)]">
                  Selected Choice (Browser Memory Only)
                </div>
                <div className="mt-1 text-sm font-bold text-[var(--color-cobalt)]">
                  {selectedCandidate
                    ? `#${selectedCandidate.ballotNumber} — ${selectedCandidate.name}`
                    : "No candidate selected"}
                </div>
                <p className="mt-1.5 text-[var(--color-ink-secondary)]">
                  Encrypted locally via <code className="font-mono">encryptBallot()</code>{" "}
                  (RSA-OAEP + AES-256-GCM + ballotAAD). One unique Semaphore nullifier
                  prevents double voting on-chain.
                </p>
              </div>

              <label className="flex items-start gap-2.5 text-xs text-[var(--color-ink)]">
                <input
                  type="checkbox"
                  checked={confirmFinalChoice}
                  onChange={(e) => setConfirmFinalChoice(e.target.checked)}
                  disabled={!selectedCandidate || !identity || !isVotingOpen}
                  className="mt-0.5 h-4 w-4 accent-[var(--color-cobalt)]"
                />
                <span>
                  I understand my vote is final once its Semaphore nullifier is
                  recorded by <code className="font-mono">VotingContract.sol</code>.
                </span>
              </label>

              {dataMode === "simulated" && (
                <label className="flex items-start gap-2.5 rounded-sm border border-[var(--color-seam)] px-3 py-2 text-xs text-[var(--color-ink-secondary)]">
                  <input
                    type="checkbox"
                    checked={simulateTimeout}
                    onChange={(e) => setSimulateTimeout(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-[var(--color-amber)]"
                  />
                  <span>
                    Simulate Besu RPC receipt timeout (test FE-07 pending
                    reconciliation without double voting)
                  </span>
                </label>
              )}

              <button
                type="button"
                disabled={
                  !isVotingOpen ||
                  !identity ||
                  !selectedCandidate ||
                  !confirmFinalChoice ||
                  stage === "encrypting" ||
                  stage === "proving" ||
                  stage === "relaying"
                }
                onClick={handleCastEncryptedVote}
                className="flex w-full items-center justify-center gap-2 rounded-sm bg-[var(--color-cobalt)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-cobalt-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {stage === "encrypting" ||
                stage === "proving" ||
                stage === "relaying" ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                {stage === "encrypting"
                  ? "Encrypting Ballot (RSA-OAEP + AES-GCM)..."
                  : stage === "proving"
                    ? "Generating Semaphore v4 ZK Proof..."
                    : stage === "relaying"
                      ? "Relaying Anonymous Proof to /api/relayer/vote..."
                      : "Encrypt & Submit Anonymous Vote"}
              </button>

              <ol className="space-y-1.5 border-t border-[var(--color-seam)] pt-4 text-xs">
                {[
                  {
                    id: "encrypting",
                    label: "Client-side RSA-OAEP + AES-256-GCM ballot encryption",
                    done:
                      stage === "proving" ||
                      stage === "relaying" ||
                      stage === "done",
                    active: stage === "encrypting",
                  },
                  {
                    id: "proving",
                    label: "Semaphore v4 Merkle membership & nullifier Groth16 proof",
                    done: stage === "relaying" || stage === "done",
                    active: stage === "proving",
                  },
                  {
                    id: "relaying",
                    label: "Anonymous POST /api/relayer/vote to Besu QBFT",
                    done: stage === "done",
                    active: stage === "relaying",
                  },
                ].map((step) => (
                  <li
                    key={step.id}
                    className={`flex items-center gap-2 ${
                      step.done
                        ? "font-medium text-[var(--color-emerald)]"
                        : step.active
                          ? "font-semibold text-[var(--color-cobalt)]"
                          : "text-[var(--color-ink-muted)]"
                    }`}
                  >
                    {step.done ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    ) : step.active ? (
                      <Cpu className="h-3.5 w-3.5 shrink-0 animate-pulse" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 opacity-50" />
                    )}
                    <span>{step.label}</span>
                  </li>
                ))}
              </ol>

              {stageError && (
                <div className="space-y-2 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] p-3 text-xs text-[var(--color-vermilion)]">
                  <p className="font-medium">{stageError}</p>
                  <button
                    type="button"
                    onClick={handleCastEncryptedVote}
                    className="inline-flex items-center gap-1 rounded-sm bg-[var(--color-vermilion)] px-2.5 py-1 font-semibold text-white"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Retry Proof &amp; Submission
                  </button>
                </div>
              )}

              {proofSummary && (
                <dl className="space-y-1.5 border-t border-[var(--color-seam)] pt-3 text-[11px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-ink-muted)]">Ballot Hash</dt>
                    <dd className="font-mono text-[var(--color-ink)]">
                      {truncateHash(proofSummary.ballotHash, 10, 8)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-ink-muted)]">Nullifier</dt>
                    <dd className="font-mono text-[var(--color-ink)]">
                      {truncateHash(proofSummary.nullifier, 10, 8)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--color-ink-muted)]">Message Field</dt>
                    <dd className="font-mono text-[var(--color-ink)]">
                      {truncateHash(proofSummary.message, 10, 8)}
                    </dd>
                  </div>
                </dl>
              )}
            </div>
          </section>
        </div>
      </div>

      {submittedReceipt && (
        <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-seam)] px-5 py-3.5">
            <div className="flex items-center gap-2.5">
              <FileCheck2 className="h-5 w-5 text-[var(--color-cobalt)]" />
              <h2 className="text-base font-semibold text-[var(--color-ink)]">
                Ballot Submission Receipt
              </h2>
            </div>
            <Link
              href={`/receipt?q=${encodeURIComponent(submittedReceipt.nullifier)}`}
              className="rounded-sm bg-[var(--color-cobalt)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--color-cobalt-hover)]"
            >
              Open Full Receipt Verification
            </Link>
          </div>

          <div className="space-y-4 p-5">
            {submittedReceipt.revertReason && (
              <div className="rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-vermilion)]">
                {submittedReceipt.revertReason}
              </div>
            )}

            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <NullifierSealMatrix
                hash={submittedReceipt.nullifier}
                size={68}
                tone={
                  submittedReceipt.status === "reverted"
                    ? "vermilion"
                    : submittedReceipt.status === "pending_rpc"
                      ? "amber"
                      : "emerald"
                }
                label="Ballot nullifier verification seal"
              />
              <dl className="grid flex-1 grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-[var(--color-ink-muted)]">Nullifier</dt>
                  <dd className="break-all font-mono text-[var(--color-ink)]">
                    {submittedReceipt.nullifier}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--color-ink-muted)]">Besu Tx Hash</dt>
                  <dd className="break-all font-mono text-[var(--color-cobalt)]">
                    {submittedReceipt.txHash ?? "Pending broadcast"}
                  </dd>
                </div>
              </dl>
            </div>

            <VerificationLadder
              status={submittedReceipt.status}
              blockNumber={submittedReceipt.blockNumber}
              voteCastEventFound={submittedReceipt.voteCastEventFound}
              txReceiptConfirmed={submittedReceipt.txReceiptConfirmed}
              includedInTally={submittedReceipt.includedInTally}
            />
          </div>
        </section>
      )}
    </div>
  );
}
