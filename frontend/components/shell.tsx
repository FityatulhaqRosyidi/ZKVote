"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutGrid,
  UserCheck,
  Vote,
  FileCheck2,
  Scale,
  Shield,
  Wallet,
  AlertTriangle,
  Menu,
  X,
  RefreshCw,
  LogOut,
  CheckCircle2,
} from "lucide-react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import {
  API_BASE_URL,
  BESU_CHAIN_ID,
  besuPrivateChain,
} from "@/lib/blockchain/config";
import { EffectiveElectionStatus, useZKVote } from "@/lib/store/zkvote-store";
import { truncateHash } from "@/lib/crypto/helpers";

const NAV_ITEMS = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/elections", label: "Voter Registration", icon: UserCheck },
  { href: "/vote", label: "Anonymous Voting", icon: Vote },
  { href: "/receipt", label: "Receipt & Status", icon: FileCheck2 },
  { href: "/audit", label: "Results & Audit", icon: Scale },
  { href: "/admin", label: "Admin Console", icon: Shield },
];

export function StatusBadge({ status }: { status: EffectiveElectionStatus }) {
  const styles: Record<EffectiveElectionStatus, string> = {
    DRAFT:
      "border-[var(--color-seam)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]",
    REGISTRATION:
      "border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] text-[var(--color-amber)]",
    FROZEN:
      "border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] text-[var(--color-cobalt)]",
    VOTING:
      "border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]",
    CLOSED:
      "border-[var(--color-seam-strong)] bg-[var(--color-surface-subtle)] text-[var(--color-ink)]",
    FINALIZED:
      "border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] text-[var(--color-cobalt)]",
  };

  const labels: Record<EffectiveElectionStatus, string> = {
    DRAFT: "Draft",
    REGISTRATION: "Registration Open",
    FROZEN: "Merkle Group Frozen",
    VOTING: "Voting Live",
    CLOSED: "Voting Closed",
    FINALIZED: "Finalized & Tallied",
  };

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border px-2 py-0.5 text-xs font-semibold ${styles[status]}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          status === "VOTING"
            ? "bg-[var(--color-emerald)]"
            : status === "REGISTRATION"
              ? "bg-[var(--color-amber)]"
              : status === "FROZEN" || status === "FINALIZED"
                ? "bg-[var(--color-cobalt)]"
                : "bg-[var(--color-ink-muted)]"
        }`}
      />
      {labels[status]}
    </span>
  );
}

function ZKVoteEmblem() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1"
        y="1"
        width="26"
        height="26"
        rx="3"
        fill="#1B56B5"
        stroke="#4B83DC"
        strokeWidth="1"
      />
      <path
        d="M7 9.5H21M7 14H14.5M7 18.5H12.5"
        stroke="#EEF4FA"
        strokeWidth="1.8"
        strokeLinecap="square"
      />
      <path
        d="M16.5 16.8L18.7 19L22.5 14.5"
        stroke="#86E2BE"
        strokeWidth="2"
        strokeLinecap="square"
      />
    </svg>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const {
    elections,
    activeElection,
    setActiveElectionId,
    validators,
    dataMode,
    setDataMode,
    backendSyncError,
    refreshLiveData,
  } = useZKVote();

  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();

  const isWrongChain = isConnected && chainId !== BESU_CHAIN_ID;
  const activeValidatorCount = validators.filter(
    (v) => v.status === "active"
  ).length;
  const latestBlock = Math.max(0, ...validators.map((v) => v.blockHeight));

  const handleConnectMetaMask = () => {
    setWalletError(null);
    const mm = connectors[0];
    if (!mm) {
      setWalletError("MetaMask provider not detected in this browser.");
      return;
    }
    connect(
      { connector: mm },
      {
        onError: (err) => {
          setWalletError(
            err.message.includes("Provider not found")
              ? "MetaMask extension not found. Install MetaMask or continue in Simulated Demo Mode."
              : err.message
          );
        },
      }
    );
  };

  const railContent = (
    <div className="flex h-full flex-col bg-[var(--color-rail-bg)] text-[var(--color-rail-ink)]">
      <div className="flex items-center justify-between border-b border-[var(--color-rail-border)] px-4 py-4">
        <Link
          href="/"
          className="flex items-center gap-2.5 focus-visible:outline-white"
          onClick={() => setMobileNavOpen(false)}
        >
          <ZKVoteEmblem />
          <div>
            <div className="text-sm font-bold tracking-tight text-white">
              ZKVote
            </div>
            <div className="text-[11px] text-[var(--color-rail-muted)]">
              Semaphore &amp; Besu QBFT
            </div>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="rounded-sm p-1 text-[var(--color-rail-muted)] hover:bg-[var(--color-rail-hover)] hover:text-white lg:hidden"
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav aria-label="Primary workspaces" className="flex-1 space-y-1 px-2.5 py-4">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileNavOpen(false)}
              className={`flex items-center gap-2.5 rounded-sm px-3 py-2 text-sm font-medium transition-colors duration-150 ${
                active
                  ? "bg-[var(--color-rail-active)] text-white ring-1 ring-inset ring-[#3A5A7C]"
                  : "text-[var(--color-rail-muted)] hover:bg-[var(--color-rail-hover)] hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" strokeWidth={1.9} />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-[var(--color-rail-border)] p-3.5 text-xs">
        <div className="mb-3 space-y-1.5 rounded-sm border border-[var(--color-rail-border)] bg-[#0f1a25] p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[var(--color-rail-muted)]">Besu QBFT Chain</span>
            <span className="font-mono text-[11px] text-white tabular-nums">
              ID {BESU_CHAIN_ID}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--color-rail-muted)]">Quorum</span>
            <span className="inline-flex items-center gap-1 font-medium text-[#7fe0b9] tabular-nums">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {activeValidatorCount}/{validators.length} validators
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--color-rail-muted)]">Latest Block</span>
            <span className="font-mono text-[11px] text-[var(--color-rail-ink)] tabular-nums">
              {latestBlock ? `#${latestBlock.toLocaleString()}` : "—"}
            </span>
          </div>
        </div>

        {isConnected && address ? (
          <div className="space-y-2 rounded-sm border border-[var(--color-rail-border)] bg-[#192b3d] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-white">
                <Wallet className="h-3.5 w-3.5 text-[#86e2be]" />
                MetaMask
              </span>
              <button
                type="button"
                onClick={() => disconnect()}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--color-rail-muted)] hover:text-white"
              >
                <LogOut className="h-3 w-3" />
                Disconnect
              </button>
            </div>
            <div className="font-mono text-[11px] text-[var(--color-rail-ink)]">
              {truncateHash(address, 8, 6)}
            </div>
            {isWrongChain && (
              <button
                type="button"
                disabled={isSwitching}
                onClick={() => switchChain({ chainId: besuPrivateChain.id })}
                className="flex w-full items-center justify-center gap-1.5 rounded-sm bg-[#b4690e] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#99570a] disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isSwitching ? "animate-spin" : ""}`}
                />
                Switch to Chain {BESU_CHAIN_ID}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <button
              type="button"
              onClick={handleConnectMetaMask}
              disabled={isConnecting}
              className="flex w-full items-center justify-center gap-2 rounded-sm bg-[var(--color-cobalt)] px-3 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[var(--color-cobalt-hover)] disabled:opacity-60"
            >
              <Wallet className="h-3.5 w-3.5" />
              {isConnecting ? "Connecting MetaMask..." : "Connect MetaMask"}
            </button>
            {walletError && (
              <p className="rounded-sm border border-[#6e3634] bg-[#2f1618] p-2 text-[11px] leading-snug text-[#f7b8b6]">
                {walletError}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[var(--color-ground)] text-[var(--color-ink)]">
      <aside className="hidden w-64 shrink-0 border-r border-[var(--color-rail-border)] lg:sticky lg:top-0 lg:block lg:h-screen">
        {railContent}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
          <div className="w-64 shrink-0 shadow-xl">{railContent}</div>
          <button
            type="button"
            aria-label="Close menu backdrop"
            className="flex-1 bg-[#111c27]/50"
            onClick={() => setMobileNavOpen(false)}
          />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-[var(--color-seam)] bg-[var(--color-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="rounded-sm border border-[var(--color-seam)] p-1.5 text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] lg:hidden"
                aria-label="Open navigation menu"
              >
                <Menu className="h-4 w-4" />
              </button>

              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <label
                  htmlFor="active-election-select"
                  className="text-xs font-semibold text-[var(--color-ink-secondary)]"
                >
                  Active Election
                </label>
                <select
                  id="active-election-select"
                  value={activeElection.id}
                  onChange={(e) => setActiveElectionId(Number(e.target.value))}
                  className="max-w-[260px] truncate rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-2.5 py-1.5 text-sm font-medium text-[var(--color-ink)] sm:max-w-sm"
                >
                  {elections.map((el) => (
                    <option key={el.id} value={el.id}>
                      #{el.id} — {el.title}
                    </option>
                  ))}
                </select>
                <StatusBadge status={activeElection.status} />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div
                className="inline-flex rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface-subtle)] p-0.5 text-xs"
                role="group"
                aria-label="Backend and RPC data mode"
              >
                <button
                  type="button"
                  onClick={() => setDataMode("simulated")}
                  className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${
                    dataMode === "simulated"
                      ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-xs"
                      : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  Simulated Demo
                </button>
                <button
                  type="button"
                  onClick={() => setDataMode("live")}
                  className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${
                    dataMode === "live"
                      ? "bg-[var(--color-surface)] text-[var(--color-ink)] shadow-xs"
                      : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  Live API &amp; Besu
                </button>
              </div>
            </div>
          </div>

          {isWrongChain && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] px-4 py-2 text-xs text-[var(--color-amber)] sm:px-6"
            >
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  MetaMask is connected to Chain ID{" "}
                  <strong className="font-mono">{chainId}</strong>. ZKVote Besu QBFT
                  requires genesis Chain ID{" "}
                  <strong className="font-mono">{BESU_CHAIN_ID}</strong> (not{" "}
                  <span className="font-mono">1337</span>).
                </span>
              </div>
              <button
                type="button"
                onClick={() => switchChain({ chainId: besuPrivateChain.id })}
                className="rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-surface)] px-2.5 py-1 font-semibold text-[var(--color-amber)] hover:bg-[#faebd1]"
              >
                Switch Network
              </button>
            </div>
          )}

          {dataMode === "live" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] px-4 py-1.5 text-xs text-[var(--color-cobalt)] sm:px-6">
              <span>
                Live target: <code className="font-mono font-medium">{API_BASE_URL}</code>{" "}
                &amp;{" "}
                <code className="font-mono font-medium">
                  {besuPrivateChain.rpcUrls.default.http[0]}
                </code>
                {backendSyncError ? ` — Connection error: ${backendSyncError}` : ""}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void refreshLiveData()}
                  className="font-semibold underline hover:text-[var(--color-cobalt-hover)]"
                >
                  Retry Sync
                </button>
                <button
                  type="button"
                  onClick={() => setDataMode("simulated")}
                  className="font-semibold underline hover:text-[var(--color-cobalt-hover)]"
                >
                  Switch to Simulated Demo
                </button>
              </div>
            </div>
          )}
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
