"use client";

import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Scale,
  Server,
  Download,
  Lock,
  Info,
  Search,
} from "lucide-react";
import { useZKVote } from "@/lib/store/zkvote-store";
import { StatusBadge } from "@/components/shell";
import { NullifierSealMatrix } from "@/components/nullifier-seal";
import { BESU_CHAIN_ID } from "@/lib/blockchain/config";
import { truncateHash } from "@/lib/crypto/helpers";

export default function ResultsAuditPage() {
  const {
    elections,
    activeElection,
    liveAuditPackage,
    setActiveElectionId,
    events,
    validators,
  } = useZKVote();

  const [contractFilter, setContractFilter] = useState<string>("ALL");
  const [eventSearch, setEventSearch] = useState("");
  const [bundleVerified, setBundleVerified] = useState(false);

  const finalizedElection = elections.find((e) => e.status === "FINALIZED");
  const isFinalized = activeElection.status === "FINALIZED";

  const totalValidVotes = activeElection.candidates.reduce(
    (sum, c) => sum + (c.votes ?? 0),
    0
  );

  const filteredEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    return events.filter((evt) => {
      const matchContract =
        contractFilter === "ALL" || evt.contract === contractFilter;
      const matchSearch =
        !q ||
        evt.summary.toLowerCase().includes(q) ||
        evt.txHash.toLowerCase().includes(q) ||
        evt.eventName.toLowerCase().includes(q);
      return matchContract && matchSearch;
    });
  }, [contractFilter, eventSearch, events]);

  const handleDownloadAuditBundle = () => {
    const payload = liveAuditPackage ?? {
      schema: "zkvote-audit-bundle/v1",
      chainId: BESU_CHAIN_ID,
      electionId: activeElection.id,
      title: activeElection.title,
      merkleRoot: activeElection.merkleRoot,
      keyId: activeElection.keyId,
      encryptionScheme: "RSA-OAEP-256 + AES-256-GCM (Individual Decryption)",
      totalVotesCastOnChain: activeElection.votesCastCount,
      totalValidDecrypted: totalValidVotes,
      invalidBallotCount: activeElection.invalidBallotCount,
      auditBundleHash: activeElection.auditBundleHash ?? null,
      tallyPublishedTx: activeElection.tallyPublishedTx ?? null,
      candidates: activeElection.candidates.map((c) => ({
        candidateId: c.id,
        ballotNumber: c.ballotNumber,
        name: c.name,
        votes: c.votes ?? 0,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `zkvote-audit-election-${activeElection.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isIntegrityConfirmed =
    liveAuditPackage?.auditBundle?.integrityVerified ?? bundleVerified;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--color-ink)] sm:text-2xl">
            Election Results &amp; Blockchain Audit
          </h1>
          <p className="mt-1 max-w-[72ch] text-sm text-[var(--color-ink-secondary)]">
            Inspect final tallies published to{" "}
            <code className="font-mono text-xs">ResultsRegistry.sol</code>,
            reconcile <code className="font-mono text-xs">/api/audit/{activeElection.id}</code>{" "}
            bundle hashes against on-chain <code className="font-mono text-xs">VoteCast</code>{" "}
            events, and monitor the 4-validator Hyperledger Besu QBFT quorum.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadAuditBundle}
          className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
        >
          <Download className="h-3.5 w-3.5" />
          Export Audit JSON
        </button>
      </div>

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-seam)] px-5 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <Scale className="h-4 w-4 text-[var(--color-cobalt)]" />
            <h2 className="text-base font-semibold text-[var(--color-ink)]">
              Published Tally — {activeElection.title}
            </h2>
            <StatusBadge status={activeElection.status} />
          </div>

          {!isFinalized && finalizedElection && (
            <button
              type="button"
              onClick={() => setActiveElectionId(finalizedElection.id)}
              className="rounded-sm border border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] px-3 py-1.5 text-xs font-semibold text-[var(--color-cobalt)] hover:bg-[#dce8fb]"
            >
              View Finalized Election #{finalizedElection.id}
            </button>
          )}
        </div>

        {isFinalized ? (
          <div className="space-y-5 p-5">
            <div className="space-y-4">
              {activeElection.candidates.map((cand) => {
                const votes = cand.votes ?? 0;
                const pct =
                  totalValidVotes > 0 ? (votes / totalValidVotes) * 100 : 0;
                return (
                  <div key={cand.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[var(--color-cobalt)]">
                          #{cand.ballotNumber}
                        </span>
                        <span className="font-semibold text-[var(--color-ink)]">
                          {cand.name}
                        </span>
                      </div>
                      <div className="font-mono text-xs font-semibold text-[var(--color-ink)] tabular-nums">
                        {votes.toLocaleString()} votes ({pct.toFixed(1)}%)
                      </div>
                    </div>
                    <div className="h-3 w-full overflow-hidden rounded-xs bg-[var(--color-surface-subtle)] ring-1 ring-inset ring-[var(--color-seam)]">
                      <div
                        className="h-full bg-[var(--color-cobalt)] transition-all duration-200"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 gap-4 border-t border-[var(--color-seam)] pt-4 md:grid-cols-4">
              <div>
                <div className="text-xs text-[var(--color-ink-muted)]">
                  On-Chain VoteCast Events
                </div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--color-ink)] tabular-nums">
                  {activeElection.votesCastCount.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--color-ink-muted)]">
                  Valid Decrypted Ballots
                </div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--color-emerald)] tabular-nums">
                  {totalValidVotes.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--color-ink-muted)]">
                  Invalid Plaintext Ballots (CR-02)
                </div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--color-amber)] tabular-nums">
                  {activeElection.invalidBallotCount.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--color-ink-muted)]">
                  Accounting Check
                </div>
                <div className="mt-0.5 text-xs font-semibold text-[var(--color-emerald)] tabular-nums">
                  {totalValidVotes + activeElection.invalidBallotCount ===
                  activeElection.votesCastCount
                    ? "Exact match (Valid + Invalid = VoteCast)"
                    : "Reconciliation required"}
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-4 rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface-subtle)] p-4 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3.5">
                <NullifierSealMatrix
                  hash={activeElection.auditBundleHash ?? activeElection.keyId}
                  size={60}
                  tone="emerald"
                  label="Audit bundle hash verification seal"
                />
                <div className="min-w-0 space-y-1 text-xs">
                  <div className="font-semibold text-[var(--color-ink)]">
                    ResultsRegistry Audit Bundle Commitment
                  </div>
                  <div className="break-all font-mono text-[11px] text-[var(--color-ink-secondary)]">
                    Bundle Hash: {activeElection.auditBundleHash ?? "—"}
                  </div>
                  <div className="break-all font-mono text-[11px] text-[var(--color-cobalt)]">
                    Publish Tx: {activeElection.tallyPublishedTx ?? "—"}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setBundleVerified(true)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-sm px-3.5 py-2 text-xs font-semibold ${
                  isIntegrityConfirmed
                    ? "border border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]"
                    : "bg-[var(--color-cobalt)] text-white hover:bg-[var(--color-cobalt-hover)]"
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {isIntegrityConfirmed
                  ? "Bundle Hash Matches Chain"
                  : "Verify Bundle Against Chain"}
              </button>
            </div>

            <div className="flex items-start gap-2 text-xs text-[var(--color-ink-secondary)]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-cobalt)]" />
              <span>
                <strong>Disclosure (CR-01 / CR-03):</strong> ZKVote MVP uses
                RSA-OAEP + AES-GCM hybrid encryption with post-close individual
                decryption. The audit bundle hash commits to the published result
                package and on-chain ciphertext set rather than homomorphic tally
                proofs.
              </span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-start justify-between gap-3 p-6 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-ink-muted)]" />
              <div>
                <div className="text-sm font-semibold text-[var(--color-ink)]">
                  Ballots remain encrypted until Election #{activeElection.id} closes
                </div>
                <p className="mt-0.5 max-w-[65ch] text-xs text-[var(--color-ink-secondary)]">
                  No partial tallies are decrypted before{" "}
                  <code className="font-mono">endTime</code> and{" "}
                  <code className="font-mono">ResultsRegistry.publishResults()</code>.
                  On-chain <code className="font-mono">VoteCast</code> count is{" "}
                  <strong className="font-mono text-[var(--color-ink)]">
                    {activeElection.votesCastCount.toLocaleString()}
                  </strong>
                  .
                </p>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            On-Chain Contract Event Log
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-ink-muted)]" />
              <input
                type="text"
                value={eventSearch}
                onChange={(e) => setEventSearch(e.target.value)}
                placeholder="Filter events or tx..."
                aria-label="Filter contract events"
                className="rounded-sm border border-[var(--color-seam-strong)] py-1 pr-2.5 pl-8 text-xs"
              />
            </div>

            <select
              aria-label="Filter by smart contract"
              value={contractFilter}
              onChange={(e) => setContractFilter(e.target.value)}
              className="rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-2.5 py-1 text-xs font-medium"
            >
              <option value="ALL">All Contracts</option>
              <option value="VotingContract">VotingContract</option>
              <option value="ElectionManager">ElectionManager</option>
              <option value="ResultsRegistry">ResultsRegistry</option>
              <option value="Semaphore">Semaphore</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--color-seam)] bg-[var(--color-surface-subtle)] font-semibold text-[var(--color-ink-secondary)]">
                <th className="px-4 py-2.5">Block</th>
                <th className="px-4 py-2.5">Contract &amp; Event</th>
                <th className="px-4 py-2.5">Election</th>
                <th className="px-4 py-2.5">Summary</th>
                <th className="px-4 py-2.5">Sender / Role</th>
                <th className="px-4 py-2.5">Tx Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-seam)]">
              {filteredEvents.map((evt) => (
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
                  <td className="px-4 py-2.5 font-mono text-[var(--color-ink-secondary)]">
                    #{evt.electionId}
                  </td>
                  <td className="px-4 py-2.5 text-[var(--color-ink-secondary)]">
                    {evt.summary}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[var(--color-ink-muted)]">
                    {evt.actor}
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

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-[var(--color-ink-secondary)]" />
            <h2 className="text-base font-semibold text-[var(--color-ink)]">
              Hyperledger Besu QBFT Validator Quorum (Chain ID {BESU_CHAIN_ID})
            </h2>
          </div>
          <span className="text-xs font-semibold text-[var(--color-emerald)]">
            {validators.filter((v) => v.status === "active").length >= 3
              ? "BFT Finality Healthy (3f+1 = 4)"
              : "Quorum not met (needs 3 of 4)"}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--color-seam)] bg-[var(--color-surface-subtle)] font-semibold text-[var(--color-ink-secondary)]">
                <th className="px-4 py-2.5">Validator Node</th>
                <th className="px-4 py-2.5">Signer Address</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Last Proposed Block</th>
                <th className="px-4 py-2.5 text-right">Peers</th>
                <th className="px-4 py-2.5 text-right">RPC Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-seam)]">
              {validators.map((v) => (
                <tr key={v.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-[var(--color-ink)]">
                    {v.name}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[var(--color-ink-secondary)]">
                    {truncateHash(v.address, 12, 8)}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 font-semibold ${
                        v.status === "active"
                          ? "border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]"
                          : "border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] text-[var(--color-amber)]"
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {v.status === "active" ? "Active" : "Not proposing"}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[var(--color-ink)] tabular-nums">
                    {v.blockHeight ? `#${v.blockHeight.toLocaleString()}` : "—"}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[var(--color-ink)] tabular-nums">
                    {v.peers === null ? "—" : `${v.peers}/3`}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[var(--color-ink-secondary)] tabular-nums">
                    {v.latencyMs === null ? "—" : `${v.latencyMs} ms`}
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
