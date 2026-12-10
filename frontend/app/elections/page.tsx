"use client";

import React, { useState } from "react";
import Link from "next/link";
import type { Identity } from "@semaphore-protocol/core";
import {
  UserCheck,
  KeyRound,
  Download,
  Upload,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Lock,
  Trash2,
  LogOut,
  RefreshCw,
} from "lucide-react";
import { useZKVote } from "@/lib/store/zkvote-store";
import {
  clearCommitmentMeta,
  createIdentity,
  deleteLocalIdentity,
  getCommitment,
  IdentityBackupEnvelope,
  importRawEncryptedIdentity,
  loadIdentity,
  REPO_IDENTITY_STORAGE_KEY,
  saveCommitmentMeta,
  saveIdentity,
  truncateHash,
} from "@/lib/crypto/helpers";
import { NullifierSealMatrix } from "@/components/nullifier-seal";

export default function ElectionsRegistrationPage() {
  const {
    activeElection,
    elections,
    setActiveElectionId,
    voterSession,
    authenticateVoter,
    logoutVoterSession,
    rawVault,
    storedCommitment,
    refreshVaultFromStorage,
    registerCommitment,
    refreshRegistrationStatus,
    dataMode,
  } = useZKVote();

  const [externalIdInput, setExternalIdInput] = useState("13521001");
  const [passwordInput, setPasswordInput] = useState("voter123");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authFeedback, setAuthFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [unlockedIdentity, setUnlockedIdentity] = useState<Identity | null>(null);
  const [unlockedCommitment, setUnlockedCommitment] = useState<string | null>(
    null
  );
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  const [unlockPassphrase, setUnlockPassphrase] = useState("");
  const [isRegistering, setIsRegistering] = useState(false);
  const [regFeedback, setRegFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);

  const openRegistrationElection = elections.find((e) => !e.isGroupFrozen);
  const activeCommitment = unlockedCommitment ?? storedCommitment;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    setAuthFeedback(null);
    try {
      const res = await authenticateVoter(externalIdInput, passwordInput);
      setAuthFeedback({
        tone: res.ok ? "ok" : "err",
        text: res.message,
      });
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleGenerateAndEncrypt = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    setVaultNotice(null);

    if (passphrase.length < 12) {
      setVaultError(
        "Passphrase must be at least 12 characters (enforced by frontend/lib/semaphore/identity.ts)."
      );
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setVaultError("Passphrases do not match.");
      return;
    }

    setIsGenerating(true);
    try {
      const id = createIdentity();
      const commitment = getCommitment(id);
      await saveIdentity(id, passphrase);
      saveCommitmentMeta(commitment);
      refreshVaultFromStorage();
      setUnlockedIdentity(id);
      setUnlockedCommitment(commitment);
      setPassphrase("");
      setConfirmPassphrase("");
      setVaultNotice(
        "Semaphore v4 Identity generated and sealed with PBKDF2 (310,000 iterations) + AES-256-GCM. Download an encrypted backup before the Merkle group freezes."
      );
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : "Failed to create identity."
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleUnlockExisting = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    setVaultNotice(null);
    try {
      const id = await loadIdentity(unlockPassphrase);
      const commitment = getCommitment(id);
      saveCommitmentMeta(commitment);
      refreshVaultFromStorage();
      setUnlockedIdentity(id);
      setUnlockedCommitment(commitment);
      setUnlockPassphrase("");
      setVaultNotice("Encrypted Semaphore v4 identity unlocked and verified.");
    } catch (err) {
      setVaultError(
        err instanceof Error
          ? err.message
          : "Incorrect passphrase or corrupted local vault."
      );
    }
  };

  const handleDownloadBackup = () => {
    if (!rawVault) return;
    const backup: IdentityBackupEnvelope = {
      schema: "zkvote-semaphore-backup/v1",
      storageKey: REPO_IDENTITY_STORAGE_KEY,
      commitment: activeCommitment,
      exportedAt: new Date().toISOString(),
      encryptedRecord: rawVault,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `zkvote-semaphore-backup-e${activeElection.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setVaultError(null);
    setVaultNotice(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as IdentityBackupEnvelope;
      importRawEncryptedIdentity(parsed);
      refreshVaultFromStorage();
      setUnlockedIdentity(null);
      setUnlockedCommitment(parsed.commitment);
      setVaultNotice(
        "Encrypted identity backup restored into localStorage. Enter your 12+ char passphrase to unlock."
      );
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : "Invalid backup file.");
    }
  };

  const handleRegisterCommitment = async () => {
    setRegFeedback(null);
    if (!activeCommitment) {
      setRegFeedback({
        tone: "err",
        text: "Create or unlock a Semaphore identity first to obtain its decimal uint256 commitment.",
      });
      return;
    }
    setIsRegistering(true);
    try {
      const res = await registerCommitment(activeElection.id, activeCommitment);
      setRegFeedback({
        tone: res.ok ? "ok" : "err",
        text: res.message,
      });
    } finally {
      setIsRegistering(false);
    }
  };

  const step1Done = voterSession.authenticated && voterSession.isEligible;
  const step2Done = Boolean(rawVault);
  const step3Done =
    (voterSession.registrationStatus === "REGISTERED" ||
      voterSession.registrationStatus === "PENDING_APPROVAL") &&
    voterSession.registeredElectionId === activeElection.id;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--color-ink)] sm:text-2xl">
            Voter Registration &amp; Local Semaphore Vault
          </h1>
          <p className="mt-1 max-w-[70ch] text-sm text-[var(--color-ink-secondary)]">
            Authenticate with the DPT Voter Registry, generate an encrypted Semaphore
            v4 identity locally via <code className="font-mono text-xs">identity.ts</code>,
            and register only your public <code className="font-mono text-xs">identityCommitment</code>.
          </p>
        </div>

        {voterSession.authenticated && (
          <button
            type="button"
            onClick={logoutVoterSession}
            className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
          >
            <LogOut className="h-3.5 w-3.5" />
            End Registration Session (Privacy Separation)
          </button>
        )}
      </div>

      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {[
          {
            step: "Step 1",
            title: "DPT Registry Login & Eligibility",
            done: step1Done,
            active: !step1Done,
          },
          {
            step: "Step 2",
            title: "Create / Backup Semaphore v4 Vault",
            done: step2Done,
            active: step1Done && !step2Done,
          },
          {
            step: "Step 3",
            title: "Register Commitment via Registry",
            done: step3Done,
            active: step1Done && step2Done && !step3Done,
          },
        ].map((item) => (
          <li
            key={item.step}
            className={`flex items-center justify-between rounded-sm border px-4 py-3 ${
              item.done
                ? "border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]"
                : item.active
                  ? "border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] text-[var(--color-cobalt)]"
                  : "border-[var(--color-seam)] bg-[var(--color-surface)] text-[var(--color-ink-muted)]"
            }`}
          >
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide">
                {item.step}
              </div>
              <div className="text-sm font-semibold">{item.title}</div>
            </div>
            {item.done && <CheckCircle2 className="h-4 w-4 shrink-0" />}
          </li>
        ))}
      </ol>

      {activeElection.isGroupFrozen && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-amber-tint)] px-4 py-3 text-sm text-[var(--color-amber)]"
        >
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <strong className="font-semibold">
                Merkle group is frozen for Election #{activeElection.id}.
              </strong>{" "}
              New commitments and identity recovery replacements are closed. You can
              still export or unlock your encrypted local backup here before voting.
            </div>
          </div>
          {openRegistrationElection && (
            <button
              type="button"
              onClick={() => setActiveElectionId(openRegistrationElection.id)}
              className="shrink-0 rounded-sm border border-[var(--color-amber-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-amber)] hover:bg-[#faebd1]"
            >
              Switch to #{openRegistrationElection.id} (Open Registration)
            </button>
          )}
        </div>
      )}

      {/* Step 1: Voter Registry Auth (POST /api/auth/login) */}
      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            1. Voter Registry Login &amp; DPT Eligibility Check
          </h2>
        </div>

        <div className="p-5">
          <form
            onSubmit={handleLogin}
            className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end"
          >
            <div className="sm:col-span-5">
              <label
                htmlFor="external-id-input"
                className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                NIM / NIK (externalId)
              </label>
              <input
                id="external-id-input"
                type="text"
                value={externalIdInput}
                onChange={(e) => setExternalIdInput(e.target.value)}
                placeholder="13521001 (or 13521099 ineligible)"
                className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3 py-2 font-mono text-sm text-[var(--color-ink)]"
              />
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor="voter-password-input"
                className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
              >
                Registry Password
              </label>
              <input
                id="voter-password-input"
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="Seeded default: voter123"
                className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-ink)]"
              />
            </div>

            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={isLoggingIn}
                className="inline-flex w-full items-center justify-center gap-2 rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:opacity-60"
              >
                <UserCheck className="h-4 w-4" />
                {isLoggingIn ? "Signing In..." : "Verify & Login"}
              </button>
            </div>
          </form>

          {authFeedback && (
            <p
              className={`mt-3 text-xs font-medium ${
                authFeedback.tone === "ok"
                  ? "text-[var(--color-emerald)]"
                  : "text-[var(--color-vermilion)]"
              }`}
            >
              {authFeedback.text}
            </p>
          )}

          {voterSession.authenticated && (
            <dl className="mt-4 grid grid-cols-1 gap-3 border-t border-[var(--color-seam)] pt-4 text-xs sm:grid-cols-4">
              <div>
                <dt className="text-[var(--color-ink-muted)]">Voter Name</dt>
                <dd className="mt-0.5 font-semibold text-[var(--color-ink)]">
                  {voterSession.fullName}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--color-ink-muted)]">NIM / externalId</dt>
                <dd className="mt-0.5 font-mono font-semibold text-[var(--color-ink)]">
                  {voterSession.externalId}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--color-ink-muted)]">Department</dt>
                <dd className="mt-0.5 font-medium text-[var(--color-ink)]">
                  {voterSession.department}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--color-ink-muted)]">DPT Eligibility</dt>
                <dd
                  className={`mt-0.5 font-semibold ${
                    voterSession.isEligible
                      ? "text-[var(--color-emerald)]"
                      : "text-[var(--color-vermilion)]"
                  }`}
                >
                  {voterSession.isEligible
                    ? "Eligible (DPT Verified)"
                    : "Ineligible — registration blocked"}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      {/* Step 2: Local Semaphore v4 Identity Vault (frontend/lib/semaphore/identity.ts) */}
      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            2. Local Semaphore v4 Identity &amp; Passphrase-Encrypted Storage
          </h2>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]">
            <Upload className="h-3.5 w-3.5" />
            Import Backup JSON
            <input
              type="file"
              accept="application/json"
              onChange={handleImportBackup}
              className="sr-only"
            />
          </label>
        </div>

        <div className="p-5">
          {!rawVault ? (
            <form onSubmit={handleGenerateAndEncrypt} className="space-y-4">
              <p className="max-w-[70ch] text-sm text-[var(--color-ink-secondary)]">
                Generates a real <code className="font-mono text-xs">@semaphore-protocol/core</code>{" "}
                Identity inside your browser and seals it in{" "}
                <code className="font-mono text-xs">{REPO_IDENTITY_STORAGE_KEY}</code>{" "}
                using PBKDF2-SHA256 (310,000 iterations) + AES-256-GCM. Passphrase
                must be at least <strong>12 characters</strong>.
              </p>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="vault-pass"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Vault Passphrase (min. 12 characters)
                  </label>
                  <input
                    id="vault-pass"
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Enter at least 12 characters"
                    className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 text-sm text-[var(--color-ink)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="vault-pass-confirm"
                    className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    Confirm Passphrase
                  </label>
                  <input
                    id="vault-pass-confirm"
                    type="password"
                    value={confirmPassphrase}
                    onChange={(e) => setConfirmPassphrase(e.target.value)}
                    placeholder="Repeat passphrase"
                    className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 text-sm text-[var(--color-ink)]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isGenerating}
                className="inline-flex items-center gap-2 rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:opacity-60"
              >
                <KeyRound className="h-4 w-4" />
                {isGenerating
                  ? "Deriving Key (310k PBKDF2) & Encrypting..."
                  : "Generate & Encrypt Semaphore Identity"}
              </button>
            </form>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3.5">
                  <NullifierSealMatrix
                    hash={activeCommitment ?? rawVault.ciphertext}
                    size={60}
                    tone="cobalt"
                    label="Semaphore identity commitment seal"
                  />
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-semibold text-[var(--color-emerald)]">
                      Encrypted Semaphore v4 Vault Present (PBKDF2 310k + AES-256-GCM)
                    </div>
                    <div className="break-all font-mono text-xs text-[var(--color-ink)]">
                      Commitment:{" "}
                      {activeCommitment ??
                        "Unlock vault below to display decimal uint256 commitment"}
                    </div>
                    <div className="text-xs text-[var(--color-ink-muted)]">
                      Stored in <code className="font-mono">{REPO_IDENTITY_STORAGE_KEY}</code>{" "}
                      · Secret never transmitted
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleDownloadBackup}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-sm border border-[var(--color-cobalt-border)] bg-[var(--color-cobalt-tint)] px-3.5 py-2 text-xs font-semibold text-[var(--color-cobalt)] hover:bg-[#dce8fb]"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Encrypted Backup
                </button>
              </div>

              {!unlockedIdentity ? (
                <form
                  onSubmit={handleUnlockExisting}
                  className="flex flex-col gap-2.5 border-t border-[var(--color-seam)] pt-4 sm:flex-row sm:items-end"
                >
                  <div className="flex-1">
                    <label
                      htmlFor="unlock-pass"
                      className="block text-xs font-semibold text-[var(--color-ink-secondary)]"
                    >
                      Verify Passphrase (Test Recovery Before Freeze)
                    </label>
                    <input
                      id="unlock-pass"
                      type="password"
                      value={unlockPassphrase}
                      onChange={(e) => setUnlockPassphrase(e.target.value)}
                      placeholder="Enter 12+ character vault passphrase"
                      className="mt-1.5 w-full rounded-sm border border-[var(--color-seam-strong)] px-3 py-2 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-4 py-2 text-sm font-semibold text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
                  >
                    Unlock Vault
                  </button>
                </form>
              ) : (
                <div className="rounded-sm border border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] px-4 py-2.5 text-xs text-[var(--color-emerald)]">
                  Vault decrypted via <code className="font-mono">loadIdentity()</code>{" "}
                  and verified in browser memory.
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-seam)] pt-4">
                <div className="flex items-start gap-2 text-xs text-[var(--color-ink-secondary)]">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-vermilion)]" />
                  <span>
                    Lost passphrase? You may only rotate or wipe your local identity{" "}
                    <strong>before</strong> the Merkle group is frozen.
                  </span>
                </div>
                {!confirmWipe ? (
                  <button
                    type="button"
                    onClick={() => setConfirmWipe(true)}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-vermilion-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--color-vermilion)] hover:bg-[var(--color-vermilion-tint)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Wipe Local Vault
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        deleteLocalIdentity();
                        clearCommitmentMeta();
                        refreshVaultFromStorage();
                        setUnlockedIdentity(null);
                        setUnlockedCommitment(null);
                        setConfirmWipe(false);
                        setVaultNotice(
                          "Local encrypted Semaphore vault removed from this browser."
                        );
                      }}
                      className="rounded-sm bg-[var(--color-vermilion)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#921d1a]"
                    >
                      Confirm Permanent Wipe
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmWipe(false)}
                      className="rounded-sm border border-[var(--color-seam-strong)] px-3 py-1.5 text-xs font-medium text-[var(--color-ink)]"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {vaultError && (
            <p className="mt-3 text-xs font-medium text-[var(--color-vermilion)]">
              {vaultError}
            </p>
          )}
          {vaultNotice && (
            <p className="mt-3 text-xs font-medium text-[var(--color-emerald)]">
              {vaultNotice}
            </p>
          )}
        </div>
      </section>

      {/* Step 3: Register Commitment */}
      <section className="rounded-sm border border-[var(--color-seam)] bg-[var(--color-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--color-seam)] px-5 py-3.5">
          <h2 className="text-base font-semibold text-[var(--color-ink)]">
            3. Register Identity Commitment with Eligibility Oracle
          </h2>
          {dataMode === "live" && voterSession.authenticated && (
            <button
              type="button"
              onClick={() => void refreshRegistrationStatus(activeElection.id)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-cobalt)] hover:text-[var(--color-cobalt-hover)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Poll Oracle Status
            </button>
          )}
        </div>

        <div className="space-y-4 p-5">
          <p className="max-w-[70ch] text-sm text-[var(--color-ink-secondary)]">
            Submits your decimal uint256 <code className="font-mono text-xs">identityCommitment</code>{" "}
            for{" "}
            <strong className="font-semibold text-[var(--color-ink)]">
              Election #{activeElection.id} (Group #{activeElection.groupId})
            </strong>
            . NestJS enforces <code className="font-mono text-xs">0 &lt; commitment &lt; SNARK_FIELD</code>{" "}
            and blocks duplicate registrations per NIM.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={
                !step1Done ||
                !activeCommitment ||
                activeElection.isGroupFrozen ||
                isRegistering
              }
              onClick={handleRegisterCommitment}
              className="inline-flex items-center gap-2 rounded-sm bg-[var(--color-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--color-cobalt-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isRegistering
                ? "Submitting Commitment..."
                : "Submit Identity Commitment"}
            </button>

            <Link
              href="/vote"
              className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--color-seam-strong)] bg-[var(--color-surface)] px-3.5 py-2 text-sm font-medium text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
            >
              Proceed to Anonymous Voting
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          {regFeedback && (
            <div
              className={`flex items-start gap-2 rounded-sm border px-3.5 py-2.5 text-xs font-medium ${
                regFeedback.tone === "ok"
                  ? "border-[var(--color-emerald-border)] bg-[var(--color-emerald-tint)] text-[var(--color-emerald)]"
                  : "border-[var(--color-vermilion-border)] bg-[var(--color-vermilion-tint)] text-[var(--color-vermilion)]"
              }`}
            >
              {regFeedback.tone === "ok" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span>{regFeedback.text}</span>
            </div>
          )}

          {voterSession.registrationStatus !== "UNREGISTERED" && (
            <dl className="grid grid-cols-1 gap-3 border-t border-[var(--color-seam)] pt-4 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-[var(--color-ink-muted)]">Registry Status</dt>
                <dd
                  className={`mt-0.5 font-semibold ${
                    voterSession.registrationStatus === "REGISTERED"
                      ? "text-[var(--color-emerald)]"
                      : voterSession.registrationStatus === "PENDING_APPROVAL"
                        ? "text-[var(--color-amber)]"
                        : "text-[var(--color-vermilion)]"
                  }`}
                >
                  {voterSession.registrationStatus}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--color-ink-muted)]">Merkle Leaf Index</dt>
                <dd className="mt-0.5 font-mono font-semibold text-[var(--color-ink)] tabular-nums">
                  {voterSession.leafIndex !== null &&
                  voterSession.leafIndex !== undefined
                    ? `#${voterSession.leafIndex}`
                    : "Pending Oracle sync"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--color-ink-muted)]">On-Chain Tx Hash</dt>
                <dd className="mt-0.5 font-mono text-[var(--color-cobalt)]">
                  {voterSession.onChainTxHash
                    ? truncateHash(voterSession.onChainTxHash, 10, 6)
                    : "Pending Oracle confirmation"}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>
    </div>
  );
}
