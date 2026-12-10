"use client";

import React from "react";
import { Check, Clock, AlertTriangle, XCircle } from "lucide-react";
import { deriveSealMatrix } from "@/lib/crypto/helpers";
import { ReceiptStatus } from "@/lib/store/zkvote-store";

export function NullifierSealMatrix({
  hash,
  size = 64,
  tone = "cobalt",
  label = "Cryptographic seal matrix",
}: {
  hash: string;
  size?: number;
  tone?: "cobalt" | "emerald" | "amber" | "vermilion" | "slate";
  label?: string;
}) {
  const matrix = deriveSealMatrix(hash);
  const fillMap = {
    cobalt: "#1b56b5",
    emerald: "#11714f",
    amber: "#9e5908",
    vermilion: "#b22622",
    slate: "#142230",
  };
  const cellFill = fillMap[tone];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 88 88"
      role="img"
      aria-label={label}
      className="shrink-0 rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]"
    >
      <rect x="0" y="0" width="88" height="88" fill="#ffffff" />
      <rect
        x="3"
        y="3"
        width="82"
        height="82"
        fill="none"
        stroke="#d6dfe8"
        strokeWidth="1"
      />
      {matrix.map((row, rIdx) =>
        row.map((active, cIdx) => (
          <rect
            key={`${rIdx}-${cIdx}`}
            x={8 + cIdx * 9}
            y={8 + rIdx * 9}
            width="7.5"
            height="7.5"
            fill={active ? cellFill : "#eef2f6"}
          />
        ))
      )}
    </svg>
  );
}

export function VerificationLadder({
  status,
  blockNumber,
  voteCastEventFound,
  txReceiptConfirmed,
  includedInTally,
}: {
  status: ReceiptStatus;
  blockNumber: number | null;
  voteCastEventFound: boolean;
  txReceiptConfirmed: boolean;
  includedInTally: boolean;
}) {
  const isReverted = status === "reverted";
  const isPending = status === "pending_rpc" || status === "relayer_queued";

  const steps = [
    {
      title: "Relayer Accepted",
      detail: "Pre-validated & queued",
      state: "done" as const,
    },
    {
      title: "Besu Tx Confirmed",
      detail: blockNumber
        ? `Block #${blockNumber.toLocaleString()}`
        : txReceiptConfirmed
          ? "Confirmed on-chain"
          : "Awaiting RPC receipt",
      state: isReverted
        ? ("failed" as const)
        : txReceiptConfirmed
          ? ("done" as const)
          : ("pending" as const),
    },
    {
      title: "VoteCast Event",
      detail: voteCastEventFound
        ? "Verified on VotingContract"
        : isReverted
          ? "Not emitted (reverted)"
          : "Pending log verification",
      state: isReverted
        ? ("failed" as const)
        : voteCastEventFound
          ? ("done" as const)
          : ("pending" as const),
    },
    {
      title: "Included in Tally",
      detail: includedInTally
        ? "Published in ResultsRegistry"
        : isReverted
          ? "Excluded"
          : "Awaiting election close",
      state: isReverted
        ? ("failed" as const)
        : includedInTally
          ? ("done" as const)
          : isPending
            ? ("idle" as const)
            : ("pending" as const),
    },
  ];

  return (
    <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
      {steps.map((step) => {
        const toneStyles =
          step.state === "done"
            ? "border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]"
            : step.state === "failed"
              ? "border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] text-[var(--color-vermilion)]"
              : step.state === "pending"
                ? "border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] text-[var(--color-amber)]"
                : "border-[var(--color-seam)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-muted)]";

        return (
          <li
            key={step.title}
            className={`flex items-start gap-2.5 rounded-sm border px-3 py-2.5 ${toneStyles}`}
          >
            <span className="mt-0.5 shrink-0">
              {step.state === "done" ? (
                <Check className="h-4 w-4" strokeWidth={2.2} />
              ) : step.state === "failed" ? (
                <XCircle className="h-4 w-4" strokeWidth={2} />
              ) : step.state === "pending" ? (
                <Clock className="h-4 w-4" strokeWidth={2} />
              ) : (
                <AlertTriangle className="h-4 w-4 opacity-70" strokeWidth={2} />
              )}
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold leading-tight">
                {step.title}
              </div>
              <div className="mt-0.5 truncate text-[11px] opacity-90 tabular-nums">
                {step.detail}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
