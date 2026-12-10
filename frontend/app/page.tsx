"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Lock,
  ShieldCheck,
  UserCheck,
  Vote,
  FileCheck2,
  Scale,
  Server,
} from "lucide-react";
import { useZKVote } from "@/lib/store/zkvote-store";
import { StatusBadge } from "@/components/shell";
import { NullifierSealMatrix } from "@/components/nullifier-seal";
import { BESU_CHAIN_ID, CONTRACT_ADDRESSES } from "@/lib/blockchain/config";
import { truncateHash } from "@/lib/crypto/helpers";

export default function OverviewPage() {
  const {
    elections,
    activeElection,
    setActiveElectionId,
    receipts,
    events,
    validators,
    dataMode,
  } = useZKVote();

  const participationRate =
    activeElection.registeredCommitmentsCount > 0
      ? Math.round(
          (activeElection.votesCastCount /
            activeElection.registeredCommitmentsCount) *
            100
        )
      : 0;

  const primaryAction =
    activeElection.status === "REGISTRATION"
      ? { href: "/elections", label: "Register Identity Commitment", icon: UserCheck }
      : activeElection.status === "VOTING"
        ? { href: "/vote", label: "Enter Anonymous Voting Booth", icon: Vote }
        : activeElection.status === "FINALIZED"
          ? { href: "/audit", label: "Inspect Published Results & Audit", icon: Scale }
          : { href: "/admin", label: "Manage Election Lifecycle", icon: ShieldCheck };

  const PrimaryIcon = primaryAction.icon;

  return (
    <div className="space-y-6">
      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex flex-col justify-between gap-4 border-b border-[var(--color-seam)] px-5 py-5 md:flex-row md:items-start">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold tracking-tight text-[var(--color-ink)] sm:text-2xl">
                {activeElection.title}
              </h1>
              <StatusBadge status={activeElection.status} />
            </div>
            <p className="max-w-[68ch] text-sm text-[var(--color-ink-secondary)]">
              {activeElection.description} — Group{" "}
              <span className="font-mono text-xs text-[var(--color-ink)]">
                #{activeElection.groupId}
              </span>{" "}
              · Depth{" "}
              <span className="font-mono text-xs text-[var(--color-ink)]">
                {activeElection.merkleTreeDepth}
              </span>{" "}
              ·{" "}
              <span className="font-medium text-[var(--color-ink)]">
                RSA-OAEP-256 + AES-256-GCM (Individual Decryption)
              </span>
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <Link
              href={primaryAction.href}
              className="inline-flex items-center gap-2 rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[var(--color-cobalt-hover)]"
            >
              <PrimaryIcon className="h-4 w-4" />
              {primaryAction.label}
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/receipt"
              className="inline-flex items-center gap-2 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3.5 py-2 text-sm font-medium text-[var(--color-ink)] transition-colors duration-150 hover:bg-[var(--color-surface-subtle)]"
            >
              <FileCheck2 className="h-4 w-4 text-[var(--color-ink-secondary)]" />
              Verify Receipt
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 divide-y divide-[var(--color-seam)] md:grid-cols-4 md:divide-x md:divide-y-0">
          <div className="px-5 py-3.5">
            <div className="text-xs font-medium text-[var(--color-ink-muted)]">
              Eligible / Registered
            </div>
            <div className="mt-1 text-lg font-semibold text-[var(--color-ink)] tabular-nums">
              {activeElection.registeredCommitmentsCount.toLocaleString()}{" "}
              <span className="text-sm font-normal text-[var(--color-ink-muted)]">
                / {activeElection.eligibleVotersCount.toLocaleString()}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
              Oracle snapshot v{activeElection.oracleSnapshotVersion}
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-xs font-medium text-[var(--color-ink-muted)]">
              Ballots Confirmed On-Chain
            </div>
            <div className="mt-1 text-lg font-semibold text-[var(--color-ink)] tabular-nums">
              {activeElection.votesCastCount.toLocaleString()}{" "}
              <span className="text-sm font-normal text-[var(--color-ink-muted)]">
                ({participationRate}%)
              </span>
            </div>
            <div className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
              Via anonymous relayer to VotingContract
            </div>
          </div>

          <div className="px-5 py-3.5">
            <div className="text-xs font-medium text-[var(--color-ink-muted)]">
              Merkle Group Root
            </div>
            <div className="mt-1 font-mono text-xs font-medium text-[var(--color-ink)]">
              {activeElection.merkleRoot
                ? truncateHash(activeElection.merkleRoot, 12, 8)
                : "Not initialized"}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-xs">
              <Lock className="h-3.5 w-3.5 text-[var(--color-cobalt)]" />
              <span
                className={
                  activeElection.isGroupFrozen
                    ? "font-medium text-[var(--color-emerald)]"
                    : "font-medium text-[var(--color-amber)]"
                }
              >
                {activeElection.isGroupFrozen
                  ? "Frozen on ElectionManager"
                  : "Mutable (Registration open)"}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--color-ink-muted)]">
                Encryption Key ID
              </div>
              <div className="mt-1 font-mono text-xs font-medium text-[var(--color-ink)]">
                {truncateHash(activeElection.keyId, 10, 6)}
              </div>
              <div className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">
                {dataMode === "simulated" ? "Simulated demo data" : "Live API & Besu"}
              </div>
            </div>
            <NullifierSealMatrix
              hash={activeElection.merkleRoot ?? activeElection.keyId}
              size={52}
              tone={activeElection.isGroupFrozen ? "cobalt" : "amber"}
              label="Active election Merkle root seal"
            />
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)] lg:col-span-2">
          <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
            <h2 className="text-base font-semibold text-[var(--color-ink)]">
              Election Registry
            </h2>
            <span className="text-xs text-[var(--color-ink-muted)] tabular-nums">
              {elections.length} elections on Chain {BESU_CHAIN_ID}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--color-seam)] bg-[var(--color-surface-subtle)] text-xs font-semibold text-[var(--color-ink-secondary)]">
                  <th className="px-4 py-2.5">Election</th>
                  <th className="px-4 py-2.5">Effective Status</th>
                  <th className="px-4 py-2.5 text-right">Registered</th>
                  <th className="px-4 py-2.5 text-right">Votes</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-seam)]">
                {elections.map((el) => {
                  const selected = el.id === activeElection.id;
                  return (
                    <tr
                      key={el.id}
                      className={
                        selected
                          ? "bg-[var(--color-cobalt-tint)]/55"
                          : "hover:bg-[var(--color-surface-subtle)]/60"
                      }
                    >
                      <td className="px-4 py-3">
                        <div className="font-medium text-[var(--color-ink)]">
                          {el.title}
                        </div>
                        <div className="mt-0.5 text-xs text-[var(--color-ink-muted)]">
                          ID #{el.id} · Group #{el.groupId} · {el.candidates.length}{" "}
                          candidates
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={el.status} />
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-[var(--color-ink)] tabular-nums">
                        {el.registeredCommitmentsCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-[var(--color-ink)] tabular-nums">
                        {el.votesCastCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setActiveElectionId(el.id)}
                          className={`rounded-sm border px-2.5 py-1 text-xs font-semibold transition-colors ${
                            selected
                              ? "border-[var(--color-cobalt)] bg-[var(--color-cobalt)] text-white"
                              : "border-[var(--color-seam-strong)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
                          }`}
                        >
                          {selected ? "Selected" : "Inspect"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
          <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
            <h2 className="text-base font-semibold text-[var(--color-ink)]">
              Contract &amp; Node Preflight
            </h2>
            <Server className="h-4 w-4 text-[var(--color-ink-muted)]" />
          </div>

          <dl className="divide-y divide-[var(--color-seam)] text-xs">
            <div className="flex items-center justify-between gap-2 px-5 py-2.5">
              <dt className="text-[var(--color-ink-secondary)]">ElectionManager.sol</dt>
              <dd className="font-mono text-[var(--color-ink)]">
                {truncateHash(CONTRACT_ADDRESSES.electionManager, 8, 6)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 px-5 py-2.5">
              <dt className="text-[var(--color-ink-secondary)]">VotingContract.sol</dt>
              <dd className="font-mono text-[var(--color-ink)]">
                {truncateHash(CONTRACT_ADDRESSES.votingContract, 8, 6)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 px-5 py-2.5">
              <dt className="text-[var(--color-ink-secondary)]">ResultsRegistry.sol</dt>
              <dd className="font-mono text-[var(--color-ink)]">
                {truncateHash(CONTRACT_ADDRESSES.resultsRegistry, 8, 6)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 px-5 py-2.5">
              <dt className="text-[var(--color-ink-secondary)]">Semaphore Contract</dt>
              <dd className="font-mono text-[var(--color-ink)]">
                {truncateHash(CONTRACT_ADDRESSES.semaphore, 8, 6)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 px-5 py-2.5">
              <dt className="text-[var(--color-ink-secondary)]">QBFT Validators</dt>
              <dd className="font-semibold text-[var(--color-emerald)] tabular-nums">
                {validators.filter((v) => v.status === "active").length} /{" "}
                {validators.length} Online
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 px-5 py-2.5">
              <dt className="text-[var(--color-ink-secondary)]">Tracked Receipts</dt>
              <dd className="font-semibold text-[var(--color-ink)] tabular-nums">
                {receipts.length} ({receipts.filter((r) => r.status === "pending_rpc").length}{" "}
                pending)
              </dd>
            </div>
          </dl>

          <div className="border-t border-[var(--color-seam)] bg-[var(--color-surface-subtle)] px-5 py-3 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
            <strong className="font-semibold text-[var(--color-ink)]">
              Cryptographic boundary:
            </strong>{" "}
            Uses the repository&apos;s canonical Semaphore v4 and RSA-OAEP + AES-GCM
            browser modules. Secrets and plaintext votes never leave this browser.
          </div>
        </section>
      </div>

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            Recent Besu QBFT Contract Events
          </h2>
          <Link
            href="/audit"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-cobalt)] hover:text-[var(--color-cobalt-hover)]"
          >
            Full Audit Log
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--color-seam)] bg-[var(--color-surface-subtle)] font-semibold text-[var(--color-ink-secondary)]">
                <th className="px-4 py-2.5">Block</th>
                <th className="px-4 py-2.5">Contract / Event</th>
                <th className="px-4 py-2.5">Details</th>
                <th className="px-4 py-2.5">Transaction</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-seam)]">
              {events.slice(0, 5).map((evt) => (
                <tr key={evt.id} className="hover:bg-[var(--color-surface-subtle)]/50">
                  <td className="px-4 py-2.5 font-mono text-[var(--color-ink)] tabular-nums">
                    #{evt.blockNumber.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="font-semibold text-[var(--color-ink)]">
                      {evt.contract}
                    </span>
                    <span className="text-[var(--color-ink-muted)]">
                      .{evt.eventName}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-[var(--color-ink-secondary)]">
                    {evt.summary}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[var(--color-cobalt)]">
                    {truncateHash(evt.txHash, 10, 6)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
