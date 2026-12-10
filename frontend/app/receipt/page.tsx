"use client";

import React, { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Search,
  RefreshCw,
  Copy,
  Check,
  AlertTriangle,
  ShieldCheck,
  XCircle,
  Clock,
} from "lucide-react";
import { useZKVote, VoteReceipt } from "@/lib/store/zkvote-store";
import { NullifierSealMatrix, VerificationLadder } from "@/components/nullifier-seal";
import { truncateHash } from "@/lib/crypto/helpers";
import type { VerifyBallotReceiptResponse } from "@/lib/api/client";

function ReceiptStatusPill({ status }: { status: VoteReceipt["status"] }) {
  if (status === "tallied_final") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] px-2 py-0.5 text-xs font-semibold text-[var(--color-cobalt)]">
        <ShieldCheck className="h-3.5 w-3.5" />
        Verified &amp; Tallied
      </span>
    );
  }
  if (status === "confirmed_onchain") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] px-2 py-0.5 text-xs font-semibold text-[var(--color-emerald)]">
        <Check className="h-3.5 w-3.5" />
        Confirmed On-Chain
      </span>
    );
  }
  if (status === "reverted") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] px-2 py-0.5 text-xs font-semibold text-[var(--color-vermilion)]">
        <XCircle className="h-3.5 w-3.5" />
        Reverted On-Chain
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] px-2 py-0.5 text-xs font-semibold text-[var(--color-amber)]">
      <Clock className="h-3.5 w-3.5" />
      Pending RPC Reconciliation
    </span>
  );
}

