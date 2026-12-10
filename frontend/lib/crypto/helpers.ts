/**
 * UI helper wrappers around the repository's canonical Semaphore & encryption modules:
 * - frontend/lib/semaphore/identity.ts (untouched)
 * - frontend/lib/semaphore/group.ts (untouched)
 * - frontend/lib/semaphore/prover.ts (untouched)
 * - frontend/lib/encryption/ballot.ts (untouched)
 * - packages/crypto/ballot-format.ts (untouched)
 */

import {
  createIdentity,
  deleteLocalIdentity,
  getCommitment,
  loadIdentity,
  saveIdentity,
} from "@/lib/semaphore/identity";
import { encryptBallot } from "@/lib/encryption/ballot";
import {
  BallotEnvelope,
  ballotMessage,
  electionScope,
  publicKeyId,
} from "../../../packages/crypto/ballot-format";

export {
  createIdentity,
  deleteLocalIdentity,
  getCommitment,
  loadIdentity,
  saveIdentity,
};

export const REPO_IDENTITY_STORAGE_KEY = "evoting:semaphore-identity:v1";
export const REPO_COMMITMENT_META_KEY = "evoting:semaphore-commitment-meta:v1";

export interface StoredEncryptedIdentityRecord {
  version: 1;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface IdentityBackupEnvelope {
  schema: "zkvote-semaphore-backup/v1";
  storageKey: typeof REPO_IDENTITY_STORAGE_KEY;
  commitment: string | null;
  exportedAt: string;
  encryptedRecord: StoredEncryptedIdentityRecord;
}

export function readRawEncryptedIdentity(): StoredEncryptedIdentityRecord | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(REPO_IDENTITY_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredEncryptedIdentityRecord;
    if (parsed.version === 1 && parsed.salt && parsed.iv && parsed.ciphertext) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCommitmentMeta(commitment: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(
    REPO_COMMITMENT_META_KEY,
    JSON.stringify({ commitment, savedAt: new Date().toISOString() })
  );
}

export function readCommitmentMeta(): { commitment: string; savedAt: string } | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(REPO_COMMITMENT_META_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as { commitment: string; savedAt: string };
  } catch {
    return null;
  }
}

export function clearCommitmentMeta(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(REPO_COMMITMENT_META_KEY);
}

export function importRawEncryptedIdentity(
  backup: IdentityBackupEnvelope
): void {
  if (typeof window === "undefined") return;
  if (
    backup.schema !== "zkvote-semaphore-backup/v1" ||
    backup.encryptedRecord?.version !== 1
  ) {
    throw new Error("Invalid ZKVote encrypted identity backup file.");
  }
  window.localStorage.setItem(
    REPO_IDENTITY_STORAGE_KEY,
    JSON.stringify(backup.encryptedRecord)
  );
  if (backup.commitment) {
    saveCommitmentMeta(backup.commitment);
  }
}

export async function sha256Hex(input: string): Promise<`0x${string}`> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input)
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `0x${hex}`;
}

/**
 * Generates an ephemeral browser RSA-OAEP-256 public key JWK for Simulated Demo mode,
 * then encrypts the ballot using the repository's canonical encryptBallot() + ballotMessage() + electionScope().
 */
export async function buildSimulatedCanonicalBallot(params: {
  electionId: number;
  chainId: number;
  votingContract: string;
  merkleRoot: string;
  candidateId: string;
  identityCommitment: string;
  publicKeyJwk?: JsonWebKey | null;
}): Promise<{
  ballot: BallotEnvelope;
  scope: string;
  message: string;
  nullifier: string;
  ballotHash: `0x${string}`;
  keyId: string;
}> {
  let jwk = params.publicKeyJwk;
  if (!jwk) {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["wrapKey", "unwrapKey"]
    );
    jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  }

  const keyId = publicKeyId(jwk);
  const ballot = await encryptBallot(
    String(params.electionId),
    params.candidateId,
    jwk
  );

  const scope = electionScope({
    electionId: String(params.electionId),
    chainId: params.chainId,
    votingContract: params.votingContract,
  }).toString();

  const message = ballotMessage(ballot).toString();
  const nullifierHex = await sha256Hex(
    `semaphore-v4:nullifier:${params.identityCommitment}:${scope}`
  );
  const nullifier = BigInt(nullifierHex).toString();
  const ballotHash = await sha256Hex(
    `${ballot.electionId}:${ballot.keyId}:${ballot.iv}:${ballot.ciphertext}`
  );

  return {
    ballot,
    scope,
    message,
    nullifier,
    ballotHash,
    keyId,
  };
}

/**
 * Deterministic 8x8 symmetric civic seal derived from any decimal uint256 or hex hash.
 */
export function deriveSealMatrix(value: string): boolean[][] {
  let hex = value || "0";
  if (hex.startsWith("0x") || hex.startsWith("0X")) {
    hex = hex.slice(2);
  } else if (/^\d+$/.test(hex)) {
    try {
      hex = BigInt(hex).toString(16);
    } catch {
      hex = "0";
    }
  }
  const clean = hex.replace(/[^0-9a-f]/gi, "").padEnd(64, "0");
  const grid: boolean[][] = [];
  for (let row = 0; row < 8; row++) {
    const line: boolean[] = [];
    for (let col = 0; col < 4; col++) {
      const idx = (row * 4 + col) * 2;
      const byteVal = parseInt(clean.slice(idx, idx + 2), 16) || 0;
      line.push((byteVal & 1) === 1 || byteVal > 132);
    }
    grid.push([...line, ...[...line].reverse()]);
  }
  return grid;
}

export function truncateHash(hash: string, head = 10, tail = 8): string {
  if (!hash || hash.length <= head + tail + 3) return hash;
  return `${hash.slice(0, head)}...${hash.slice(-tail)}`;
}