function ReceiptContent() {
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q") ?? "";

  const {
    activeElection,
    receipts,
    dataMode,
    verifyReceiptRemote,
    reconcilePendingReceipt,
  } = useZKVote();
  const [query, setQuery] = useState(initialQuery);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [remoteResult, setRemoteResult] =
    useState<VerifyBallotReceiptResponse | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [isVerifyingRemote, setIsVerifyingRemote] = useState(false);

  const filteredReceipts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return receipts;
    return receipts.filter(
      (r) =>
        r.nullifier.toLowerCase().includes(q) ||
        (r.txHash && r.txHash.toLowerCase().includes(q)) ||
        r.ballotHash.toLowerCase().includes(q) ||
        r.relayerLogId.toLowerCase().includes(q)
    );
  }, [query, receipts]);

  const activeReceipt =
    filteredReceipts.find((r) => r.id === selectedId) ??
    filteredReceipts[0] ??
    null;

  const handleCopy = async (label: string, val: string) => {
    await navigator.clipboard.writeText(val);
    setCopiedField(label);
    setTimeout(() => setCopiedField(null), 1600);
  };

  const handleReconcile = async (id: string) => {
    setReconcilingId(id);
    await new Promise((r) => setTimeout(r, 400));
    await reconcilePendingReceipt(id);
    setReconcilingId(null);
  };

  const handleRemoteVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setRemoteError(null);
    setIsVerifyingRemote(true);
    try {
      const res = await verifyReceiptRemote(activeElection.id, query.trim());
      setRemoteResult(res);
    } catch (err) {
      setRemoteError(
        err instanceof Error ? err.message : "Failed to verify receipt via API."
      );
    } finally {
      setIsVerifyingRemote(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-[var(--color-ink)] sm:text-2xl">
          Transaction Receipt &amp; Voting Status Verification
        </h1>
        <p className="mt-1 max-w-[72ch] text-sm text-[var(--color-ink-secondary)]">
          Independently verify any ballot receipt via{" "}
          <code className="font-mono text-xs">
            /api/audit/{activeElection.id}/verify-ballot/:nullifierOrTxHash
          </code>
          . Relayer queue acceptance is never treated as confirmed finality until Besu
          emits a <code className="font-mono text-xs">VoteCast</code> event.
        </p>
      </div>

      <form
        onSubmit={handleRemoteVerify}
        className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)] p-4"
      >
        <label
          htmlFor="receipt-lookup"
          className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
        >
          Search by Nullifier, Transaction Hash, Ballot Hash, or Relayer Log ID
        </label>
        <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--color-ink-muted)]" />
            <input
              id="receipt-lookup"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="3698174920... or 0x7b3d91... or rel-20261210-0743"
              className="w-full rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] py-2 pr-3 pl-9 font-mono text-xs text-[var(--color-ink)]"
            />
          </div>
          {dataMode === "live" && (
            <button
              type="submit"
              disabled={isVerifyingRemote || !query.trim()}
              className="rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:opacity-50"
            >
              {isVerifyingRemote ? "Querying Chain..." : "Verify via Backend & Besu"}
            </button>
          )}
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setRemoteResult(null);
              }}
              className="rounded-sm border border-[var(--color-seam-strong)] px-3.5 py-2 text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
            >
              Clear Filter
            </button>
          )}
        </div>
        {remoteError && (
          <p className="mt-2 text-xs font-medium text-[var(--color-vermilion)]">
            {remoteError}
          </p>
        )}
      </form>

      {remoteResult && (
        <section className="rounded-sm border border-[var(--color-cobalt-border)] bg-[var(--color-surface)] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--color-ink)]">
              Live API Verification Result (Election #{remoteResult.electionId})
            </h2>
            <span
              className={`rounded-sm border px-2 py-0.5 text-xs font-semibold ${
                remoteResult.verified
                  ? "border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]"
                  : "border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] text-[var(--color-amber)]"
              }`}
            >
              {remoteResult.verified ? "On-Chain Verified" : "Not Confirmed On-Chain"}
            </span>
          </div>
          <VerificationLadder
            status={
              remoteResult.relayerStatus === "REVERTED"
                ? "reverted"
                : remoteResult.includedInTally
                  ? "tallied_final"
                  : remoteResult.verified
                    ? "confirmed_onchain"
                    : "pending_rpc"
            }
            blockNumber={remoteResult.blockNumber ?? null}
            voteCastEventFound={remoteResult.voteCastEventFound}
            txReceiptConfirmed={remoteResult.txReceiptConfirmed}
            includedInTally={remoteResult.includedInTally}
          />
          {remoteResult.message && (
            <p className="text-xs text-[var(--color-ink-secondary)]">
              {remoteResult.message}
            </p>
          )}
        </section>
      )}

      {activeReceipt ? (
        <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-seam)] px-5 py-4">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-[var(--color-ink)]">
                  Receipt {activeReceipt.relayerLogId}
                </h2>
                <ReceiptStatusPill status={activeReceipt.status} />
              </div>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Election #{activeReceipt.electionId} — {activeReceipt.electionTitle}
              </p>
            </div>

            {activeReceipt.status === "pending_rpc" && (
              <button
                type="button"
                disabled={reconcilingId === activeReceipt.id}
                onClick={() => handleReconcile(activeReceipt.id)}
                className="inline-flex items-center gap-1.5 rounded-sm bg-[var(--color-cobalt)] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    reconcilingId === activeReceipt.id ? "animate-spin" : ""
                  }`}
                />
                {reconcilingId === activeReceipt.id
                  ? "Querying Besu RPC..."
                  : "Reconcile Receipt on Besu RPC"}
              </button>
            )}
          </div>

          <div className="space-y-5 p-5">
            {activeReceipt.status === "pending_rpc" && (
              <div className="flex items-start gap-2.5 rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] px-4 py-3 text-xs text-[var(--color-amber)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <strong className="font-semibold">
                    Unconfirmed on-chain (not marked verified):
                  </strong>{" "}
                  The relayer logged this transaction, but Besu RPC has not returned a
                  finalized block receipt yet. Reconcile before retrying to prevent a
                  duplicate-nullifier revert.
                </span>
              </div>
            )}

            {activeReceipt.revertReason && (
              <div className="flex items-start gap-2.5 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] px-4 py-3 text-xs text-[var(--color-vermilion)]">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  <strong className="font-semibold">Transaction reverted:</strong>{" "}
                  {activeReceipt.revertReason}
                </span>
              </div>
            )}

            <div>
              <h3 className="mb-2 text-xs font-semibold text-[var(--color-ink-secondary)]">
                Four-Tier Inclusion Verification
              </h3>
              <VerificationLadder
                status={activeReceipt.status}
                blockNumber={activeReceipt.blockNumber}
                voteCastEventFound={activeReceipt.voteCastEventFound}
                txReceiptConfirmed={activeReceipt.txReceiptConfirmed}
                includedInTally={activeReceipt.includedInTally}
              />
            </div>

            <div className="flex flex-col gap-5 border-t border-[var(--color-seam)] pt-5 md:flex-row md:items-start">
              <div className="flex items-center gap-3 md:flex-col md:items-start">
                <NullifierSealMatrix
                  hash={activeReceipt.nullifier}
                  size={84}
                  tone={
                    activeReceipt.status === "reverted"
                      ? "vermilion"
                      : activeReceipt.status === "pending_rpc"
                        ? "amber"
                        : activeReceipt.status === "tallied_final"
                          ? "cobalt"
                          : "emerald"
                  }
                  label="Deterministic nullifier seal matrix"
                />
                <div className="text-[11px] leading-snug text-[var(--color-ink-muted)]">
                  Deterministic Nullifier Seal
                  <br />
                  (Choice remains hidden)
                </div>
              </div>

              <dl className="grid flex-1 grid-cols-1 divide-y divide-[var(--color-seam)] border border-[var(--color-seam)] text-xs sm:grid-cols-2 sm:divide-y-0">
                {[
                  {
                    key: "nullifier",
                    label: "Semaphore Nullifier (uint256)",
                    value: activeReceipt.nullifier,
                  },
                  {
                    key: "txHash",
                    label: "Besu Transaction Hash",
                    value: activeReceipt.txHash ?? "Not yet assigned",
                  },
                  {
                    key: "ballotHash",
                    label: "Encrypted Ballot Hash",
                    value: activeReceipt.ballotHash,
                  },
                  {
                    key: "merkleRoot",
                    label: "Frozen Merkle Root Bound",
                    value: activeReceipt.merkleRootUsed,
                  },
                  {
                    key: "keyId",
                    label: "RSA-OAEP Key ID",
                    value: activeReceipt.keyIdUsed,
                  },
                  {
                    key: "timestamps",
                    label: "Relayer Accepted / Confirmed",
                    value: `${new Date(activeReceipt.relayerAcceptedAt).toLocaleString()} → ${
                      activeReceipt.confirmedAt
                        ? new Date(activeReceipt.confirmedAt).toLocaleString()
                        : "Pending"
                    }`,
                  },
                ].map((row, idx) => (
                  <div
                    key={row.key}
                    className={`bg-[var(--color-surface-subtle)]/40 px-3.5 py-2.5 ${
                      idx >= 2 ? "sm:border-t sm:border-[var(--color-seam)]" : ""
                    } ${idx % 2 === 1 ? "sm:border-l sm:border-[var(--color-seam)]" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <dt className="font-medium text-[var(--color-ink-muted)]">
                        {row.label}
                      </dt>
                      {row.key !== "timestamps" &&
                        row.value !== "Not yet assigned" && (
                          <button
                            type="button"
                            onClick={() => handleCopy(row.key, row.value)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--color-cobalt)] hover:text-[var(--color-cobalt-hover)]"
                          >
                            {copiedField === row.key ? (
                              <>
                                <Check className="h-3 w-3" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                Copy
                              </>
                            )}
                          </button>
                        )}
                    </div>
                    <dd className="mt-1 break-all font-mono text-[11px] text-[var(--color-ink)]">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>
      ) : (
        <div className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)] p-8 text-center">
          <p className="text-sm font-semibold text-[var(--color-ink)]">
            No local receipt matched &ldquo;{query}&rdquo;
          </p>
          <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
            In Live API mode, click &ldquo;Verify via Backend &amp; Besu&rdquo; to query{" "}
            <code className="font-mono">VotingContract</code> logs directly.
          </p>
        </div>
      )}

      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            Recent Submission Receipts
          </h2>
          <span className="text-xs text-[var(--color-ink-muted)] tabular-nums">
            {filteredReceipts.length} records
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--color-seam)] bg-[var(--color-surface-subtle)] font-semibold text-[var(--color-ink-secondary)]">
                <th className="px-4 py-2.5">Relayer Log</th>
                <th className="px-4 py-2.5">Election</th>
                <th className="px-4 py-2.5">Nullifier</th>
                <th className="px-4 py-2.5">Block</th>
                <th className="px-4 py-2.5">Verification Status</th>
                <th className="px-4 py-2.5 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-seam)]">
              {filteredReceipts.map((r) => {
                const isSelected = activeReceipt?.id === r.id;
                return (
                  <tr
                    key={r.id}
                    className={
                      isSelected
                        ? "bg-[var(--color-cobalt-tint)]/55"
                        : "hover:bg-[var(--color-surface-subtle)]/50"
                    }
                  >
                    <td className="px-4 py-2.5 font-mono font-semibold text-[var(--color-ink)]">
                      {r.relayerLogId}
                    </td>
                    <td className="px-4 py-2.5 text-[var(--color-ink-secondary)]">
                      #{r.electionId}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[var(--color-ink)]">
                      {truncateHash(r.nullifier, 10, 8)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[var(--color-ink)] tabular-nums">
                      {r.blockNumber ? `#${r.blockNumber.toLocaleString()}` : "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <ReceiptStatusPill status={r.status} />
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedId(r.id)}
                        className={`rounded-sm border px-2.5 py-1 font-semibold ${
                          isSelected
                            ? "border-[var(--color-cobalt)] bg-[var(--color-cobalt)] text-white"
                            : "border-[var(--color-seam-strong)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
                        }`}
                      >
                        {isSelected ? "Viewing" : "Inspect"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function ReceiptPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)] p-6 text-sm text-[var(--color-ink-secondary)]">
          Loading receipt verification ledger...
        </div>
      }
    >
      <ReceiptContent />
    </Suspense>
  );
}
